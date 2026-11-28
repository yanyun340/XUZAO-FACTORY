# 0.4.0 备份与隔离恢复演练报告

- **执行时间**：2026-11-28 22:07（Asia/Shanghai）
- **版本**：0.4.0（含 `20261128140000_session_version` 迁移，共 12 个迁移）
- **源库**：`xuzao_dev`（`127.0.0.1:55432`）
- **目标隔离库**：`xuzao_restore_verify_20261128`
- **目标隔离附件目录**：`storage/uploads-restore-verify-20261128`

## 1. 执行命令

```bash
cd backend
npm run migrate:deploy
npm run backup
npm run restore -- backups/xuzao-backup-2026-11-28T14-07-13.json \
  --target "postgresql://postgres:postgres@127.0.0.1:55432/xuzao_restore_verify_20261128" \
  --upload-dir "storage/uploads-restore-verify-20261128" \
  --force
```

## 2. 实际结果

- **备份事务**：`RepeatableRead` 一致性快照，导出全部 **32 张表**，总行数 **2329 行**，附件 **3 个**。
- **校验和**：`a09e1406aad48a53c1152c41953db30472eee19c8d146719bb7aa0fc624a02da`（恢复前校验通过）。
- **恢复事务**：单事务内自动创建隔离库、执行 `prisma migrate deploy`（12 个迁移）、写入全部 32 张表并逐表核对行数。
- **关键表核对**：`departments`(4)、`employees`(4)、`admin_users`(9)、`devices`(8)、`sessions`(367)、`customers`(5)、`suppliers`(3)、`parts`(3)、`part_suppliers`(0)、`orders`(27)、`order_items`(27)、`purchase_orders`(26)、`purchase_items`(26)、`arrival_records`(21)、`plating_orders`(5)、`production_orders`(13)、`production_feedbacks`(13)、`qc_records`(16)、`qc_decisions`(15)、`packing_records`(9)、`shipment_records`(9)、`part_inventories`(3)、`product_inventories`(15)、`inventory_logs`(17)、`attachments`(3)、`notifications`(353)、`audit_logs`(907)、`tablet_exceptions`(5)、`import_batches`(1)、`timeline_events`(197)、`idempotency_requests`(208)、`sequence_counters`(10)。
- **最终结论**：`恢复完成：2329 行写入 xuzao_restore_verify_20261128，32 张表行数全部一致；附件 3 个已核对。`（SHA-256 全部匹配）。
