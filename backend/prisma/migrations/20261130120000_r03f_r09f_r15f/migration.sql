-- R03F：订单外部单号
ALTER TABLE "orders" ADD COLUMN "externalOrderNo" TEXT;
CREATE INDEX "orders_externalOrderNo_idx" ON "orders"("externalOrderNo");

-- R09F：质检不合格率、超阈标记、不合格原因码及报废原因
ALTER TABLE "qc_records" ADD COLUMN "defectRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "qc_records" ADD COLUMN "exceedsThreshold" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "qc_records" ADD COLUMN "defectReasonCode" TEXT;
ALTER TABLE "qc_records" ADD COLUMN "defectReasonNote" TEXT;
ALTER TABLE "qc_decisions" ADD COLUMN "reason" TEXT;

-- R15F：订单利润快照与版本标识
CREATE TABLE "order_profit_snapshots" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "formulaVersion" TEXT NOT NULL DEFAULT 'v1.0',
    "triggerEvent" TEXT NOT NULL,
    "sales" DECIMAL(12,2) NOT NULL,
    "purchaseCost" DECIMAL(12,2) NOT NULL,
    "productionCost" DECIMAL(12,2) NOT NULL,
    "platingCost" DECIMAL(12,2) NOT NULL,
    "profit" DECIMAL(12,2) NOT NULL,
    "marginPercent" DECIMAL(7,2) NOT NULL,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_profit_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "order_profit_snapshots_orderId_version_key" ON "order_profit_snapshots"("orderId", "version");
CREATE INDEX "order_profit_snapshots_orderId_createdAt_idx" ON "order_profit_snapshots"("orderId", "createdAt");

ALTER TABLE "order_profit_snapshots" ADD CONSTRAINT "order_profit_snapshots_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_profit_snapshots" ADD CONSTRAINT "order_profit_snapshots_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
