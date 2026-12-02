import { config } from '../config.ts';
import { Prisma } from '../generated/prisma/client.ts';
import type { Order, OrderItem } from '../generated/prisma/client.ts';
import type { OrderStatus, Role } from '../generated/prisma/enums.ts';
import { UNDO_WINDOW_MS } from '../lib/clock.ts';
import { toDateOnly } from '../lib/time.ts';
import {
  activeDecision,
  computeAllowedActions,
  computeProfit,
  computeQuantities,
  isActive,
  sumActive,
  type FlowQuantities,
  type OrderAction,
  type OrderFlowRow,
  type OrderListRow,
} from './flow.ts';

export type OrderWithItems = Order & {
  items: OrderItem[];
  owner?: { displayName: string } | null;
};

/** 与前端 STATUS_META 保持一致的中文状态名。 */
export const STATUS_LABELS: Record<string, string> = {
  PENDING_PURCHASE: '待采购',
  PURCHASING: '采购中',
  IN_PRODUCTION: '生产中',
  PENDING_QC: '待质检',
  QC_DONE: '质检完成',
  PACKING: '包装中',
  SHIPPING: '发货中',
  COMPLETED: '已完成',
};

/** 金额字段只对管理员可见；生产单价另有任务级开关。 */
export function canSeeMoney(role: Role): boolean {
  return role === 'ADMIN';
}

function canSeeCustomerContact(role: Role): boolean {
  return role === 'ADMIN' || role === 'LOGISTICS';
}

function itemsTotal(items: OrderItem[]): Prisma.Decimal {
  return items.reduce(
    (total, item) => total.plus(item.unitPrice.times(item.quantity)),
    new Prisma.Decimal(0),
  );
}

export function toOrderSummary(order: OrderWithItems, role: Role) {
  const showMoney = canSeeMoney(role);
  const total = itemsTotal(order.items);

  return {
    id: order.id,
    orderNo: order.orderNo,
    externalOrderNo: order.externalOrderNo ?? null,
    customerId: order.customerId,
    customerName: order.customerName,
    customerContact: canSeeCustomerContact(role) ? order.customerContact : null,
    dueDate: toDateOnly(order.dueDate),
    status: order.status,
    remark: order.remark,
    itemCount: order.items.length,
    ownerId: order.ownerId,
    ownerName: order.owner?.displayName ?? null,
    productSummary:
      order.items.length === 0
        ? '—'
        : order.items.length === 1
          ? order.items[0]!.productName
          : `${order.items[0]!.productName} 等 ${order.items.length} 项`,
    totalQuantity: order.items.reduce((sum, item) => sum + item.quantity, 0),
    totalAmount: showMoney ? total.toFixed(2) : null,
    moneyVisible: showMoney,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    completedAt: order.completedAt?.toISOString() ?? null,
    allowedActions: [] as string[],
  };
}

/** 订单行的六段工序：顺序固定，前端按下标渲染成色带。 */
export type StageKey = 'purchase' | 'arrival' | 'production' | 'qc' | 'packing' | 'shipping';
export type StageState = 'done' | 'doing' | 'blocked' | 'todo';

export interface OrderStage {
  key: StageKey;
  state: StageState;
  label: string;
}

export const STAGE_ORDER: StageKey[] = [
  'purchase',
  'arrival',
  'production',
  'qc',
  'packing',
  'shipping',
];

const STAGE_WORDS: Record<StageKey, { todo: string; doing: string; done: string }> = {
  purchase: { todo: '待采购', doing: '采购中', done: '已下单' },
  arrival: { todo: '待到货', doing: '部分到货', done: '已到货' },
  production: { todo: '待生产', doing: '生产中', done: '已完工' },
  qc: { todo: '待质检', doing: '质检中', done: '已质检' },
  packing: { todo: '待包装', doing: '包装中', done: '已包装' },
  shipping: { todo: '待发货', doing: '发货中', done: '已发货' },
};

/**
 * 当前工序还没留下任何数量时，不能写成「…中」（采购还没下单、货一件没到、
 * 质检还没登记，说「进行中」都是假话），退回待办措辞；派工即算开工的
 * 生产/包装/发货仍用「…中」。
 */
function doingLabel(key: StageKey, started: boolean): string {
  if (started) return STAGE_WORDS[key].doing;
  return STAGE_WORDS[key].todo;
}

