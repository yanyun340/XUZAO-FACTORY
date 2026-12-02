import { config } from '../config.ts';
import { Prisma } from '../generated/prisma/client.ts';
import type { OrderStatus, Role } from '../generated/prisma/enums.ts';

/** R15F：利润计算公式版本标识。公式调整时递增，历史快照可区分口径。 */
export const PROFIT_FORMULA_VERSION = 'v1.0';

/** R09F：质检不合格原因码白名单。 */
export const QC_DEFECT_REASON_CODES = [
  'SURFACE_DEFECT',
  'DIMENSION_ERROR',
  'MATERIAL_DEFECT',
  'ASSEMBLY_DEFECT',
  'PLATING_DEFECT',
  'OTHER',
] as const;

export type QcDefectReasonCode = (typeof QC_DEFECT_REASON_CODES)[number];

/**
 * R09F：计算不合格率与是否超阈。
 * - 分母为本次检验量，零检验量拒绝（不允许 NaN）。
 * - 超阈使用严格大于（>），恰好等于阈值不标超阈。
 * - 使用 Decimal 精确比较，避免浮点误差。
 */
export function computeDefectMetrics(
  inspectedQty: number,
  unqualifiedQty: number,
  thresholdPercent: number = config.qcDefectThresholdPercent,
): { defectRatePercent: string; exceedsThreshold: boolean; thresholdPercent: number } {
  if (!Number.isInteger(inspectedQty) || inspectedQty <= 0) {
    throw new Error('检验量必须是正整数');
  }
  const rate = new Prisma.Decimal(unqualifiedQty).times(100).div(inspectedQty);
  const threshold = new Prisma.Decimal(thresholdPercent);
  return {
    defectRatePercent: rate.toDecimalPlaces(2).toFixed(2),
    exceedsThreshold: rate.gt(threshold),
    thresholdPercent,
  };
}

/**
 * 订单主链所需的完整聚合。
 * 一次查询取回采购、到货、生产、质检、包装、发货记录，供详情页与动作守卫共用。
 */
export const flowInclude = {
  items: true,
  createdBy: { select: { displayName: true } },
  owner: { select: { displayName: true } },
  timelineEvents: {
    orderBy: { createdAt: 'asc' },
    include: { actor: { select: { displayName: true } } },
  },
  platingOrders: {
    orderBy: { createdAt: 'asc' },
    include: { purchaseItem: { select: { partName: true, partSpec: true } } },
  },
  purchaseOrders: {
    orderBy: { createdAt: 'asc' },
    include: {
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          arrivals: {
            orderBy: { createdAt: 'asc' },
            include: {
              operator: { select: { displayName: true } },
              voidedBy: { select: { displayName: true } },
            },
          },
          platingOrders: { orderBy: { createdAt: 'asc' } },
        },
      },
    },
  },
  productions: {
    orderBy: { createdAt: 'asc' },
    include: {
      department: { select: { name: true, category: true } },
      employee: { select: { name: true } },
      feedbacks: {
        orderBy: { createdAt: 'asc' },
        include: {
          operator: { select: { displayName: true } },
          voidedBy: { select: { displayName: true } },
        },
      },
      qcRecords: {
        orderBy: { createdAt: 'asc' },
        include: {
          operator: { select: { displayName: true } },
          voidedBy: { select: { displayName: true } },
          decision: { include: { decidedBy: { select: { displayName: true } } } },
        },
      },
    },
  },
  packingRecords: {
    orderBy: { createdAt: 'asc' },
    include: {
      operator: { select: { displayName: true } },
      voidedBy: { select: { displayName: true } },
    },
  },
  shipments: {
    orderBy: { createdAt: 'asc' },
    include: {
      operator: { select: { displayName: true } },
      voidedBy: { select: { displayName: true } },
    },
  },
  profitSnapshots: {
    orderBy: { version: 'desc' },
    take: 1,
  },
} satisfies Prisma.OrderInclude;

export type OrderFlowRow = Prisma.OrderGetPayload<{ include: typeof flowInclude }>;

/**
 * 列表页只需要算数量与阶段，不需要时间线、操作人姓名等重字段。
 * 与 flowInclude 保持同一张关系图，但砍掉展示用关联。
 */
export const listFlowInclude = {
  items: true,
  owner: { select: { displayName: true } },
  purchaseOrders: {
    include: { items: { include: { arrivals: true, platingOrders: true } } },
  },
  productions: {
    include: { feedbacks: true, qcRecords: { include: { decision: true } } },
  },
  packingRecords: true,
  shipments: true,
} satisfies Prisma.OrderInclude;

export type OrderListRow = Prisma.OrderGetPayload<{ include: typeof listFlowInclude }>;

