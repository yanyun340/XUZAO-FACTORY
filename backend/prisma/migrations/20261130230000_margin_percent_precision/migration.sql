-- R15F：放宽订单利润快照毛利率精度，避免小额高成本订单触发 numeric(7,2) 溢出
ALTER TABLE "order_profit_snapshots" ALTER COLUMN "marginPercent" TYPE DECIMAL(18,2);