const ACTIVE_STAGE: Record<OrderStatus, StageKey | null> = {
  PENDING_PURCHASE: 'purchase',
  PURCHASING: 'arrival',
  IN_PRODUCTION: 'production',
  PENDING_QC: 'qc',
  QC_DONE: 'qc',
  PACKING: 'packing',
  SHIPPING: 'shipping',
  COMPLETED: null,
};

/**
 * 阶段态由「数量是否走完」+「状态机当前停在哪」共同决定：
 * 数量达标 = done，当前工序 = doing，逾期卡在当前工序 = blocked，其余 todo。
 */
export function computeStages(
  quantities: FlowQuantities,
  status: OrderStatus,
  dueDate: string,
  today: string,
): OrderStage[] {
  const target: Record<StageKey, number> = {
    purchase: quantities.orderQty,
    arrival: quantities.purchaseQty,
    production: quantities.orderQty,
    qc: quantities.producedQty,
    packing: quantities.releasedQty || quantities.qualifiedQty,
    shipping: quantities.packedQty,
  };
  const value: Record<StageKey, number> = {
    purchase: quantities.purchaseQty,
    arrival: quantities.arrivedQty,
    production: quantities.producedQty,
    qc: quantities.inspectedQty,
    packing: quantities.packedQty,
    shipping: quantities.shippedQty,
  };

  // 采购单还没建出来时，状态虽然已是「采购中」，实际仍停在采购段
  const active =
    status === 'PURCHASING' && quantities.purchaseQty === 0
      ? 'purchase'
      : ACTIVE_STAGE[status];
  const overdue = status !== 'COMPLETED' && dueDate < today;

  // 该工序是否真的动过工：采购看有没有下单，到货/质检看数量；
  // 生产、包装、发货以「派工」为开工，状态已推进就写「…中」，与筛选器用词一致
  const started: Record<StageKey, boolean> = {
    purchase: status === 'PURCHASING',
    arrival: quantities.arrivedQty > 0,
    production: true,
    qc: quantities.inspectedQty > 0,
    packing: true,
    shipping: true,
  };

  return STAGE_ORDER.map((key) => {
    let state: StageState;
    if (status === 'COMPLETED') state = 'done';
    else if (target[key] > 0 && value[key] >= target[key]) state = 'done';
    else if (key === active) state = overdue ? 'blocked' : 'doing';
    else state = 'todo';

    const words = STAGE_WORDS[key];
    const label =
      state === 'blocked'
        ? '逾期'
        : state === 'done'
          ? words.done
          : state === 'doing'
            ? doingLabel(key, started[key])
            : words.todo;

    return { key, state, label };
  });
}

/** 列表行：在摘要上补六段工序色带。 */
export function toOrderSummaryWithStages(order: OrderListRow, role: Role, today: string) {
  const summary = toOrderSummary(order, role);
  return {
    ...summary,
    stages: computeStages(computeQuantities(order), order.status, summary.dueDate, today),
  };
}

/** 待办卡上的「本次可处理量」——与对应动作的数量闸门同源。 */
function taskQuantity(
  action: OrderAction,
  quantities: FlowQuantities,
  productionQty: number,
  platingAllocatableQty: number,
): number {
  const raw = (() => {
    switch (action) {
      case 'create-purchase':
        return quantities.orderQty;
      case 'record-arrival':
        return quantities.purchaseQty - quantities.arrivedQty;
      case 'create-plating':
        return platingAllocatableQty;
      case 'send-plating':
        return quantities.platingOutstandingQty;
      case 'receive-plating':
        return Math.max(0, quantities.platingSentQty - quantities.platingReceivedQty);
      case 'dispatch-production':
        // 需电镀时只能生产已收回的数量；部分电镀会限制本次任务规模。
        return quantities.platingRequiredQty > 0
          ? quantities.platingReceivedQty
          : quantities.arrivedQty;
      case 'production-feedback':
        return productionQty - quantities.producedQty;
      case 'dispatch-qc':
        return quantities.producedQty;
      case 'qc-entry': {
        const uninspected = Math.max(0, quantities.producedQty - quantities.inspectedQty);
        return uninspected + quantities.reworkPendingQty;
      }
      case 'qc-decision':
        return quantities.undecidedQty;
      case 'dispatch-packing':
      case 'record-packing':
        return quantities.packableRemaining;
      case 'trigger-shipping':
        return quantities.packedQty;
      case 'record-shipment':
        return quantities.shippableRemaining;
    }
  })();
  return Math.max(0, raw);
}