/** computeQuantities 只依赖这几个集合；列表行与详情行都满足。 */
export type QuantitySource = {
  items: ReadonlyArray<{ quantity: number }>;
  purchaseOrders: ReadonlyArray<{
    items: ReadonlyArray<{
      quantity: number;
      platingRequired?: boolean;
      arrivals: ReadonlyArray<{ quantity: number; voidedAt?: Date | null }>;
      platingOrders?: ReadonlyArray<{ quantity: number; status: string }>;
    }>;
  }>;
  productions: ReadonlyArray<{
    feedbacks: ReadonlyArray<{ quantity: number; voidedAt?: Date | null }>;
    qcRecords: ReadonlyArray<{
      id: string;
      inspectedQty: number;
      qualifiedQty: number;
      unqualifiedQty: number;
      round: number;
      parentQcRecordId: string | null;
      voidedAt?: Date | null;
      decision: {
        decision: string;
        releasedQty: number;
        scrapQty: number;
        voidedAt?: Date | null;
      } | null;
    }>;
  }>;
  packingRecords: ReadonlyArray<{ quantity: number; voidedAt?: Date | null }>;
  shipments: ReadonlyArray<{ quantity: number; voidedAt?: Date | null }>;
};

/** R12F：作废记录不参与任何数量计算。 */
export function isActive(row: { voidedAt?: Date | null }): boolean {
  return !row.voidedAt;
}

/** R12F：过滤作废行后求和。routes 里的裸 reduce 都应改用它。 */
export function sumActive(rows: ReadonlyArray<{ quantity: number; voidedAt?: Date | null }>): number {
  return rows.reduce((total, row) => (isActive(row) ? total + row.quantity : total), 0);
}

/**
 * R12F：有效决策。作废的决策行仍在表里，但语义上「没有决策」。
 * 两种作废都要处理：记录被作废（随记录一起作废），以及决策自己被作废。
 */
export function activeDecision<
  T extends { decision: unknown; voidedAt?: Date | null },
>(record: T): T['decision'] | null {
  if (record.voidedAt) return null;
  const decision = record.decision as unknown as { voidedAt?: Date | null } | null;
  if (!decision) return null;
  if (decision.voidedAt) return null;
  return decision as T['decision'];
}

