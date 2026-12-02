import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, authContext, requireAdmin, requireRoles } from '../auth/guards.ts';
import { prisma } from '../db.ts';
import { flowInclude } from '../domain/flow.ts';
import {
  activeDecision,
  computeDefectMetrics,
  computeQuantities,
  isActive,
  QC_DEFECT_REASON_CODES,
  sumActive,
} from '../domain/flow.ts';
import { toOrderDetail } from '../domain/orders.ts';
import { Errors } from '../errors.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import { ok } from '../http/respond.ts';
import { writeAudit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { recordEvent } from '../lib/events.ts';
import { replayHeaders, runIdempotent } from '../lib/idempotency.ts';
import { captureProfitSnapshot } from '../lib/profit-snapshot.ts';
import { isDateOnly, parseDateOnly } from '../lib/time.ts';

type Tx = Prisma.TransactionClient;

const idParam = z.object({ id: z.string().uuid('ID 不合法') });

const money = z
  .string()
  .regex(/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/, '金额必须是非负数，最多两位小数');

const positiveInt = z.number().int('数量必须是整数').min(1, '数量必须大于 0').max(10_000_000);

const purchaseSchema = z.object({
  supplierId: z.string().uuid('供应商 ID 不合法'),
  partId: z.string().uuid('配件 ID 不合法'),
  quantity: positiveInt,
  unitPrice: money,
  /** R06F：该采购项是否需要外协电镀。 */
  platingRequired: z.boolean().default(false),
});

const platingCreateSchema = z.object({
  purchaseItemId: z.string().uuid('采购项 ID 不合法'),
  supplierId: z.string().uuid('电镀厂商 ID 不合法'),
  quantity: positiveInt,
  unitPrice: money,
});

const platingUpdateSchema = z
  .object({
    quantity: positiveInt.optional(),
    unitPrice: money.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: '没有需要修改的字段' });

const arrivalSchema = z.object({ quantity: positiveInt });

const productionSchema = z.object({
  departmentId: z.string().uuid('部门 ID 不合法'),
  employeeId: z.string().uuid().nullish(),
  processName: z.string().trim().min(1, '工艺名称不能为空').max(50),
  quantity: positiveInt,
  unitPrice: money,
  dueDate: z.string().refine(isDateOnly, '交期必须是 YYYY-MM-DD').optional(),
  unitPriceVisible: z.boolean().default(false),
});

const feedbackSchema = z.object({ quantity: positiveInt });

const qcSchema = z.object({
  inspectedQty: positiveInt,
  qualifiedQty: z.number().int().min(0),
  unqualifiedQty: z.number().int().min(0),
  /** R09F：复检必须指明被返工的原质检记录；首检不传。 */
  parentQcRecordId: z.string().uuid('原质检记录 ID 不合法').optional(),
  /** R09F：存在不合格量时必填原因码。 */
  defectReasonCode: z.enum(QC_DEFECT_REASON_CODES).optional(),
  defectReasonNote: z.string().trim().max(200, '原因说明最多 200 字').optional(),
});

const decisionSchema = z.object({
  decision: z.enum(['PASS', 'REWORK', 'SCRAP']),
  /** R09F：报废决策必须填写原因（2–200 字）。 */
  reason: z.string().trim().max(200, '决策原因最多 200 字').optional(),
});

const packingSchema = z.object({ quantity: positiveInt });
const shipmentSchema = z.object({ quantity: positiveInt });

const emptyBody = z.object({}).passthrough().optional();

export async function lockOrder(tx: Tx, orderId: string): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
}

export async function loadOrder(tx: Tx, orderId: string) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: flowInclude,
  });
  if (!order) throw Errors.notFound('订单不存在', 'ORDER_NOT_FOUND');
  return order;
}

/**
 * 统一的「返回最新订单详情」出口。
 * R12F 的撤销路由也复用它，避免两套 finish 各自漂移。
 */
export async function finish(tx: Tx, orderId: string, role: Parameters<typeof toOrderDetail>[1], userId: string, departmentId: string | null, status = 200) {
  const fresh = await loadOrder(tx, orderId);
  // R08F：只对生产角色多查一次部门开关，其他角色不需要。
  const department =
    role === 'PRODUCTION' && departmentId
      ? await tx.department.findUnique({
          where: { id: departmentId },
          select: { unitPriceVisible: true },
        })
      : null;
  return {
    status,
    data: toOrderDetail(
      fresh,
      role,
      userId,
      departmentId,
      department?.unitPriceVisible ?? false,
      // R12F：与撤销守卫共用同一时钟，测试注入后 DTO 的 canUndo 才与真实守卫一致。
      now(),
    ),
    resourceId: orderId,
  };
}

function statusError(current: string, expected: string) {
  return Errors.conflict(
    'ORDER_STATUS_CONFLICT',
    `订单当前状态为 ${current}，该操作要求 ${expected}`,
    { current, expected },
  );
}

