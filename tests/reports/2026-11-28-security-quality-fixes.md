# 安全与代码质量修复回归报告（0.4.0）

- **执行时间**：2026-11-28 22:06（Asia/Shanghai）
- **版本**：0.4.0
- **命令**：
  - `npm run typecheck`
  - `npm run build`
  - `npm test`（`vitest run`，连接隔离测试库 `xuzao_test`）

## 1. 检查结果摘要

| 检查项 | 命令 | 结果 | 详情 |
| --- | --- | --- | --- |
| 全仓类型检查 | `npm run typecheck` | 通过（0 错误） | `backend`（含 `scripts/**/*.ts`）与 `frontend` 全部通过 |
| 生产构建 | `npm run build` | 通过（0 错误、0 CSS 警告） | `vite build` 91 模块，产物 `dist/assets/index-DZO0bRaO.js`（457.30 kB） |
| 后端全量测试 | `npm test` | **16 文件 / 178 用例全部通过** | 总耗时 43.63s，12 个迁移已应用 |

## 2. 本轮新增/强化的测试覆盖（+12 条，166 → 178）

| 测试文件 | 用例数 | 本轮新增覆盖 |
| --- | --- | --- |
| `tests/permissions.test.ts` | 4 | 任务级 `unitPriceVisible` 不向跨部门生产与非生产角色泄露；`/customers`、`/suppliers` 对非 `ADMIN`/`LOGISTICS` 脱敏 `contact`/`phone`；R19 订单 `export.xlsx` 真实内容、筛选与空集导出 |
| `tests/collab.test.ts` | 16 | A29 生产角色跨部门上报异常 403、订单与任务不匹配 422；作废反馈不计入异常复核产量；看板 `from` 无效日期 400 与 `Decimal` 精度校验 |
| `tests/ops.test.ts` | 3 | `/api/v1/ready` 不暴露服务器物理绝对路径 |
| `tests/auth.test.ts` | 14 | `adminUser.sessionVersion` 递增后旧会话立即失效（`401 SESSION_EXPIRED`） |
| `tests/attachments.test.ts` | 6 | 伪装 PNG/PDF 魔数拦截（`400 ATTACHMENT_TYPE_MISMATCH`）；超 5MB 返回 413 且不误报 1MB；上传返回 `uploadedById`/`uploadedByName`；物理文件缺失下载返回 404 |
| `tests/imports.test.ts` | 6 | `commit` 同键重放不重复写入；并发不同键提交仅一次 200、一次 409 |
| `tests/flow.test.ts` | 12 | 跨资源复用同一 `Idempotency-Key` 返回 `409 IDEMPOTENCY_KEY_REUSED`；并发到货受订单行锁保护不超量 |
| `tests/undo.test.ts` | 20 | 已作废质检记录拒绝再决策（`409 QC_RECORD_VOIDED`） |
| 其余 8 个测试文件 | 97 | `domain`(42)、`inventory`(13)、`devices`(11)、`plating`(9)、`basedata`(7)、`audit`(6)、`part-suppliers`(6)、`jobs`(3) 全部回归通过 |