export interface TaskItem extends ReturnType<typeof toOrderSummaryWithStages> {
  action: OrderAction;
  taskQty: number;
}

/**
 * 待办队列的一行：只保留当前角色**立刻能推进**的订单，并带上主操作与数量。
 * 没有可执行动作时返回 null，调用方据此过滤。
 */
export function toTaskItem(
  order: OrderListRow,
  role: Role,
  userId: string,
  departmentId: string | null,
  today: string,
): TaskItem | null {
  const quantities = computeQuantities(order);
  const actions = computeAllowedActions(order, quantities, role, userId, departmentId);
  const action = actions[0];
  if (!action) return null;

  const productionQty = order.productions.at(-1)?.quantity ?? 0;
  const platingAllocatableQty = order.purchaseOrders.reduce(
    (poAcc, po) =>
      poAcc +
      po.items
        .filter((item) => item.platingRequired === true)
        .reduce((itemAcc, item) => {
          const arrived = item.arrivals
            .filter((arrival) => !arrival.voidedAt)
            .reduce((acc, arrival) => acc + arrival.quantity, 0);
          const allocated = (item.platingOrders ?? []).reduce(
            (acc, plating) => acc + plating.quantity,
            0,
          );
          return itemAcc + Math.max(0, arrived - allocated);
        }, 0),
    0,
  );

  return {
    ...toOrderSummaryWithStages(order, role, today),
    action,
    taskQty: taskQuantity(action, quantities, productionQty, platingAllocatableQty),
  };
}

/** 各角色关心的状态：只查这些状态的订单，避免把整张表拉进内存再做动作判定。 */
export const TASK_STATUSES: Record<Role, OrderStatus[]> = {
  ADMIN: [
    'PENDING_PURCHASE',
    'PURCHASING',
    'IN_PRODUCTION',
    'PENDING_QC',
    'QC_DONE',
    'PACKING',
  ],
  LOGISTICS: ['PURCHASING', 'SHIPPING'],
  PRODUCTION: ['IN_PRODUCTION'],
  QC: ['PENDING_QC'],
  PACKING: ['PACKING'],
};