export async function flowRoutes(app: FastifyInstance): Promise<void> {
  // ---------- 采购 ----------
  app.post('/api/v1/orders/:id/purchase', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = purchaseSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'purchase.create',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        await lockOrder(tx, id);
        const order = await loadOrder(tx, id);
        if (order.status !== 'PENDING_PURCHASE') throw statusError(order.status, 'PENDING_PURCHASE');
        if (order.purchaseOrders.length > 0) {
          throw Errors.conflict('PURCHASE_ALREADY_EXISTS', '该订单已存在采购单，M 版本一单一采购单');
        }

        const supplier = await tx.supplier.findUnique({ where: { id: body.supplierId } });
        if (!supplier || !supplier.active) throw Errors.business('供应商不存在或已停用', 'SUPPLIER_NOT_FOUND');
        const part = await tx.part.findUnique({ where: { id: body.partId } });
        if (!part || !part.active) throw Errors.business('配件不存在或已停用', 'PART_NOT_FOUND');

        // R02F：配件配置了供应商集合时，采购只能从集合里选；没配置则保持原有的任意有效供应商。
        const allowedSuppliers = await tx.partSupplier.findMany({
          where: { partId: part.id },
          select: { supplierId: true },
        });
        if (
          allowedSuppliers.length > 0 &&
          !allowedSuppliers.some((row) => row.supplierId === supplier.id)
        ) {
          throw Errors.business(
            '该供应商不在配件的供应商集合中',
            'SUPPLIER_NOT_IN_PART_SET',
            { partId: part.id, supplierId: supplier.id },
          );
        }

        const purchase = await tx.purchaseOrder.create({
          data: {
            orderId: order.id,
            supplierId: supplier.id,
            supplierName: supplier.name,
            createdById: auth.user.id,
            items: {
              create: [
                {
                  partId: part.id,
                  partName: part.name,
                  partSpec: part.spec,
                  quantity: body.quantity,
                  unitPrice: body.unitPrice,
                  platingRequired: body.platingRequired,
                },
              ],
            },
          },
        });

        await tx.order.update({ where: { id: order.id }, data: { status: 'PURCHASING' } });

        await recordEvent(tx, {
          orderId: order.id,
          type: 'PURCHASE_CREATED',
          actorId: auth.user.id,
          payload: {
            purchaseOrderId: purchase.id,
            supplierName: supplier.name,
            partName: part.name,
            quantity: body.quantity,
          },
          notify: {
            title: `${order.orderNo} 已创建采购单`,
            body: `向 ${supplier.name} 采购 ${part.name} × ${body.quantity}，等待物流到货。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'purchase.create',
          resourceType: 'purchase',
          resourceId: purchase.id,
          after: { orderId: order.id, supplierId: supplier.id, partId: part.id, quantity: body.quantity },
        });

        await captureProfitSnapshot(tx, order.id, 'PURCHASE_CREATED', auth.user.id);

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 到货 ----------
  app.post('/api/v1/purchases/:id/arrivals', { preHandler: [authenticate, requireRoles('LOGISTICS')] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = arrivalSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'arrival.create',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        const purchaseRef = await tx.purchaseOrder.findUnique({
          where: { id },
          select: { orderId: true },
        });
        if (!purchaseRef) throw Errors.notFound('采购单不存在', 'PURCHASE_NOT_FOUND');
        await lockOrder(tx, purchaseRef.orderId);

        const purchase = await tx.purchaseOrder.findUnique({
          where: { id },
          include: { items: { include: { arrivals: true } }, order: true },
        });
        if (!purchase) throw Errors.notFound('采购单不存在', 'PURCHASE_NOT_FOUND');
        if (purchase.order.status !== 'PURCHASING') throw statusError(purchase.order.status, 'PURCHASING');

        const item = purchase.items[0];
        if (!item) throw Errors.business('采购单没有明细', 'PURCHASE_EMPTY');

        // R12F：作废的到货不占剩余量，撤销后才能重新登记。
        const arrived = sumActive(item.arrivals);
        const remaining = item.quantity - arrived;
        if (body.quantity > remaining) {
          throw Errors.business(`本次到货 ${body.quantity} 超过采购剩余 ${remaining}`, 'ARRIVAL_EXCEEDS_REMAINING', {
            remaining,
          });
        }

        const arrival = await tx.arrivalRecord.create({
          data: {
            purchaseItemId: item.id,
            quantity: body.quantity,
            operatorId: auth.user.id,
          },
        });

        await recordEvent(tx, {
          orderId: purchase.orderId,
          type: 'ARRIVAL_RECORDED',
          actorId: auth.user.id,
          payload: { arrivalId: arrival.id, quantity: body.quantity, partName: item.partName },
          notify: {
            title: `${purchase.order.orderNo} 到货 ${body.quantity} 件`,
            body: `${item.partName} 本次到货 ${body.quantity}，累计 ${arrived + body.quantity} / ${item.quantity}。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'arrival.create',
          resourceType: 'arrival',
          resourceId: arrival.id,
          after: { purchaseItemId: item.id, quantity: body.quantity, cumulative: arrived + body.quantity },
        });

        return finish(tx, purchase.orderId, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 电镀外协（R06F） ----------
  async function loadPlating(tx: Tx, id: string) {
    const plating = await tx.platingOrder.findUnique({ where: { id } });
    if (!plating) throw Errors.notFound('电镀单不存在', 'PLATING_NOT_FOUND');
    return plating;
  }

  async function assertOrderPurchasing(tx: Tx, orderId: string) {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { status: true },
    });
    if (!order) throw Errors.notFound('订单不存在', 'ORDER_NOT_FOUND');
    if (order.status !== 'PURCHASING') throw statusError(order.status, 'PURCHASING');
  }

  async function platingRemaining(tx: Tx, plating: { id: string; purchaseItemId: string }) {
    const item = await tx.purchaseItem.findUnique({
      where: { id: plating.purchaseItemId },
      include: { arrivals: true, platingOrders: true },
    });
    if (!item) throw Errors.notFound('采购项不存在', 'PURCHASE_ITEM_NOT_FOUND');
    // R12F：作废到货不计入可电镀余量。
    const arrived = sumActive(item.arrivals);
    const others = item.platingOrders
      .filter((row) => row.id !== plating.id)
      .reduce((sum, row) => sum + row.quantity, 0);
    return { item, remaining: Math.max(0, arrived - others) };
  }

  app.post(
    '/api/v1/orders/:id/plating-orders',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const auth = authContext(request);
      const { id } = idParam.parse(request.params);
      const body = platingCreateSchema.parse(request.body);

      const outcome = await runIdempotent({
        actorId: auth.user.id,
        operation: 'plating.create',
        key: request.headers['idempotency-key'],
        body: { resourceId: id, payload: body },
        handler: async (tx) => {
          await lockOrder(tx, id);
          const order = await loadOrder(tx, id);
          if (order.status !== 'PURCHASING') throw statusError(order.status, 'PURCHASING');

          const purchaseItem = order.purchaseOrders
            .flatMap((purchase) => purchase.items)
            .find((item) => item.id === body.purchaseItemId);
          if (!purchaseItem) {
            throw Errors.notFound('采购项不存在', 'PURCHASE_ITEM_NOT_FOUND');
          }
          if (!purchaseItem.platingRequired) {
            throw Errors.business('该采购项不需要电镀', 'PLATING_NOT_REQUIRED');
          }

          const supplier = await tx.supplier.findUnique({ where: { id: body.supplierId } });
          if (!supplier || !supplier.active) {
            throw Errors.business('电镀厂商不存在或已停用', 'PLATING_SUPPLIER_NOT_FOUND');
          }
          if (supplier.type !== 'ELECTROPLATING') {
            throw Errors.business('只能选择类型为电镀厂商的供应商', 'PLATING_SUPPLIER_REQUIRED');
          }

          // R12F：作废到货不占电镀余量。
          const arrived = sumActive(purchaseItem.arrivals);
          const already = purchaseItem.platingOrders.reduce((sum, row) => sum + row.quantity, 0);
          const remaining = Math.max(0, arrived - already);
          if (body.quantity > remaining) {
            throw Errors.business(
              `电镀数量 ${body.quantity} 超过可电镀余量 ${remaining}`,
              'PLATING_EXCEEDS_REMAINING',
              { remaining },
            );
          }

          const plating = await tx.platingOrder.create({
            data: {
              orderId: order.id,
              purchaseItemId: purchaseItem.id,
              supplierId: supplier.id,
              supplierName: supplier.name,
              quantity: body.quantity,
              unitPrice: body.unitPrice,
              status: 'PENDING',
              createdById: auth.user.id,
            },
          });

          await recordEvent(tx, {
            orderId: order.id,
            type: 'PLATING_CREATED',
            actorId: auth.user.id,
            payload: {
              platingId: plating.id,
              quantity: plating.quantity,
              supplierName: plating.supplierName,
            },
            notify: {
              title: `${order.orderNo} 已建电镀单`,
              body: `${purchaseItem.partName} ${body.quantity} 件 → ${supplier.name}，待发送。`,
            },
          });

          await writeAudit(tx, {
            requestId: request.id,
            actorId: auth.user.id,
            action: 'plating.create',
            resourceType: 'plating_order',
            resourceId: plating.id,
            after: {
              purchaseItemId: purchaseItem.id,
              supplierId: supplier.id,
              quantity: plating.quantity,
              unitPrice: body.unitPrice,
            },
          });

          return {
            ...(await finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId, 201)),
            resourceId: plating.id,
          };
        },
      });

      reply.headers(replayHeaders(outcome.replayed));
      return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
    },
  );

  app.patch(
    '/api/v1/plating-orders/:id',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const auth = authContext(request);
      const { id } = idParam.parse(request.params);
      const body = platingUpdateSchema.parse(request.body);

      const outcome = await runIdempotent({
        actorId: auth.user.id,
        operation: 'plating.update',
        key: request.headers['idempotency-key'],
        body: { resourceId: id, payload: body },
        handler: async (tx) => {
          const platingRef = await loadPlating(tx, id);
          await lockOrder(tx, platingRef.orderId);
          await assertOrderPurchasing(tx, platingRef.orderId);
          const plating = await loadPlating(tx, id);
          if (plating.status !== 'PENDING') {
            throw Errors.conflict('PLATING_LOCKED', '电镀单已发送，不能再修改');
          }
          const { remaining } = await platingRemaining(tx, plating);
          if (body.quantity !== undefined && body.quantity > remaining) {
            throw Errors.business(
              `电镀数量 ${body.quantity} 超过可电镀余量 ${remaining}`,
              'PLATING_EXCEEDS_REMAINING',
              { remaining },
            );
          }

          const updated = await tx.platingOrder.update({
            where: { id },
            data: {
              ...(body.quantity !== undefined ? { quantity: body.quantity } : {}),
              ...(body.unitPrice !== undefined ? { unitPrice: body.unitPrice } : {}),
            },
          });

          await writeAudit(tx, {
            requestId: request.id,
            actorId: auth.user.id,
            action: 'plating.update',
            resourceType: 'plating_order',
            resourceId: id,
            before: { quantity: plating.quantity, unitPrice: plating.unitPrice.toFixed(2) },
            after: { quantity: updated.quantity, unitPrice: updated.unitPrice.toFixed(2) },
          });

          return {
            ...(await finish(tx, plating.orderId, auth.user.role, auth.user.id, auth.user.departmentId)),
            resourceId: id,
          };
        },
      });

      reply.headers(replayHeaders(outcome.replayed));
      return ok(reply, outcome.data);
    },
  );

  app.delete(
    '/api/v1/plating-orders/:id',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const auth = authContext(request);
      const { id } = idParam.parse(request.params);

      const data = await prisma.$transaction(async (tx) => {
        const platingRef = await loadPlating(tx, id);
        await lockOrder(tx, platingRef.orderId);
        await assertOrderPurchasing(tx, platingRef.orderId);
        const plating = await loadPlating(tx, id);
        if (plating.status !== 'PENDING') {
          throw Errors.conflict('PLATING_LOCKED', '电镀单已发送，不能删除');
        }
        await tx.platingOrder.delete({ where: { id } });
        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'plating.delete',
          resourceType: 'plating_order',
          resourceId: id,
          before: { quantity: plating.quantity, supplierName: plating.supplierName, status: plating.status },
        });
        return finish(tx, plating.orderId, auth.user.role, auth.user.id, auth.user.departmentId);
      });

      return ok(reply, data.data);
    },
  );

  app.post(
    '/api/v1/plating-orders/:id/send',
    { preHandler: [authenticate, requireRoles('LOGISTICS')] },
    async (request, reply) => {
      const auth = authContext(request);
      const { id } = idParam.parse(request.params);

      const outcome = await runIdempotent({
        actorId: auth.user.id,
        operation: 'plating.send',
        key: request.headers['idempotency-key'],
        body: { resourceId: id },
        handler: async (tx) => {
          const platingRef = await loadPlating(tx, id);
          await lockOrder(tx, platingRef.orderId);
          await assertOrderPurchasing(tx, platingRef.orderId);
          const plating = await loadPlating(tx, id);
          if (plating.status !== 'PENDING') {
            throw Errors.conflict(
              'PLATING_ALREADY_SENT',
              plating.status === 'RECEIVED' ? '电镀单已收货，不能重复发送' : '电镀单已经发送',
            );
          }

          const updated = await tx.platingOrder.update({
            where: { id },
            data: { status: 'SENT', sentById: auth.user.id, sentAt: new Date() },
          });

          await recordEvent(tx, {
            orderId: plating.orderId,
            type: 'PLATING_SENT',
            actorId: auth.user.id,
            payload: { platingId: id, quantity: plating.quantity, supplierName: plating.supplierName },
            notify: {
              title: `电镀已发出 · ${plating.supplierName}`,
              body: `${plating.quantity} 件已发出，等待厂商回货。`,
            },
          });
          await writeAudit(tx, {
            requestId: request.id,
            actorId: auth.user.id,
            action: 'plating.send',
            resourceType: 'plating_order',
            resourceId: id,
            before: { status: plating.status },
            after: { status: updated.status, sentAt: updated.sentAt?.toISOString() },
          });

          return {
            ...(await finish(tx, plating.orderId, auth.user.role, auth.user.id, auth.user.departmentId)),
            resourceId: id,
          };
        },
      });

      reply.headers(replayHeaders(outcome.replayed));
      return ok(reply, outcome.data);
    },
  );

  app.post(
    '/api/v1/plating-orders/:id/receive',
    { preHandler: [authenticate, requireRoles('LOGISTICS')] },
    async (request, reply) => {
      const auth = authContext(request);
      const { id } = idParam.parse(request.params);

      const outcome = await runIdempotent({
        actorId: auth.user.id,
        operation: 'plating.receive',
        key: request.headers['idempotency-key'],
        body: { resourceId: id },
        handler: async (tx) => {
          const platingRef = await loadPlating(tx, id);
          await lockOrder(tx, platingRef.orderId);
          await assertOrderPurchasing(tx, platingRef.orderId);
          const plating = await loadPlating(tx, id);
          if (plating.status === 'PENDING') {
            throw Errors.conflict('PLATING_NOT_SENT', '电镀单尚未发送，不能直接收货');
          }
          if (plating.status === 'RECEIVED') {
            throw Errors.conflict('PLATING_ALREADY_RECEIVED', '电镀单已经收货');
          }

          const updated = await tx.platingOrder.update({
            where: { id },
            data: { status: 'RECEIVED', receivedById: auth.user.id, receivedAt: new Date() },
          });

          await captureProfitSnapshot(tx, plating.orderId, 'PLATING_RECEIVED', auth.user.id);

          await recordEvent(tx, {
            orderId: plating.orderId,
            type: 'PLATING_RECEIVED',
            actorId: auth.user.id,
            payload: { platingId: id, quantity: plating.quantity, supplierName: plating.supplierName },
            notify: {
              title: `电镀已收货 · ${plating.supplierName}`,
              body: `${plating.quantity} 件已回厂，可进入生产。`,
            },
          });
          await writeAudit(tx, {
            requestId: request.id,
            actorId: auth.user.id,
            action: 'plating.receive',
            resourceType: 'plating_order',
            resourceId: id,
            before: { status: plating.status },
            after: { status: updated.status, receivedAt: updated.receivedAt?.toISOString() },
          });

          return {
            ...(await finish(tx, plating.orderId, auth.user.role, auth.user.id, auth.user.departmentId)),
            resourceId: id,
          };
        },
      });

      reply.headers(replayHeaders(outcome.replayed));
      return ok(reply, outcome.data);
    },
  );

  // ---------- 生产下发 ----------
  app.post('/api/v1/orders/:id/productions', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = productionSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'production.dispatch',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        await lockOrder(tx, id);
        const order = await loadOrder(tx, id);
        if (order.status !== 'PURCHASING') throw statusError(order.status, 'PURCHASING');
        if (order.productions.length > 0) {
          throw Errors.conflict('PRODUCTION_ALREADY_DISPATCHED', '该订单已下发过生产任务');
        }

        const quantities = computeQuantities(order);
        if (quantities.purchaseQty === 0) throw Errors.business('尚未创建采购单', 'PURCHASE_REQUIRED');
        if (quantities.arrivedQty < quantities.purchaseQty) {
          throw Errors.business(
            `采购尚未全部到货（${quantities.arrivedQty} / ${quantities.purchaseQty}），不能下发生产`,
            'ARRIVAL_INCOMPLETE',
            { arrived: quantities.arrivedQty, purchase: quantities.purchaseQty },
          );
        }

        // R06F：需电镀的物料必须至少收回一批，才能开始生产。
        if (quantities.platingRequiredQty > 0) {
          if (quantities.platingReceivedQty === 0) {
            throw Errors.business(
              '需电镀物料尚未收货，不能下发生产',
              'PLATING_NOT_RECEIVED',
              { required: quantities.platingRequiredQty },
            );
          }
          if (body.quantity > quantities.platingReceivedQty) {
            throw Errors.business(
              `生产数量 ${body.quantity} 超过已收电镀数量 ${quantities.platingReceivedQty}`,
              'PLATING_QTY_INSUFFICIENT',
              { requested: body.quantity, received: quantities.platingReceivedQty },
            );
          }
        }

        const department = await tx.department.findUnique({ where: { id: body.departmentId } });
        if (!department || !department.active) throw Errors.business('部门不存在或已停用', 'DEPARTMENT_NOT_FOUND');
        if (department.category !== 'PRODUCTION') {
          throw Errors.business('只能下发给生产部门', 'DEPARTMENT_CATEGORY_MISMATCH');
        }

        if (body.employeeId) {
          const employee = await tx.employee.findUnique({ where: { id: body.employeeId } });
          if (!employee || !employee.active) throw Errors.business('员工不存在或已停用', 'EMPLOYEE_NOT_FOUND');
          if (employee.departmentId !== department.id) {
            throw Errors.business('员工不属于目标部门', 'EMPLOYEE_DEPARTMENT_MISMATCH');
          }
        }

        const item = order.items[0];
        if (!item) throw Errors.business('订单没有产品明细', 'ORDER_ITEM_MISSING');

        const production = await tx.productionOrder.create({
          data: {
            orderId: order.id,
            orderItemId: item.id,
            departmentId: department.id,
            employeeId: body.employeeId ?? null,
            processName: body.processName,
            quantity: body.quantity,
            unitPrice: body.unitPrice,
            dueDate: body.dueDate ? parseDateOnly(body.dueDate) : null,
            unitPriceVisible: body.unitPriceVisible,
            createdById: auth.user.id,
          },
        });

        await tx.order.update({ where: { id: order.id }, data: { status: 'IN_PRODUCTION' } });

        await recordEvent(tx, {
          orderId: order.id,
          type: 'PRODUCTION_DISPATCHED',
          actorId: auth.user.id,
          payload: {
            productionOrderId: production.id,
            departmentName: department.name,
            processName: body.processName,
            quantity: body.quantity,
          },
          notify: {
            title: `${order.orderNo} 已下发生产`,
            body: `${department.name} · ${body.processName} × ${body.quantity}，等待现场反馈。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'production.dispatch',
          resourceType: 'production',
          resourceId: production.id,
          after: { orderId: order.id, departmentId: department.id, quantity: body.quantity },
        });

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 生产反馈 ----------
  app.post('/api/v1/productions/:id/feedback', { preHandler: [authenticate, requireRoles('PRODUCTION')] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = feedbackSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'production.feedback',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        const prodRef = await tx.productionOrder.findUnique({
          where: { id },
          select: { orderId: true },
        });
        if (!prodRef) throw Errors.notFound('生产任务不存在', 'PRODUCTION_NOT_FOUND');
        await lockOrder(tx, prodRef.orderId);

        const production = await tx.productionOrder.findUnique({
          where: { id },
          include: { feedbacks: true, order: true },
        });
        if (!production) throw Errors.notFound('生产任务不存在', 'PRODUCTION_NOT_FOUND');
        if (production.order.status !== 'IN_PRODUCTION') {
          throw statusError(production.order.status, 'IN_PRODUCTION');
        }
        if (auth.user.departmentId === null || production.departmentId !== auth.user.departmentId) {
          throw Errors.forbidden('该生产任务不属于你的部门');
        }
        // R12F：作废的反馈不阻止重新反馈。
        if (production.feedbacks.some(isActive)) {
          throw Errors.conflict('FEEDBACK_ALREADY_RECORDED', '该生产任务已反馈，M 版本一次任务一次反馈');
        }
        if (body.quantity > production.quantity) {
          throw Errors.business(
            `反馈数量 ${body.quantity} 超过任务数量 ${production.quantity}`,
            'FEEDBACK_EXCEEDS_TASK',
            { taskQuantity: production.quantity },
          );
        }

        const feedback = await tx.productionFeedback.create({
          data: { productionOrderId: production.id, quantity: body.quantity, operatorId: auth.user.id },
        });

        await recordEvent(tx, {
          orderId: production.orderId,
          type: 'PRODUCTION_FEEDBACK',
          actorId: auth.user.id,
          payload: {
            productionOrderId: production.id,
            feedbackId: feedback.id,
            quantity: body.quantity,
            processName: production.processName,
          },
          notify: {
            title: `${production.order.orderNo} 生产反馈 ${body.quantity} 件`,
            body: `${production.processName} 完成 ${body.quantity}，等待管理员下发质检。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'production.feedback',
          resourceType: 'production',
          resourceId: production.id,
          after: { feedbackId: feedback.id, quantity: body.quantity },
        });

        await captureProfitSnapshot(tx, production.orderId, 'PRODUCTION_FEEDBACK', auth.user.id);

        return finish(tx, production.orderId, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 质检下发 ----------
  app.post('/api/v1/orders/:id/qc-dispatch', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    emptyBody.parse(request.body ?? {});

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'qc.dispatch',
      key: request.headers['idempotency-key'],
      body: { resourceId: id },
      handler: async (tx) => {
        await lockOrder(tx, id);
        const order = await loadOrder(tx, id);
        if (order.status !== 'IN_PRODUCTION') throw statusError(order.status, 'IN_PRODUCTION');

        const production = order.productions.at(-1);
        if (!production) throw Errors.business('还没有生产任务', 'PRODUCTION_REQUIRED');
        // R12F：作废的质检记录不算「已下发」。
        if (production.qcRecords.some(isActive)) {
          throw Errors.conflict('QC_ALREADY_DISPATCHED', '该生产任务已下发质检');
        }
        const produced = sumActive(production.feedbacks);
        if (produced <= 0) throw Errors.business('生产尚未反馈完成数量，不能下发质检', 'NO_PRODUCED_QTY');

        await tx.order.update({ where: { id: order.id }, data: { status: 'PENDING_QC' } });

        await recordEvent(tx, {
          orderId: order.id,
          type: 'QC_DISPATCHED',
          actorId: auth.user.id,
          payload: { productionOrderId: production.id, produced },
          notify: {
            title: `${order.orderNo} 已下发质检`,
            body: `待检数量 ${produced}，等待品控录入检验结果。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'qc.dispatch',
          resourceType: 'order',
          resourceId: order.id,
          after: { productionOrderId: production.id, produced },
        });

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 质检录入 ----------
  app.post('/api/v1/productions/:id/qc-records', { preHandler: [authenticate, requireRoles('QC')] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = qcSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'qc.record',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        const prodRef = await tx.productionOrder.findUnique({
          where: { id },
          select: { orderId: true },
        });
        if (!prodRef) throw Errors.notFound('生产任务不存在', 'PRODUCTION_NOT_FOUND');
        await lockOrder(tx, prodRef.orderId);

        const production = await tx.productionOrder.findUnique({
          where: { id },
          include: {
            feedbacks: true,
            qcRecords: { include: { decision: true } },
            order: true,
          },
        });
        if (!production) throw Errors.notFound('生产任务不存在', 'PRODUCTION_NOT_FOUND');
        if (production.order.status !== 'PENDING_QC') throw statusError(production.order.status, 'PENDING_QC');

        if (body.qualifiedQty + body.unqualifiedQty !== body.inspectedQty) {
          throw Errors.business('合格量 + 不合格量必须等于检验量', 'QC_QTY_MISMATCH', {
            inspectedQty: body.inspectedQty,
            qualifiedQty: body.qualifiedQty,
            unqualifiedQty: body.unqualifiedQty,
          });
        }
        // R09F：存在不合格量时必须选择原因码；全合格时不落原因码。
        if (body.unqualifiedQty > 0 && !body.defectReasonCode) {
          throw Errors.business('存在不合格数量时必须选择不合格原因码', 'QC_DEFECT_REASON_REQUIRED');
        }
        const defectMetrics = computeDefectMetrics(body.inspectedQty, body.unqualifiedQty);
        const defectReasonCode = body.unqualifiedQty > 0 ? (body.defectReasonCode ?? null) : null;
        const defectReasonNote =
          body.unqualifiedQty > 0 && body.defectReasonNote ? body.defectReasonNote : null;

        // 上一轮结果未决策前不能开始下一轮，否则返工/报废数量会被重复计算。
        // R12F：作废记录视同不存在，不阻塞新一轮录入。
        if (production.qcRecords.some((record) => isActive(record) && !activeDecision(record))) {
          throw Errors.conflict('QC_DECISION_PENDING', '上一轮质检尚未决策，不能录入新一轮');
        }

        const produced = sumActive(production.feedbacks);
        let round = 1;
        let parentQcRecordId: string | null = null;

        if (body.parentQcRecordId) {
          // R09F 复检：只针对父记录判返工后、尚未复检的数量。
          const parent = production.qcRecords.find((record) => record.id === body.parentQcRecordId);
          if (!parent || !isActive(parent)) {
            throw Errors.notFound('原质检记录不存在或不属于该生产任务', 'QC_PARENT_NOT_FOUND');
          }
          if (activeDecision(parent)?.decision !== 'REWORK') {
            throw Errors.conflict('QC_PARENT_NOT_REWORK', '原质检记录不是返工决策，不能作为复检依据');
          }
          // R12F：作废的复检记录不再占用待复检量。
          const reinspected = production.qcRecords
            .filter((record) => isActive(record) && record.parentQcRecordId === parent.id)
            .reduce((sum, record) => sum + record.inspectedQty, 0);
          const remaining = parent.unqualifiedQty - reinspected;
          if (remaining <= 0) {
            throw Errors.conflict('QC_REWORK_COMPLETE', '该返工数量已全部复检');
          }
          if (body.inspectedQty > remaining) {
            throw Errors.business(
              `复检量 ${body.inspectedQty} 超过待复检返工量 ${remaining}`,
              'QC_EXCEEDS_REWORK',
              { remaining },
            );
          }
          round = parent.round + 1;
          parentQcRecordId = parent.id;
        } else {
          // 首检可分多批，但累计不能超过已生产数量。R12F：作废记录不占首检额度。
          const initialInspected = production.qcRecords
            .filter((record) => isActive(record) && record.round === 1)
            .reduce((sum, record) => sum + record.inspectedQty, 0);
          const remaining = produced - initialInspected;
          if (remaining <= 0) {
            throw Errors.conflict('QC_ALL_INSPECTED', '已生产数量已全部检验，请走返工复检');
          }
          if (body.inspectedQty > remaining) {
            throw Errors.business(
              `检验量 ${body.inspectedQty} 超过未检数量 ${remaining}`,
              'QC_EXCEEDS_PRODUCED',
              { produced, inspected: initialInspected, remaining },
            );
          }
        }

        const record = await tx.qCRecord.create({
          data: {
            productionOrderId: production.id,
            inspectedQty: body.inspectedQty,
            qualifiedQty: body.qualifiedQty,
            unqualifiedQty: body.unqualifiedQty,
            defectRatePercent: defectMetrics.defectRatePercent,
            exceedsThreshold: defectMetrics.exceedsThreshold,
            defectReasonCode,
            defectReasonNote,
            round,
            parentQcRecordId,
            operatorId: auth.user.id,
          },
        });

        // R22F：管理员从异常单下发复核后，异常单的凭证跟随最新一轮质检：
        // 首检录入时先挂首检记录；若该记录判返工，复检录入后改挂复检记录，
        // 直到某一轮 PASS 为止。已 PASS 的凭证不再改绑。
        const waitingExceptions = await tx.tabletException.findMany({
          where: { productionOrderId: production.id, status: 'WAITING_QC' },
          include: { qcRecord: { include: { decision: true } } },
        });
        for (const exception of waitingExceptions) {
          if (exception.qcRecord?.decision?.decision === 'PASS') continue;
          await tx.tabletException.update({
            where: { id: exception.id },
            data: { qcRecordId: record.id },
          });
        }

        const thresholdAlert = defectMetrics.exceedsThreshold
          ? `（不合格率 ${defectMetrics.defectRatePercent}% 超阈 > ${defectMetrics.thresholdPercent}%）`
          : '';

        await recordEvent(tx, {
          orderId: production.orderId,
          type: 'QC_RECORDED',
          actorId: auth.user.id,
          payload: {
            qcRecordId: record.id,
            round,
            parentQcRecordId,
            inspectedQty: body.inspectedQty,
            qualifiedQty: body.qualifiedQty,
            unqualifiedQty: body.unqualifiedQty,
            defectRatePercent: defectMetrics.defectRatePercent,
            exceedsThreshold: defectMetrics.exceedsThreshold,
            defectReasonCode,
            defectReasonNote,
          },
          notify: {
            title: `${production.order.orderNo} ${round > 1 ? `第 ${round} 轮复检` : '质检'}已录入${defectMetrics.exceedsThreshold ? '（超阈预警）' : ''}`,
            body: `检验 ${body.inspectedQty}，合格 ${body.qualifiedQty}，不合格 ${body.unqualifiedQty}${thresholdAlert}，等待管理员决策。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'qc.record',
          resourceType: 'qc',
          resourceId: record.id,
          after: {
            round,
            parentQcRecordId,
            inspectedQty: body.inspectedQty,
            qualifiedQty: body.qualifiedQty,
            unqualifiedQty: body.unqualifiedQty,
            defectRatePercent: defectMetrics.defectRatePercent,
            exceedsThreshold: defectMetrics.exceedsThreshold,
            defectReasonCode,
            defectReasonNote,
          },
        });

        return finish(tx, production.orderId, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 质检决策 ----------
  app.post('/api/v1/qc-records/:id/decision', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = decisionSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'qc.decide',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        const qcRef = await tx.qCRecord.findUnique({
          where: { id },
          select: { productionOrder: { select: { orderId: true } } },
        });
        if (!qcRef) throw Errors.notFound('质检记录不存在', 'QC_RECORD_NOT_FOUND');
        await lockOrder(tx, qcRef.productionOrder.orderId);

        const record = await tx.qCRecord.findUnique({
          where: { id },
          include: {
            decision: true,
            productionOrder: {
              include: { order: true, feedbacks: true, qcRecords: { include: { decision: true } } },
            },
          },
        });
        if (!record) throw Errors.notFound('质检记录不存在', 'QC_RECORD_NOT_FOUND');
        if (record.voidedAt) {
          throw Errors.conflict('QC_RECORD_VOIDED', '该质检记录已作废，不能再做决策');
        }
        const order = record.productionOrder.order;
        if (order.status !== 'PENDING_QC') throw statusError(order.status, 'PENDING_QC');
        if (record.decision) throw Errors.conflict('QC_ALREADY_DECIDED', '该质检记录已有决策');

        // R09F：合格量在三种决策下都放行；差异只在不合格量的去向。
        const releasedQty = record.qualifiedQty;
        let scrapQty = 0;
        if (body.decision === 'PASS' && record.unqualifiedQty > 0) {
          throw Errors.business(
            '存在不合格量时不能 PASS，请选择返工或报废',
            'QC_PASS_WITH_UNQUALIFIED',
            { unqualifiedQty: record.unqualifiedQty },
          );
        }
        if (body.decision !== 'PASS' && record.unqualifiedQty <= 0) {
          throw Errors.business('没有不合格量，无需返工或报废', 'QC_NO_UNQUALIFIED');
        }
        if (body.decision === 'SCRAP') {
          scrapQty = record.unqualifiedQty;
          if (!body.reason || body.reason.length < 2) {
            throw Errors.business('报废决策必须填写原因（至少 2 个字）', 'QC_SCRAP_REASON_REQUIRED');
          }
        }
        const decisionReason = body.reason && body.reason.length > 0 ? body.reason : null;

        const decision = await tx.qCDecision.create({
          data: {
            qcRecordId: record.id,
            decision: body.decision,
            releasedQty,
            scrapQty,
            reason: decisionReason,
            decidedById: auth.user.id,
          },
        });

        // R09F：所有已检验数量都有去向（放行或报废）才算质检结算完成；
        // 返工量要等复检决策，订单保持 PENDING_QC。
        const records = await tx.qCRecord.findMany({
          where: { productionOrderId: record.productionOrderId },
          include: { decision: true },
        });
        // R12F：作废记录与作废决策都不参与结算判断。
        const activeRecords = records.filter(isActive);
        const releasedTotal = activeRecords.reduce(
          (sum, row) => sum + (activeDecision(row)?.releasedQty ?? 0),
          0,
        );
        const scrappedTotal = activeRecords.reduce(
          (sum, row) => sum + (activeDecision(row)?.scrapQty ?? 0),
          0,
        );
        const produced = sumActive(record.productionOrder.feedbacks);
        const settled =
          releasedTotal + scrappedTotal >= produced &&
          !activeRecords.some((row) => !activeDecision(row));
        if (settled) {
          await tx.order.update({ where: { id: order.id }, data: { status: 'QC_DONE' } });
        }

        const eventType =
          body.decision === 'PASS'
            ? 'QC_PASSED'
            : body.decision === 'REWORK'
              ? 'QC_REWORKED'
              : 'QC_SCRAPPED';
        const decisionText =
          body.decision === 'PASS'
            ? `放行 ${releasedQty} 件`
            : body.decision === 'REWORK'
              ? `放行 ${releasedQty} 件，返工 ${record.unqualifiedQty} 件待复检`
              : `放行 ${releasedQty} 件，报废 ${scrapQty} 件`;

        await recordEvent(tx, {
          orderId: order.id,
          type: eventType,
          actorId: auth.user.id,
          payload: {
            qcRecordId: record.id,
            round: record.round,
            decisionId: decision.id,
            decision: body.decision,
            releasedQty,
            scrapQty,
            reason: decisionReason,
            settled,
          },
          notify: {
            title: `${order.orderNo} 质检${body.decision === 'PASS' ? '放行' : body.decision === 'REWORK' ? '返工' : '报废'} ${releasedQty + scrapQty} 件`,
            body: settled ? '质检已结算，等待管理员下发包装。' : decisionText,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'qc.decide',
          resourceType: 'qc_decision',
          resourceId: decision.id,
          after: {
            qcRecordId: record.id,
            round: record.round,
            decision: body.decision,
            releasedQty,
            scrapQty,
            reason: decisionReason,
            settled,
          },
        });

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 包装下发 ----------
  app.post('/api/v1/orders/:id/packing-dispatch', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    emptyBody.parse(request.body ?? {});

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'packing.dispatch',
      key: request.headers['idempotency-key'],
      body: { resourceId: id },
      handler: async (tx) => {
        await lockOrder(tx, id);
        const order = await loadOrder(tx, id);
        if (order.status !== 'QC_DONE') throw statusError(order.status, 'QC_DONE');
        const quantities = computeQuantities(order);
        if (quantities.releasedQty <= 0) {
          throw Errors.business('没有可包装的放行合格量', 'NO_RELEASED_QTY');
        }

        await tx.order.update({ where: { id: order.id }, data: { status: 'PACKING' } });

        await recordEvent(tx, {
          orderId: order.id,
          type: 'PACKING_DISPATCHED',
          actorId: auth.user.id,
          payload: { releasedQty: quantities.releasedQty },
          notify: {
            title: `${order.orderNo} 已下发包装`,
            body: `可包装 ${quantities.releasedQty} 件，等待包装反馈。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'packing.dispatch',
          resourceType: 'order',
          resourceId: order.id,
          after: { releasedQty: quantities.releasedQty },
        });

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 包装登记 ----------
  app.post('/api/v1/orders/:id/packing-records', { preHandler: [authenticate, requireRoles('PACKING')] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = packingSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'packing.record',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        await lockOrder(tx, id);
        const order = await loadOrder(tx, id);
        if (order.status !== 'PACKING') throw statusError(order.status, 'PACKING');
        const quantities = computeQuantities(order);
        if (body.quantity > quantities.packableRemaining) {
          throw Errors.business(
            `包装 ${body.quantity} 超过可包装剩余 ${quantities.packableRemaining}`,
            'PACKING_EXCEEDS_REMAINING',
            { packableRemaining: quantities.packableRemaining },
          );
        }

        const item = order.items[0];
        if (!item) throw Errors.business('订单没有产品明细', 'ORDER_ITEM_MISSING');

        const record = await tx.packingRecord.create({
          data: {
            orderId: order.id,
            orderItemId: item.id,
            quantity: body.quantity,
            operatorId: auth.user.id,
          },
        });

        await recordEvent(tx, {
          orderId: order.id,
          type: 'PACKING_RECORDED',
          actorId: auth.user.id,
          payload: { packingRecordId: record.id, quantity: body.quantity },
          notify: {
            title: `${order.orderNo} 已包装 ${body.quantity} 件`,
            body: `累计包装 ${quantities.packedQty + body.quantity} / ${quantities.releasedQty}，等待管理员触发发货。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'packing.record',
          resourceType: 'packing',
          resourceId: record.id,
          after: { quantity: body.quantity, cumulative: quantities.packedQty + body.quantity },
        });

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 触发发货 ----------
  app.post('/api/v1/orders/:id/shipping-trigger', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    emptyBody.parse(request.body ?? {});

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'shipping.trigger',
      key: request.headers['idempotency-key'],
      body: { resourceId: id },
      handler: async (tx) => {
        await lockOrder(tx, id);
        const order = await loadOrder(tx, id);
        if (order.status !== 'PACKING') throw statusError(order.status, 'PACKING');
        const quantities = computeQuantities(order);
        if (quantities.packedQty <= 0) {
          throw Errors.business('尚未包装，不能触发发货', 'NO_PACKED_QTY');
        }

        await tx.order.update({ where: { id: order.id }, data: { status: 'SHIPPING' } });

        await recordEvent(tx, {
          orderId: order.id,
          type: 'SHIPPING_TRIGGERED',
          actorId: auth.user.id,
          payload: { packedQty: quantities.packedQty },
          notify: {
            title: `${order.orderNo} 已触发发货`,
            body: `可发货 ${quantities.packedQty} 件，等待物流登记发货。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'shipping.trigger',
          resourceType: 'order',
          resourceId: order.id,
          after: { packedQty: quantities.packedQty },
        });

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- 发货登记 ----------
  app.post('/api/v1/orders/:id/shipment-records', { preHandler: [authenticate, requireRoles('LOGISTICS')] }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParam.parse(request.params);
    const body = shipmentSchema.parse(request.body);

    const outcome = await runIdempotent({
      actorId: auth.user.id,
      operation: 'shipment.record',
      key: request.headers['idempotency-key'],
      body: { resourceId: id, payload: body },
      handler: async (tx) => {
        await lockOrder(tx, id);
        const order = await loadOrder(tx, id);
        if (order.status !== 'SHIPPING') throw statusError(order.status, 'SHIPPING');
        const quantities = computeQuantities(order);
        const limit = Math.min(quantities.shippableRemaining, quantities.dueRemaining);
        if (body.quantity > limit) {
          throw Errors.business(`发货 ${body.quantity} 超过可发货上限 ${limit}`, 'SHIPMENT_EXCEEDS_LIMIT', {
            shippableRemaining: quantities.shippableRemaining,
            dueRemaining: quantities.dueRemaining,
            limit,
          });
        }

        const item = order.items[0];
        if (!item) throw Errors.business('订单没有产品明细', 'ORDER_ITEM_MISSING');

        const record = await tx.shipmentRecord.create({
          data: {
            orderId: order.id,
            orderItemId: item.id,
            quantity: body.quantity,
            operatorId: auth.user.id,
          },
        });

        const shippedTotal = quantities.shippedQty + body.quantity;
        const completed = shippedTotal >= quantities.orderQty;
        if (completed) {
          await tx.order.update({
            where: { id: order.id },
            data: { status: 'COMPLETED', completedAt: new Date() },
          });
        }

        await recordEvent(tx, {
          orderId: order.id,
          type: 'SHIPMENT_RECORDED',
          actorId: auth.user.id,
          payload: { shipmentId: record.id, quantity: body.quantity, shippedTotal },
          notify: {
            title: completed
              ? `${order.orderNo} 已发货完成`
              : `${order.orderNo} 已发货 ${body.quantity} 件`,
            body: completed
              ? `累计发货 ${shippedTotal} / ${quantities.orderQty}，订单完成。`
              : `累计发货 ${shippedTotal} / ${quantities.orderQty}。`,
          },
        });

        await writeAudit(tx, {
          requestId: request.id,
          actorId: auth.user.id,
          action: 'shipment.record',
          resourceType: 'shipment',
          resourceId: record.id,
          after: { quantity: body.quantity, shippedTotal, completed },
        });

        return finish(tx, order.id, auth.user.role, auth.user.id, auth.user.departmentId, 201);
      },
    });

    reply.headers(replayHeaders(outcome.replayed));
    return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
  });

  // ---------- R08F：生产计件单价可见开关与历史 ----------
  app.patch(
    '/api/v1/productions/:id/price-visibility',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const auth = authContext(request);
      const { id } = idParam.parse(request.params);
      const body = z.object({ visible: z.boolean() }).parse(request.body);

      const outcome = await runIdempotent({
        actorId: auth.user.id,
        operation: 'production.price_visibility',
        key: request.headers['idempotency-key'],
        body: { resourceId: id, payload: body },
        handler: async (tx) => {
          const production = await tx.productionOrder.findUnique({ where: { id } });
          if (!production) {
            throw Errors.notFound('生产任务不存在', 'PRODUCTION_NOT_FOUND');
          }

          const updated = await tx.productionOrder.update({
            where: { id },
            data: { unitPriceVisible: body.visible },
          });

          await writeAudit(tx, {
            requestId: request.id,
            actorId: auth.user.id,
            action: 'production.price_visibility',
            resourceType: 'production',
            resourceId: id,
            before: { unitPriceVisible: production.unitPriceVisible },
            after: { unitPriceVisible: updated.unitPriceVisible },
          });

          return {
            status: 200,
            data: { id: updated.id, unitPriceVisible: updated.unitPriceVisible },
            resourceId: id,
          };
        },
      });

      reply.headers(replayHeaders(outcome.replayed));
      return ok(reply, outcome.data);
    },
  );

  app.get(
    '/api/v1/productions/:id/price-visibility-history',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id } = idParam.parse(request.params);
      const rows = await prisma.auditLog.findMany({
        where: { action: 'production.price_visibility', resourceId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 100,
        include: { actor: { select: { displayName: true } } },
      });

      return ok(
        reply,
        rows.map((row) => ({
          id: row.id,
          actorName: row.actor?.displayName ?? null,
          before: row.beforeJson,
          after: row.afterJson,
          createdAt: row.createdAt.toISOString(),
        })),
      );
    },
  );
}