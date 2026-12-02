import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, authContext, requireAdmin } from '../auth/guards.ts';
import { prisma } from '../db.ts';
import { flowInclude, listFlowInclude } from '../domain/flow.ts';
import { toOrderDetail, toOrderSummaryWithStages } from '../domain/orders.ts';
import { Errors } from '../errors.ts';
import { OrderStatus } from '../generated/prisma/enums.ts';
import { ok } from '../http/respond.ts';
import { writeAudit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { replayHeaders, runIdempotent } from '../lib/idempotency.ts';
import { ensureProductInventories } from '../lib/inventory.ts';
import { captureProfitSnapshot } from '../lib/profit-snapshot.ts';
import { nextSequence } from '../lib/sequence.ts';
import { isDateOnly, parseDateOnly, shanghaiDateKey } from '../lib/time.ts';

const orderItemSchema = z.object({
  productName: z.string().trim().min(1, '产品名称不能为空').max(100),
  spec: z.string().trim().min(1, '规格不能为空').max(200),
  quantity: z.number().int('数量必须是整数').min(1, '数量必须大于 0').max(10_000_000),
  unitPrice: z
    .string()
    .regex(/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/, '单价必须是非负金额，最多两位小数'),
});

const createOrderSchema = z.object({
  customerId: z.string().uuid('客户 ID 不合法'),
  customerContact: z.string().trim().max(50).optional(),
  /** R03F：人工外部单号，仅展示与搜索，不代替内部关联。 */
  externalOrderNo: z.string().trim().max(60, '外部单号最多 60 个字符').optional(),
  dueDate: z.string().refine(isDateOnly, '交期必须是 YYYY-MM-DD 格式的有效日期'),
  remark: z.string().trim().max(500).optional(),
  /** 不填时默认创建人自己负责，和后端回填口径一致。 */
  ownerId: z.string().uuid('负责人 ID 不合法').optional(),
  items: z.array(orderItemSchema).min(1, '至少需要一个产品明细').max(100),
});

const listQuerySchema = z.object({
  status: z.nativeEnum(OrderStatus).optional(),
  keyword: z.string().trim().max(100).optional(),
  customerId: z.string().uuid().optional(),
  ownerId: z.string().uuid().optional(),
  from: z.string().refine(isDateOnly, '起始日期必须是 YYYY-MM-DD 格式的有效日期').optional(),
  to: z.string().refine(isDateOnly, '结束日期必须是 YYYY-MM-DD 格式的有效日期').optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const idParamSchema = z.object({ id: z.string().uuid('订单 ID 不合法') });

async function nextOrderNo(tx: Parameters<typeof nextSequence>[0]): Promise<string> {
  const dateKey = shanghaiDateKey().replaceAll('-', '');
  const value = await nextSequence(tx, `order:${dateKey}`);
  return `XZ-${dateKey}-${String(value).padStart(4, '0')}`;
}

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  /** R03F：订单负责人下拉选项（所有登录用户可查，仅返回 id 与显示名，不暴露账号管理字段）。 */
  app.get('/api/v1/orders/owners', { preHandler: authenticate }, async (_request, reply) => {
    const owners = await prisma.adminUser.findMany({
      where: {
        OR: [
          { role: 'ADMIN', active: true },
          { ordersOwned: { some: {} } },
        ],
      },
      select: { id: true, displayName: true, active: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return ok(
      reply,
      owners.map((row) => ({ id: row.id, displayName: row.displayName, active: row.active })),
    );
  });

  app.get('/api/v1/orders', { preHandler: authenticate }, async (request, reply) => {
    const auth = authContext(request);
    const query = listQuerySchema.parse(request.query);

    const from = query.from ? new Date(`${query.from}T00:00:00+08:00`) : null;
    const to = query.to ? new Date(`${query.to}T23:59:59.999+08:00`) : null;
    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.ownerId ? { ownerId: query.ownerId } : {}),
      ...(from || to
        ? {
            createdAt: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
      ...(query.keyword
        ? {
            OR: [
              { orderNo: { contains: query.keyword, mode: 'insensitive' as const } },
              { externalOrderNo: { contains: query.keyword, mode: 'insensitive' as const } },
              { customerName: { contains: query.keyword, mode: 'insensitive' as const } },
              {
                items: {
                  some: {
                    productName: { contains: query.keyword, mode: 'insensitive' as const },
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [total, orders] = await prisma.$transaction([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        include: listFlowInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);

    const today = shanghaiDateKey();

    return ok(
      reply,
      orders.map((order) => toOrderSummaryWithStages(order, auth.user.role, today)),
      200,
      {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    );
  });

  app.get('/api/v1/orders/:id', { preHandler: authenticate }, async (request, reply) => {
    const auth = authContext(request);
    const { id } = idParamSchema.parse(request.params);

    const order = await prisma.order.findUnique({
      where: { id },
      include: flowInclude,
    });

    if (!order) throw Errors.notFound('订单不存在', 'ORDER_NOT_FOUND');

    return ok(
      reply,
      toOrderDetail(
        order,
        auth.user.role,
        auth.user.id,
        auth.user.departmentId,
        auth.user.department?.unitPriceVisible ?? false,
        // R12F：与撤销守卫共用同一时钟。
        now(),
      ),
    );
  });

  /** R15F：订单利润快照版本历史（仅管理员可见，非管理员 403）。 */
  app.get(
    '/api/v1/orders/:id/profit-snapshots',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id } = idParamSchema.parse(request.params);
      const exists = await prisma.order.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw Errors.notFound('订单不存在', 'ORDER_NOT_FOUND');

      const snapshots = await prisma.orderProfitSnapshot.findMany({
        where: { orderId: id },
        orderBy: { version: 'desc' },
        include: { actor: { select: { displayName: true } } },
      });

      return ok(
        reply,
        snapshots.map((row) => ({
          id: row.id,
          version: row.version,
          formulaVersion: row.formulaVersion,
          triggerEvent: row.triggerEvent,
          sales: row.sales.toFixed(2),
          purchaseCost: row.purchaseCost.toFixed(2),
          productionCost: row.productionCost.toFixed(2),
          platingCost: row.platingCost.toFixed(2),
          profit: row.profit.toFixed(2),
          marginPercent: row.marginPercent.toFixed(2),
          actorName: row.actor.displayName,
          createdAt: row.createdAt.toISOString(),
        })),
      );
    },
  );

  app.post(
    '/api/v1/orders',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const auth = authContext(request);
      const body = createOrderSchema.parse(request.body);

      const outcome = await runIdempotent({
        actorId: auth.user.id,
        operation: 'order.create',
        key: request.headers['idempotency-key'],
        body,
        handler: async (tx) => {
          const customer = await tx.customer.findUnique({ where: { id: body.customerId } });
          if (!customer || !customer.active) {
            throw Errors.business('客户不存在或已停用', 'CUSTOMER_NOT_FOUND');
          }

          let ownerId = auth.user.id;
          if (body.ownerId) {
            const owner = await tx.adminUser.findUnique({
              where: { id: body.ownerId },
              select: { id: true, active: true, role: true },
            });
            if (!owner || !owner.active || owner.role !== 'ADMIN') {
              throw Errors.business('指定的订单负责人不存在、已停用或非管理员', 'OWNER_INVALID');
            }
            ownerId = owner.id;
          }

          const orderNo = await nextOrderNo(tx);

          const externalOrderNo = body.externalOrderNo ? body.externalOrderNo : null;
          const order = await tx.order.create({
            data: {
              orderNo,
              externalOrderNo,
              customerId: customer.id,
              customerName: customer.name,
              customerContact: body.customerContact ?? customer.contact,
              dueDate: parseDateOnly(body.dueDate),
              remark: body.remark,
              status: 'PENDING_PURCHASE',
              createdById: auth.user.id,
              ownerId,
              items: {
                create: body.items.map((item) => ({
                  productName: item.productName,
                  spec: item.spec,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice,
                })),
              },
            },
            include: {
              items: true,
              createdBy: { select: { displayName: true } },
            },
          });

          // 订单产品登记进商品库存台账（数量保持 0），保证库存页可查
          await ensureProductInventories(tx, body.items);

          // R15F：建单即留存 v1 利润快照。
          await captureProfitSnapshot(tx, order.id, 'ORDER_CREATED', auth.user.id);

          await tx.timelineEvent.create({
            data: {
              orderId: order.id,
              type: 'ORDER_CREATED',
              actorId: auth.user.id,
              payload: {
                orderNo: order.orderNo,
                externalOrderNo: order.externalOrderNo,
                itemCount: order.items.length,
                totalQuantity: order.items.reduce((sum, item) => sum + item.quantity, 0),
              },
            },
          });

          await writeAudit(tx, {
            requestId: request.id,
            actorId: auth.user.id,
            action: 'order.create',
            resourceType: 'order',
            resourceId: order.id,
            after: {
              orderNo: order.orderNo,
              externalOrderNo: order.externalOrderNo,
              customerId: order.customerId,
              ownerId: order.ownerId,
              status: order.status,
              itemCount: order.items.length,
            },
          });

          const created = await tx.order.findUniqueOrThrow({
            where: { id: order.id },
            include: flowInclude,
          });

          return {
            status: 201,
            data: toOrderDetail(
              created,
              auth.user.role,
              auth.user.id,
              auth.user.departmentId,
              auth.user.department?.unitPriceVisible ?? false,
              // R12F：与撤销守卫共用同一时钟。
              now(),
            ),
            resourceId: order.id,
          };
        },
      });

      reply.headers(replayHeaders(outcome.replayed));
      return ok(reply, outcome.data, outcome.replayed ? 200 : 201);
    },
  );
}