export function toOrderDetail(
  order: OrderFlowRow,
  role: Role,
  userId: string,
  departmentId: string | null,
  departmentPriceVisible = false,
  currentTime: Date = new Date(),
) {
  const showMoney = canSeeMoney(role);
  const summary = toOrderSummary(order, role);
  const quantities = computeQuantities(order);
  const actions = computeAllowedActions(order, quantities, role, userId, departmentId);

  const purchase = order.purchaseOrders[0] ?? null;
  const production = order.productions.at(-1) ?? null;
  const qcRecords = production?.qcRecords ?? [];
  // R12F：作废记录留在 DTO 里给现场看「哪条被撤了」，但「最近一轮」只看有效记录。
  const activeQcRecords = qcRecords.filter(isActive);
  const qc = activeQcRecords.at(-1) ?? null;
  // R09F：下一轮复检只针对“已判返工但尚未复检”的数量。
  const pendingReinspection = activeQcRecords
    .filter((record) => activeDecision(record)?.decision === 'REWORK')
    .map((record) => {
      const reinspected = activeQcRecords
        .filter((child) => child.parentQcRecordId === record.id)
        .reduce((sum, child) => sum + child.inspectedQty, 0);
      return { parentQcRecordId: record.id, quantity: Math.max(0, record.unqualifiedQty - reinspected) };
    })
    .find((row) => row.quantity > 0) ?? null;

  /**
   * R12F：撤销/修正资格由服务端算，前端只渲染。
   * 窗口内：原操作者或管理员；超时后：仅管理员（修正）。
   *
   * remainingMs 是服务端口径的剩余毫秒，前端据此本地递减，
   * 不再用客户端时钟去减绝对时间（客户端时钟偏移会把倒计时带偏）。
   */
  const reversible = (record: { operatorId: string; createdAt: Date; voidedAt: Date | null }) => {
    if (record.voidedAt) {
      return { canUndo: false, canCorrect: false, undoableUntil: null, remainingMs: null };
    }
    const isAdmin = role === 'ADMIN';
    // 上限就是窗口本身：记录时间在未来（时钟漂移）时最多显示 10 分钟，不会跑出 8 小时倒计时。
    const remainingMs = Math.min(
      record.createdAt.getTime() + UNDO_WINDOW_MS - currentTime.getTime(),
      UNDO_WINDOW_MS,
    );
    const withinWindow = remainingMs >= 0;
    const canUndo = withinWindow && (isAdmin || record.operatorId === userId);
    return {
      canUndo,
      canCorrect: isAdmin,
      undoableUntil: withinWindow
        ? new Date(record.createdAt.getTime() + UNDO_WINDOW_MS).toISOString()
        : null,
      remainingMs: canUndo ? remainingMs : null,
    };
  };
  const voidFields = (record: {
    voidedAt: Date | null;
    voidReason: string | null;
    voidedBy?: { displayName: string } | null;
  }) => ({
    voidedAt: record.voidedAt?.toISOString() ?? null,
    voidReason: record.voidReason,
    voidedByName: record.voidedBy?.displayName ?? null,
  });

  const mappedQcRecords = qcRecords.map((record) => {
    const decision = activeDecision(record);
    return {
      id: record.id,
      round: record.round,
      parentQcRecordId: record.parentQcRecordId,
      inspectedQty: record.inspectedQty,
      qualifiedQty: record.qualifiedQty,
      unqualifiedQty: record.unqualifiedQty,
      defectRatePercent: record.defectRatePercent.toFixed(2),
      exceedsThreshold: record.exceedsThreshold,
      defectReasonCode: record.defectReasonCode ?? null,
      defectReasonNote: record.defectReasonNote ?? null,
      operatorName: record.operator.displayName,
      createdAt: record.createdAt.toISOString(),
      ...voidFields(record),
      undo: reversible(record),
      decision: decision
        ? {
            decision: decision.decision,
            releasedQty: decision.releasedQty,
            scrapQty: decision.scrapQty,
            reason: decision.reason ?? null,
            decidedByName: record.decision!.decidedBy.displayName,
            createdAt: record.decision!.createdAt.toISOString(),
          }
        : null,
    };
  });

  return {
    ...summary,
    allowedActions: ['view', ...actions],
    createdByName: order.createdBy.displayName,
    items: order.items.map((item) => ({
      id: item.id,
      productName: item.productName,
      spec: item.spec,
      quantity: item.quantity,
      unitPrice: showMoney ? item.unitPrice.toFixed(2) : null,
      lineAmount: showMoney ? item.unitPrice.times(item.quantity).toFixed(2) : null,
    })),
    flow: {
      quantities,
      purchase: purchase
        ? {
            id: purchase.id,
            supplierName: purchase.supplierName,
            createdAt: purchase.createdAt.toISOString(),
            items: purchase.items.map((item) => ({
              id: item.id,
              partName: item.partName,
              partSpec: item.partSpec,
              quantity: item.quantity,
              unitPrice: showMoney ? item.unitPrice.toFixed(2) : null,
              platingRequired: item.platingRequired,
              platingQty: item.platingOrders.reduce((sum, row) => sum + row.quantity, 0),
              platingReceivedQty: item.platingOrders
                .filter((row) => row.status === 'RECEIVED')
                .reduce((sum, row) => sum + row.quantity, 0),
              // R12F：作废到货不计入到货量，但仍逐行返回，前端灰显并标原因。
              arrivedQty: sumActive(item.arrivals),
              arrivals: item.arrivals.map((arrival) => ({
                id: arrival.id,
                quantity: arrival.quantity,
                operatorName: arrival.operator.displayName,
                createdAt: arrival.createdAt.toISOString(),
                ...voidFields(arrival),
                undo: reversible(arrival),
              })),
            })),
          }
        : null,
      plating: purchase
        ? {
            required: quantities.platingRequiredQty > 0,
            notApplicable: quantities.platingRequiredQty === 0,
            sentQty: quantities.platingSentQty,
            receivedQty: quantities.platingReceivedQty,
            outstandingQty: quantities.platingOutstandingQty,
            orders: order.platingOrders.map((plating) => ({
              id: plating.id,
              purchaseItemId: plating.purchaseItemId,
              partName: plating.purchaseItem.partName,
              partSpec: plating.purchaseItem.partSpec,
              supplierName: plating.supplierName,
              quantity: plating.quantity,
              unitPrice: showMoney ? plating.unitPrice.toFixed(2) : null,
              amount: showMoney ? plating.unitPrice.times(plating.quantity).toFixed(2) : null,
              status: plating.status,
              sentAt: plating.sentAt?.toISOString() ?? null,
              receivedAt: plating.receivedAt?.toISOString() ?? null,
              createdAt: plating.createdAt.toISOString(),
            })),
          }
        : null,
      production: production
          ? {
              id: production.id,
              departmentId: production.departmentId,
              departmentName: production.department.name,
              departmentCategory: production.department.category,
              employeeName: production.employee?.name ?? null,
              processName: production.processName,
              quantity: production.quantity,
              completedQty: sumActive(production.feedbacks),
              unitPrice: showMoney ? production.unitPrice.toFixed(2) : null,
              unitPriceVisible: production.unitPriceVisible,
              // R08F：仅本部门生产角色，在任务级开关或本部门开关开启时可见工艺单价。
              unitPriceForWorker:
                role === 'PRODUCTION' &&
                departmentId !== null &&
                production.departmentId === departmentId &&
                (production.unitPriceVisible || departmentPriceVisible)
                  ? production.unitPrice.toFixed(2)
                  : null,
              dueDate: production.dueDate ? toDateOnly(production.dueDate) : null,
              createdAt: production.createdAt.toISOString(),
              // R12F：带上作废标记，前端才能把撤销掉的反馈标出来。
              feedback: production.feedbacks.at(-1)
                ? {
                    id: production.feedbacks.at(-1)!.id,
                    quantity: production.feedbacks.at(-1)!.quantity,
                    operatorName: production.feedbacks.at(-1)!.operator.displayName,
                    createdAt: production.feedbacks.at(-1)!.createdAt.toISOString(),
                    ...voidFields(production.feedbacks.at(-1)!),
                    undo: reversible(production.feedbacks.at(-1)!),
                  }
                : null,
              // R12F：完整反馈列表（含撤销重录后的历史作废记录），供录入记录面板完整留痕。
              feedbacks: production.feedbacks.map((fb) => ({
                id: fb.id,
                quantity: fb.quantity,
                operatorName: fb.operator.displayName,
                createdAt: fb.createdAt.toISOString(),
                ...voidFields(fb),
                undo: reversible(fb),
              })),
            }
          : null,
      qc: qc
        ? {
            id: qc.id,
            inspectedQty: qc.inspectedQty,
            qualifiedQty: qc.qualifiedQty,
            unqualifiedQty: qc.unqualifiedQty,
            defectRatePercent: qc.defectRatePercent.toFixed(2),
            exceedsThreshold: qc.exceedsThreshold,
            defectReasonCode: qc.defectReasonCode ?? null,
            defectReasonNote: qc.defectReasonNote ?? null,
            round: qc.round,
            parentQcRecordId: qc.parentQcRecordId,
            operatorName: qc.operator.displayName,
            createdAt: qc.createdAt.toISOString(),
            ...voidFields(qc),
            undo: reversible(qc),
            decision: activeDecision(qc)
              ? {
                  decision: activeDecision(qc)!.decision,
                  releasedQty: activeDecision(qc)!.releasedQty,
                  scrapQty: activeDecision(qc)!.scrapQty,
                  reason: activeDecision(qc)!.reason ?? null,
                  decidedByName: qc.decision!.decidedBy.displayName,
                  createdAt: qc.decision!.createdAt.toISOString(),
                }
              : null,
            records: mappedQcRecords,
            pendingReinspection,
          }
        : null,
      qcThresholdPercent: config.qcDefectThresholdPercent,
      // R12F：即使全部质检记录都被撤销（flow.qc 为 null），仍保留作废记录供录入台账灰显。
      qcRecords: mappedQcRecords,
      packing: {
        dispatched: order.status === 'PACKING' || order.status === 'SHIPPING' || order.status === 'COMPLETED',
        records: order.packingRecords.map((record) => ({
          id: record.id,
          quantity: record.quantity,
          operatorName: record.operator.displayName,
          createdAt: record.createdAt.toISOString(),
          ...voidFields(record),
          undo: reversible(record),
        })),
      },
      shipping: {
        triggered: order.status === 'SHIPPING' || order.status === 'COMPLETED',
        records: order.shipments.map((record) => ({
          id: record.id,
          quantity: record.quantity,
          operatorName: record.operator.displayName,
          createdAt: record.createdAt.toISOString(),
          ...voidFields(record),
          undo: reversible(record),
        })),
      },
      profit: showMoney ? computeProfit(order) : null,
    },
    timeline: order.timelineEvents.map((event) => ({
      id: event.id,
      type: event.type,
      payload: event.payload,
      createdAt: event.createdAt.toISOString(),
      actorName: event.actor.displayName,
    })),
  };
}