/** 数量口径：全部来自有效业务记录求和，不依赖可被前端改写的汇总字段。 */
export interface FlowQuantities {
  orderQty: number;
  purchaseQty: number;
  arrivedQty: number;
  platingRequiredQty: number;
  platingSentQty: number;
  platingReceivedQty: number;
  platingOutstandingQty: number;
  producedQty: number;
  inspectedQty: number;
  qualifiedQty: number;
  releasedQty: number;
  scrappedQty: number;
  /** R09F：已判返工、尚未复检的数量。 */
  reworkPendingQty: number;
  /** 已录入但管理员尚未决策的检验量；此时不能再录入新一轮。 */
  undecidedQty: number;
  packedQty: number;
  shippedQty: number;
  dueRemaining: number;
  packableRemaining: number;
  shippableRemaining: number;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

export function computeQuantities(order: QuantitySource): FlowQuantities {
  const orderQty = sum(order.items.map((item) => item.quantity));
  const purchaseQty = sum(
    order.purchaseOrders.flatMap((po) => po.items.map((item) => item.quantity)),
  );
  const arrivedQty = sum(
    order.purchaseOrders.flatMap((po) =>
      po.items.flatMap((item) =>
        item.arrivals.filter(isActive).map((arrival) => arrival.quantity),
      ),
    ),
  );
  const production = order.productions.at(-1);
  // R12F：作废的反馈不算「已生产」，撤销反馈后必须回到可重新反馈的状态。
  const producedQty = sumActive(production?.feedbacks ?? []);

  const qcRecords = order.productions.flatMap((p) => p.qcRecords);
  const activeQcRecords = qcRecords.filter(isActive);
  // R09F：首检可能分多批；复检记录单独成轮，不影响首检累计。
  const inspectedQty = sum(
    activeQcRecords.filter((record) => record.round === 1).map((record) => record.inspectedQty),
  );
  const qualifiedQty = sum(activeQcRecords.map((record) => record.qualifiedQty));
  // R12F：作废决策不释放、不报废、不算已决策。
  // 保留 `?? 0`：部分 select 不带 scrapQty（历史数据与测试夹具），缺字段应算 0 而不是 NaN。
  const releasedQty = sum(
    activeQcRecords.flatMap((record) => {
      const decision = activeDecision(record);
      return decision ? [decision.releasedQty] : [];
    }),
  );
  const scrappedQty = sum(
    activeQcRecords.flatMap((record) => {
      const decision = activeDecision(record);
      return decision ? [decision.scrapQty ?? 0] : [];
    }),
  );
  const undecidedQty = sum(
    activeQcRecords.filter((record) => !activeDecision(record)).map((record) => record.inspectedQty),
  );
  // 每张返工决策的可复检量 = 不合格量 − 已复检量；累计到仍未复检的返工量。
  const reworkPendingQty = sum(
    activeQcRecords.flatMap((record) => {
      const decision = activeDecision(record);
      if (decision?.decision !== 'REWORK') return [0];
      const reinspected = sum(
        activeQcRecords
          .filter((child) => child.parentQcRecordId === record.id)
          .map((child) => child.inspectedQty),
      );
      return [Math.max(0, record.unqualifiedQty - reinspected)];
    }),
  );
  const packedQty = sumActive(order.packingRecords);
  const shippedQty = sumActive(order.shipments);

  const purchaseItems = order.purchaseOrders.flatMap((po) => po.items);
  const platingRequiredQty = sum(
    purchaseItems.filter((item) => item.platingRequired === true).map((item) => item.quantity),
  );
  const platingSentQty = sum(
    purchaseItems.flatMap((item) =>
      (item.platingOrders ?? [])
        .filter((plating) => plating.status === 'SENT' || plating.status === 'RECEIVED')
        .map((plating) => plating.quantity),
    ),
  );
  const platingReceivedQty = sum(
    purchaseItems.flatMap((item) =>
      (item.platingOrders ?? [])
        .filter((plating) => plating.status === 'RECEIVED')
        .map((plating) => plating.quantity),
    ),
  );

  return {
    orderQty,
    purchaseQty,
    arrivedQty,
    platingRequiredQty,
    platingSentQty,
    platingReceivedQty,
    platingOutstandingQty: Math.max(0, platingRequiredQty - platingReceivedQty),
    producedQty,
    inspectedQty,
    qualifiedQty,
    releasedQty,
    scrappedQty,
    reworkPendingQty,
    undecidedQty,
    packedQty,
    shippedQty,
    dueRemaining: Math.max(0, orderQty - shippedQty),
    packableRemaining: Math.max(0, releasedQty - packedQty),
    shippableRemaining: Math.max(0, packedQty - shippedQty),
  };
}

export interface ProfitSummary {
  sales: string;
  purchaseCost: string;
  productionCost: string;
  platingCost: string;
  profit: string;
  marginPercent: string;
  /** R15F：利润计算口径版本与最新快照版本标识。 */
  formulaVersion: string;
  snapshotVersion: number | null;
  snapshotAt: string | null;
}

/** 预计利润：订单快照口径，不代表收款或付款。 */
export function computeProfit(order: OrderFlowRow): ProfitSummary {
  const sales = order.items.reduce(
    (total, item) => total.plus(item.unitPrice.times(item.quantity)),
    new Prisma.Decimal(0),
  );
  const purchaseCost = order.purchaseOrders
    .flatMap((po) => po.items)
    .reduce(
      (total, item) => total.plus(item.unitPrice.times(item.quantity)),
      new Prisma.Decimal(0),
    );
  const productionCost = order.productions.reduce((total, production) => {
    // R12F：作废的反馈不计入生产成本。
    const completed = sumActive(production.feedbacks);
    return total.plus(production.unitPrice.times(completed));
  }, new Prisma.Decimal(0));

  // R06F：只统计已收货的电镀单；已发送未收回不计入。
  const platingCost = (order.platingOrders ?? [])
    .filter((plating) => plating.status === 'RECEIVED')
    .reduce(
      (total, plating) => total.plus(plating.unitPrice.times(plating.quantity)),
      new Prisma.Decimal(0),
    );

  const profit = sales.minus(purchaseCost).minus(productionCost).minus(platingCost);
  const margin = sales.isZero() ? new Prisma.Decimal(0) : profit.div(sales).times(100);
  const latestSnapshot = order.profitSnapshots?.[0] ?? null;

  return {
    sales: sales.toFixed(2),
    purchaseCost: purchaseCost.toFixed(2),
    productionCost: productionCost.toFixed(2),
    platingCost: platingCost.toFixed(2),
    profit: profit.toFixed(2),
    marginPercent: margin.toDecimalPlaces(2).toFixed(2),
    formulaVersion: latestSnapshot?.formulaVersion ?? PROFIT_FORMULA_VERSION,
    snapshotVersion: latestSnapshot?.version ?? null,
    snapshotAt: latestSnapshot?.createdAt.toISOString() ?? null,
  };
}

export type OrderAction =
  | 'create-purchase'
  | 'record-arrival'
  | 'create-plating'
  | 'send-plating'
  | 'receive-plating'
  | 'dispatch-production'
  | 'production-feedback'
  | 'dispatch-qc'
  | 'qc-entry'
  | 'qc-decision'
  | 'dispatch-packing'
  | 'record-packing'
  | 'trigger-shipping'
  | 'record-shipment';

/**
 * 动作守卫只需要「状态 + 采购单 + 生产任务（含部门）+ 数量」。
 * 列表行、详情行都满足，待办队列因此不必拉完整聚合。
 */
export type ActionSource = Omit<QuantitySource, 'productions'> & {
  status: OrderStatus;
  productions: ReadonlyArray<
    QuantitySource['productions'][number] & { departmentId: string }
  >;
};

/**
 * 允许动作由后端按「角色 + 状态 + 已发生记录 + 数量闸门」计算。
 * 前端只负责渲染，任何动作提交时都会再次校验。
 */
export function computeAllowedActions(
  order: ActionSource,
  quantities: FlowQuantities,
  role: Role,
  userId: string,
  departmentId: string | null,
): OrderAction[] {
  const actions: OrderAction[] = [];
  const purchase = order.purchaseOrders[0] ?? null;
  const production = order.productions.at(-1) ?? null;
  // R12F：作废行仍在集合里，但不能再被当成「已反馈」「已首检」。
  const activeFeedbacks = (production?.feedbacks ?? []).filter(isActive);
  const feedback = activeFeedbacks.at(-1) ?? null;
  const activeQcRecords = (production?.qcRecords ?? []).filter(isActive);
  const hasInitialQc = activeQcRecords.some((record) => record.round === 1);

  if (role === 'ADMIN') {
    if (order.status === 'PENDING_PURCHASE' && !purchase) actions.push('create-purchase');
    if (
      order.status === 'PURCHASING' &&
      purchase &&
      quantities.purchaseQty > 0 &&
      quantities.arrivedQty >= quantities.purchaseQty &&
      (quantities.platingRequiredQty === 0 || quantities.platingReceivedQty > 0) &&
      !production
    ) {
      actions.push('dispatch-production');
    }
    if (order.status === 'PURCHASING' && purchase && quantities.platingRequiredQty > 0 && !production) {
      const platingAllocatableQty = purchase.items
        .filter((item) => item.platingRequired === true)
        .reduce((acc, item) => {
          const arrived = sum(item.arrivals.filter(isActive).map((a) => a.quantity));
          const allocated = sum((item.platingOrders ?? []).map((p) => p.quantity));
          return acc + Math.max(0, arrived - allocated);
        }, 0);
      if (platingAllocatableQty > 0) {
        actions.push('create-plating');
      }
    }
    if (order.status === 'IN_PRODUCTION' && feedback && feedback.quantity > 0 && !hasInitialQc) {
      actions.push('dispatch-qc');
    }
    if (order.status === 'PENDING_QC' && quantities.undecidedQty > 0) actions.push('qc-decision');
    if (order.status === 'QC_DONE' && quantities.packableRemaining > 0) actions.push('dispatch-packing');
    if (order.status === 'PACKING' && quantities.packedQty > 0) actions.push('trigger-shipping');
  }

  if (role === 'LOGISTICS') {
    if (
      purchase &&
      order.status === 'PURCHASING' &&
      quantities.arrivedQty < quantities.purchaseQty
    ) {
      actions.push('record-arrival');
    }
    // R06F：物流在采购阶段负责电镀外协的发送与收回。
    const platingOrders = order.purchaseOrders.flatMap((po) =>
      po.items.flatMap((item) => item.platingOrders ?? []),
    );
    if (order.status === 'PURCHASING') {
      if (platingOrders.some((plating) => plating.status === 'PENDING')) {
        actions.push('send-plating');
      } else if (platingOrders.some((plating) => plating.status === 'SENT')) {
        actions.push('receive-plating');
      }
    }
    if (order.status === 'SHIPPING' && quantities.shippableRemaining > 0) {
      actions.push('record-shipment');
    }
  }

  if (role === 'PRODUCTION') {
    if (
      order.status === 'IN_PRODUCTION' &&
      production &&
      !feedback &&
      departmentId !== null &&
      production.departmentId === departmentId
    ) {
      actions.push('production-feedback');
    }
  }

  // R09F：首检可分多批（检验完剩余产量），返工量也可继续复检；
  // 但只要上一轮结果还没被管理员决策，就不能再录新一轮。
  if (
    role === 'QC' &&
    order.status === 'PENDING_QC' &&
    production &&
    quantities.undecidedQty === 0 &&
    (quantities.inspectedQty < quantities.producedQty || quantities.reworkPendingQty > 0)
  ) {
    actions.push('qc-entry');
  }

  if (role === 'PACKING' && order.status === 'PACKING' && quantities.packableRemaining > 0) {
    actions.push('record-packing');
  }

  // 未使用的入参保持签名稳定，便于后续按个人分配细化
  void userId;

  return actions;
}