import { computeProfit, flowInclude, PROFIT_FORMULA_VERSION } from '../domain/flow.ts';
import type { Prisma } from '../generated/prisma/client.ts';

type Tx = Prisma.TransactionClient;

/**
 * R15F：在同一业务写事务内留存一条订单利润快照，版本号在订单内单调递增。
 * 调用前应已持有该订单行锁（lockOrder）或处于新建订单事务内。
 */
export async function captureProfitSnapshot(
  tx: Tx,
  orderId: string,
  triggerEvent: string,
  actorId: string,
) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: flowInclude,
  });

  const summary = computeProfit(order);
  const latest = await tx.orderProfitSnapshot.aggregate({
    where: { orderId },
    _max: { version: true },
  });
  const nextVersion = (latest._max.version ?? 0) + 1;

  return tx.orderProfitSnapshot.create({
    data: {
      orderId,
      version: nextVersion,
      formulaVersion: PROFIT_FORMULA_VERSION,
      triggerEvent,
      sales: summary.sales,
      purchaseCost: summary.purchaseCost,
      productionCost: summary.productionCost,
      platingCost: summary.platingCost,
      profit: summary.profit,
      marginPercent: summary.marginPercent,
      actorId,
    },
  });
}
