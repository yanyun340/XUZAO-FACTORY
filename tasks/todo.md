# 待办清单

更新：2026-11-28｜勾选只代表**已完成并验证**，计划中的项保持未勾选。

## 进行中

- [ ] 干净目录解压后重跑 `npm install` 与启动（当前只在源码目录验证；作为已知风险保留）
- [ ] 0.4.0 交付包打包与包内排除项核对

## 0.4.1 F 项补齐（R03F / R09F / R15F，2026-11-30 已验证）

- [x] R03F 剩余项：外部单号（`orders.externalOrderNo`、建单/检索/列表/详情/xlsx 导出）与负责人筛选 UI（`GET /api/v1/orders/owners`）
- [x] R09F 剩余项：质检不合格率计算与可配置阈值（默认 20%，Decimal 严格大于）、超阈预警通知、不合格原因码（6 类枚举必填）与报废决策必填原因
- [x] R15F 剩余项：`order_profit_snapshots` 利润快照表（同步纳入 `backup-tables.ts`，33 表）、单订单递增版本号与 `formulaVersion` 口径标识、`GET /api/v1/orders/:id/profit-snapshots` 鉴权查询与详情页历史展示
- [x] 新增 `tests/f-enhancements.test.ts`（4 条），全量 17 文件 / 186 用例与 `npm run typecheck`、`npm run build -w frontend` 通过

## 0.4.0 安全与质量加固（2026-11-28 已验证）

- [x] 备份恢复补齐 32 表、`RepeatableRead` 快照与单事务恢复，并完成 0.4.0 隔离库核对（`2026-11-28-backup-restore.md`）
- [x] 权限与防泄密：生产单价同部门前置、客户/供应商联系方式脱敏、A29 跨部门异常拦截、`/ready` 去路径与原始错误、`sessions.sessionVersion` 校验
- [x] 附件魔数校验与 413 修复、导入 `commit` 幂等与原子防并发、流转 `orders` 单点行锁与资源 ID 绑定、`Decimal` 精度与作废质检/反馈守卫
- [x] 运维定时器清理、前端 `generateUuid()` 降级与按用户隔离草稿（A31）、移除根目录模板 `plan.md`；全量 16 文件 / 178 用例通过

## 0.4.0 已完成（R12F 撤销修正，2026-11-26）

- [x] R12F 五类记录撤销/修正：10 分钟窗口、管理员留痕修正、软作废、三条反向边、下游依赖守卫
- [x] 新增 `tests/undo.test.ts`（19 条）与 `domain.test.ts` R12F 组（16 条）；全量 16 文件 / 166 用例通过
- [x] 前端「录入记录」台账、倒计时、修正弹窗、390px 布局；`npm run build -w frontend` 通过
- [x] 文档同步：api-contract、state-and-quantity、data-dictionary、permissions、feature-status、traceability、PRD、ADR-0005、CHANGELOG、tests/README

## 0.3.0～0.3.2 已完成（电镀、审计反查、质检返工与异常复核，2026-11-23～25）

- [x] R06F 电镀外协：建单/改删/发送/收货、生产闸门、电镀成本入利润（`plating.test.ts`）
- [x] R23F 审计订单上下文：列表与 xlsx 导出增加 `orderId`/`orderNo` 反查与跳转（`audit.test.ts`）
- [x] R09F×R22F 质检返工复检与异常下发复核：`PASS`/`REWORK`/`SCRAP` 三态决策、异常凭证校验与留痕豁免（`flow.test.ts`、`collab.test.ts`，15 文件 / 131 用例通过）

## 0.2.0 已完成（有验证，2026-11-14～22）

- [x] R01F 受控设备：按账号开启、待批准/批准/吊销/删除、解绑踢下线（`devices.test.ts`）
- [x] R02F 配件多供应商、默认供应商唯一、供应商类型、采购集合校验（`part-suppliers.test.ts`）
- [x] R08F 工艺价部门/任务开关、变更历史、导出/附件权限断言（`permissions.test.ts`）
- [x] R17F 五类附件层级、软删除、7 天清理任务（`attachments.test.ts`）
- [x] R18F 四类 Excel 导入：模板、预检、错误行、整批原子、重复提交 409（`imports.test.ts`）
- [x] R20F 通知业务分类、分类计数（`collab.test.ts`、`jobs.test.ts`）
- [x] R21F 看板负责人/时间筛选、生产看板、库存/发货指标、状态下钻（`collab.test.ts`）
- [x] R22F 异常分类、状态迁移、处理人、预计时间、通知与审计（`collab.test.ts`）
- [x] R23F 审计字段级差异、脱敏、xlsx 导出（`audit.test.ts`）
- [x] R25F 库存幂等、失败注入回滚、同键并发/跨资源冲突（`inventory.test.ts`）
- [x] R26F `/ready`、生产静态托管、0.1.0→0.2.0 回退演练（`ops.test.ts`、`tests/reports/2026-11-14-deploy-rollback.md`）
- [x] 全量回归：12 个测试文件 / 96 个用例通过；`npm run typecheck`、`npm run build` 通过
- [x] 文档同步：feature-status、traceability、CHANGELOG、demo-script、operations、api-contract、data-dictionary、permissions

## 0.1.0 历史交付与基础清单（2026-11-04）

- [x] 交付包 `xuzao-factory-v0.1.0-20261104.zip`：已排除 `.env`、`node_modules`、`dist/`、`backups/`、`storage/uploads*`、`.shots/`、`.git/`
- [x] 答辩材料 `docs/demo-script.md`：演示顺序、失败场景、常见问答
- [x] 交付前自检：测试 51/51、类型检查与构建通过、恢复报告、包内排除项、文档链接与状态一致性

### 环境与身份

- [x] workspace + 内嵌 PostgreSQL，中文路径可用
- [x] Prisma schema、初始迁移、合成种子
- [x] 登录、登出、会话、`sessionVersion` 撤销
- [x] 五角色守卫；统一信封与错误码
- [x] 测试库隔离（库名含 `test`，global setup 迁移 + 清表）
- [x] 账号管理：创建、改角色、停用、重置密码、撤销会话
- [x] 管理员不能停用/降级自己

### 订单主链

- [x] 订单创建、唯一订单号、列表/详情/检索
- [x] 采购、分批到货、生产下发与反馈、质检录入与决策、包装、发货、完成
- [x] `computeQuantities` / `computeProfit` / `computeAllowedActions`
- [x] 超量/越级/重复动作的稳定拒绝
- [x] 时间线与审计
- [x] 幂等键与事务、重放
- [x] 新建订单本地草稿

### 配套能力

- [x] 客户/供应商/配件/部门/员工维护与停用保护
- [x] 配件/成品库存、流水、原子调整、并发非负
- [x] 成品库存首次建档并发保护（8 并发用例）
- [x] 通知、未读筛选、全部已读、7 天交期提醒与当日去重
- [x] 看板、异常上报、审计检索与分面
- [x] 订单附件上传/下载；订单导出 xlsx
- [x] 健康检查、优雅退出、调度器

### 环境交付

- [x] 逻辑备份 + 附件目录 + SHA-256
- [x] 恢复到新隔离库 + 隔离附件目录，逐表与附件核对
- [x] 恢复护栏：库名/目录/覆盖保护

### 文档

- [x] `docs/README.md`、`architecture.md`、`api-contract.md`、`data-dictionary.md`
- [x] `docs/state-and-quantity.md`、`permissions.md`、`feature-status.md`、`operations.md`
- [x] `docs/traceability.csv`、`docs/decisions/ADR-0001～0003`
- [x] `README.md`、`PRD-xuzao.md`、`AGENTS.md`、`CONSTRAINTS.md`、`CHANGELOG.md`
- [x] `docs/ai-collaboration.md`
- [x] `tasks/plan.md`、`tests/README.md`、`tests/reports/2026-11-04-backend-tests.md`、`tests/reports/2026-11-04-backup-restore.md`

## 已知缺口（不计划在本次补齐）

| 项 | 原因 | 文档位置 |
| --- | --- | --- |
| 多产品并行 | F 未选做 | `docs/feature-status.md` |
| 订单级取消/退回 | 未选做；记录级撤销已在 R12F 完成 | 同上 |
| 超产转库 / 采购来源关联 | R14F 未选做 / R13F 部分 | 同上 |
| 多格式导出（docx/pdf）与所选行导出 | R19F 只做订单 xlsx | 同上 |
| 离线持久队列 | R24F 只做草稿恢复与幂等重试 | 同上 |
| 远程部署/HTTPS | 本期本地受控环境验收 | `README.md` |

## 交付前检查命令

```bash
npm test
npm run typecheck
npm run build -w frontend
cd backend && npm run backup
# 恢复到新的隔离库与隔离附件目录后核对
```

结果写入 `tests/reports/`，未执行或失败如实记录。