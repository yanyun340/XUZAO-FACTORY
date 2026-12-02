# 功能状态表（R01–R27）

版本：0.4.0｜更新：2026-11-30
口径：`M` 为最低实现；`F` 为可选加分项。状态只写**当前代码实际做到的事**，未选做直接写“未选做”，不把 M 降级为加分项。

状态含义：
- **已验收**：代码存在，且当前版本有可复现的执行结果（`tests/`、`tests/reports/`）。
- **已实现**：代码存在，但只有手工冒烟或部分验证。
- **部分**：F 的边界内只完成了一部分，未完成部分明确写出。
- **未选做**：明确不在本次范围。

## 1. M 最低实现

| 需求 | 状态 | 实现位置 | 验收 | 限制 |
| --- | --- | --- | --- | --- |
| R01 身份 | 已验收 | `backend/src/auth/`、`frontend/src/pages/LoginPage.tsx` | A01、A02；`tests/auth.test.ts`、`tests/devices.test.ts` | 五种角色；受控设备为 F 项，见 R01F |
| R02 基础数据 | 已验收 | `backend/src/routes/base-data.ts`、`BaseDataPage.tsx` | A03；`tests/basedata.test.ts` | 修改/停用不破坏历史 |
| R03 业务订单 | 已验收 | `backend/src/routes/orders.ts`、`NewOrderPage.tsx` | A04、A05；`tests/flow.test.ts` | 单产品主链；列表支持状态/关键词/客户/负责人过滤 |
| R04 采购 | 已验收 | `flow.ts` `POST /orders/:id/purchase` | A06；`tests/flow.test.ts` | 一单一采购单、单配件、手选供应商 |
| R05 到货 | 已验收 | `flow.ts` `POST /purchases/:id/arrivals` | A07、A08；`tests/flow.test.ts` | 支持多批次到货；必须到齐才能投产 |
| R06 电镀 | 已验收 | `routes/flow.ts` 电镀单创建/发送/收货；`PlatingPanel.tsx` | A09；`tests/plating.test.ts` | 需电镀物料收货前不能下发生产；不新增订单状态 |
| R07 生产 | 已验收 | `flow.ts` 生产下发/反馈 | A10、A11；`tests/flow.test.ts` | 单任务、一次反馈、数量受限 |
| R08 单价开关 | 已验收 | `production.unitPriceVisible`、`department.unitPriceVisible`；`PATCH /productions/:id/price-visibility` | A02；`tests/permissions.test.ts` | 任务级 + 部门级；历史来自审计 |
| R09 质检 | 已验收（F 增强） | `flow.ts` 质检录入/决策 | A12、A13；`tests/flow.test.ts` | 分批首检、部分合格、返工复检、报废；原记录保留不覆盖 |
| R10 包装 | 已验收 | `flow.ts` 包装下发/登记 | A14；`tests/flow.test.ts` | 不得超过 `packableRemaining`；支持多次登记 |
| R11 发货 | 已验收 | `flow.ts` 发货触发/登记 | A15、A16；`tests/flow.test.ts` | 足量自动完成；上限取两个剩余量的较小值 |
| R12 撤销修正 | 已验收 | `routes/record-undo.ts`、`domain/status.ts`、`lib/clock.ts` | A17；`tests/undo.test.ts`、`tests/domain.test.ts` | 五类记录 10 分钟内撤销 + 超时管理员留痕修正；软作废不删行 |
| R13 配件库存 | 已验收 | `routes/inventory.ts`、`lib/inventory.ts` | A18、A19、A20；`tests/inventory.test.ts` | 手工调整；原子 SQL；非负；流水；幂等 |
| R14 成品库存 | 已验收 | 同上 + `ensureProductInventories` | A18、A19、A20；`tests/inventory.test.ts` | 首次建档并发已测；不做来源余量校验（F） |
| R15 利润 | 已验收 | `domain/flow.ts` `computeProfit` | A22；`tests/domain.test.ts` | Decimal、人民币不含税；预计口径 |
| R16 时间线与状态 | 已验收 | `timeline_events`、`computeAllowedActions` | A23；`tests/domain.test.ts` | 八阶段（电镀不适用）；R12F 撤销事件已入时间线，无异常标记 |
| R17 附件 | 已验收 | `routes/attachments.ts` | A24；`tests/attachments.test.ts` | 五类层级、白名单、5MB、软删除、清理 |
| R18 导入 | 已验收 | `routes/imports.ts`、`ImportDialog.tsx` | A25；`tests/imports.test.ts` | 四类基础数据；预检 + 整批原子 |
| R19 导出 | 已验收 | `routes/export.ts` | A26；`tests/permissions.test.ts` | 订单列表 xlsx，服务端鉴权，≤10000 行 |
| R20 通知提醒 | 已验收 | `routes/collab.ts`、`jobs/due-reminders.ts` | A27；`tests/collab.test.ts`、`tests/jobs.test.ts` | 关键事件通知管理员；分类、已读/未读 |
| R21 看板 | 已验收 | `routes/collab.ts` `GET /dashboard`、`DashboardPage.tsx` | A28；`tests/collab.test.ts` | 负责人/时间筛选、生产/库存/发货指标；非管理员无金额 |
| R22 异常上报 | 已验收 | `routes/collab.ts` 异常接口、`ExceptionsPage.tsx` | A29；`tests/collab.test.ts` | 上报 + 分类 + 处置闭环 |
| R23 审计 | 已验收 | `lib/audit.ts`、`routes/audit.ts` | A30；`tests/audit.test.ts` | 检索、分面、差异、xlsx 导出；无改删接口 |
| R24 重试与弱网 | 已验收 | `apiPost` 幂等键、`NewOrderPage` 草稿、库存幂等键 | A31；`tests/inventory.test.ts` | 本地草稿恢复；幂等重放；无持久待同步队列 |
| R25 可靠性 | 已验收 | 事务、Zod、幂等绑定、库存原子、唯一约束 | A19、A20、A32；`tests/inventory.test.ts` | 失败注入回滚、同键并发、跨资源冲突 |
| R26 环境交付 | 已验收 | `scripts/db.mjs`、迁移、种子、备份/恢复、`/ready`、生产静态托管 | A33、A34；`tests/ops.test.ts`、`tests/reports/2026-11-28-backup-restore.md`、`tests/reports/2026-11-14-deploy-rollback.md` | 库 + 附件恢复到新隔离环境；应用回退演练完成 |
| R27 AI 与文档 | 已验收 | `docs/`、根 README、PRD、AGENTS、CONSTRAINTS、`docs/ai-collaboration.md` | A35 | 文档与本轮执行结果同步；未完成项如实标注 |

## 2. F 选做项

只列实际选做或明确评估过的能力；未列出的 F 一律视为未选做。

| 需求 | 状态 | 已实现的部分 | 未实现/边界 |
| --- | --- | --- | --- |
| R01F | 已验收 | 停用账号、改角色、重置密码、撤销全部会话；`sessionVersion` 立即失效；受控设备：按账号开启、未登记设备待批准、批准/吊销/删除、解绑即踢下线、审计 | 弱绑定：设备 ID 存在 localStorage，清浏览器数据或被手工复制可绕过；不宣称硬件级防伪造 |
| R02F | 已验收 | 配件多供应商集合、默认供应商（每配件至多一个）、供应商类型（普通/电镀）、采购只能从集合选、移除/停用边界、审计 | 未做多供应商报价与自动分单 |
| R03F | 部分 | 多明细建单、金额汇总、外部单号（建单/展示/检索/导出）、负责人字段与列表筛选 UI | 下游按产品明细流转未做；**不宣称完整** |
| R04F | 未选做 | 单采购单 | 多采购单、多配件、报价关联、镀层标记未做 |
| R05F | 部分（超出 M） | 多批次到货 | 部分到货投产、超量原因确认未做 |
| R06F | 已验收 | 电镀厂商、关联采购项、整件计价、发送/收货状态、发送前可改删、生产闸门、通知与审计 | 不新增九阶段投影；部分电镀受 M 单生产任务限制 |
| R07F | 未选做 | 单任务、一次反馈 | 多任务、分批反馈、回流、超量授权未做 |
| R08F | 已验收 | 任务级 + 部门级工艺价开关；同部门边界；变更历史（审计）；导出/附件权限断言 | 仅覆盖生产计件单价，不含其他成本科目 |
| R09F | 已验收（单产品口径） | 分批首检、部分合格、PASS/REWORK/SCRAP 三态决策、返工复检、报废计数；不合格率计算与可配置阈值（默认 20%，严格大于判定）、超阈预警通知、不合格原因码（6 类枚举必填）与报废决策必填原因 | 不做多产品混合批次；一次生产任务下复检轮次不限但每轮须先决策 |
| R10F | 部分 | 多次包装登记、剩余量闸门 | 按产品拆分、今日/累计视图未做 |
| R11F | 部分 | 多次发货、足量完成 | 多产品“全部足量”判定未做（单产品口径） |
| R12F | 已验收 | 五类录入记录（到货/生产反馈/质检/包装/发货）10 分钟内撤销（原操作者或管理员）、超时管理员留痕修正（必填 2–200 字原因）、质检记录连决策一并作废、状态按三条反向边修复、下游依赖守卫、幂等重放、时间线与审计留痕 | 不支持订单级取消；不支持多产品并行撤销；`/undo` 10 分钟窗口对管理员同样生效；`canUndo` 只表达身份+窗口资格，下游依赖仍以服务端守卫为准 |
| R13F | 部分 | 非负、原因、流水、并发安全、幂等 | 来源关联、采购辅助搜索、多采购剩余入库未做 |
| R14F | 未选做 | 手工建档/调整 | 超产转库、来源余量、重试不重复转入未做 |
| R15F | 已验收 | 电镀成本计入利润、全明细聚合与变动重算；`order_profit_snapshots` 利润快照表、单订单递增版本号、`formulaVersion` 口径版本标识、管理员快照历史查询接口与前端展示 | 仅按订单快照预计口径，不含实际收付款或财务结算 |
| R16F | 部分 | 八阶段投影、操作者、时间；R12F 撤销事件已进时间线 | 电镀阶段不适用；异常标记未做 |
| R17F | 已验收 | 五类 ownerType（order/purchase/production/qc/shipment）、类型白名单、5MB、软删除、7 天清理任务、审计 | 电镀不是独立实体；清理会删除元数据行，审计保留 |
| R18F | 已验收 | 客户/供应商/配件/员工模板、预检、行级错误、重复编码策略、整批原子提交、重复提交 409 | 不导入旧库存；单次 ≤500 行 / 2MB |
| R19F | 部分 | 订单列表 xlsx，支持筛选与鉴权 | 其他业务导出、docx/pdf、所选行导出未做 |
| R20F | 已验收 | 业务分类、全部已读、未读筛选、到期前 7 天每日提醒、同日补执行去重 | 没有站外渠道与用户级偏好 |
| R21F | 已验收 | 负责人/时间筛选、生产看板、库存数量、发货完成率、成本/利润指标、状态下钻 | 无工时效率、无多工厂/多仓维度 |
| R22F | 已验收 | 分类、状态迁移（含 `WAITING_QC`）、处理人、预计时间、处理说明、上报人/处理人通知、审计；**下发品控复核**：异常单引用质检记录，`RESOLVED` 前必须有 PASS 凭证或显式留痕豁免 | 无附件关联、无升级/超时自动提醒 |
| R23F | 已验收 | 管理员检索、分面、`before/after` 脱敏、字段级差异、xlsx 导出、订单号反查与跳转 | 无跨记录历史版本链对比 |
| R24F | 部分 | 草稿恢复、幂等重试、库存幂等 | 持久待同步队列、自动重试、身份过期暂停未做 |
| R25F | 已验收 | 库存幂等、失败注入回滚、同键并发、跨资源冲突、同键异体 409；R12F 撤销/修正也走同事务幂等 | 未做更广的补偿类扩展场景 |
| R26F | 已验收 | `/ready` 三项检查、生产静态托管、错误配置失败、应用回退 + schema 兼容演练 | 未做 TLS/反向代理、容器化发布 |
| R27F | 已验收 | PRD、README、AGENTS、CONSTRAINTS、架构/接口/数据/权限/运维、ADR、追溯表、分层测试、执行报告 | 无 |

## 3. 已知缺口与风险

| 项 | 影响 | 处理 |
| --- | --- | --- |
| 多产品下游未打通 | R03F/R10F/R11F 只能标“部分” | 状态表已写明；不在本轮宣称完整 |
| 电镀阶段未进九阶段投影 | R16F 仍为部分 | 订单详情用独立电镀卡片与台账提示，不改阶段条 |
| 通知无站外渠道 | R20F 只在系统内提醒 | 状态表已写明边界 |
| 异常无附件/超时升级 | R22F 只到处置闭环 | 不宣称更多 |
| 复核与质检共用同一生产任务 | 一个生产任务同一时刻只能有一张 `WAITING_QC` 异常，第二张需等前一张解决 | 接口返回 `EXCEPTION_REVIEW_IN_PROGRESS`，异常列表可见该状态 |
| 报废后订单量不足 | 单产品主链没有补产/补发入口，发货累计达不到订单量就不会 `COMPLETED` | 订单停在 `SHIPPING`，需管理员补产或人工处理；文档标注边界，不宣称自动补齐 |
| 整批报废无下游 | 放行量为 0 时 `QC_DONE` 无法下发包装 | 订单停在 `QC_DONE`，需人工补产或线下处理；系统不提供取消订单，避免破坏审计 |
| 库存来源关联未做 | R13F 只到流水与幂等 | 保持“部分” |
| 回退窗口内旧代码不写 `ownerId` | 负责人筛选漏数 | `docs/operations.md` 给出回填 SQL |
| 审计无跨记录版本链 | R23F 只到单条差异 | 文档标注边界 |

## 4. 证据索引

| 证据 | 位置 |
| --- | --- |
| 后端全量回归（17 文件 / 194 用例，含 `tests/f-enhancements.test.ts`） | `tests/reports/2026-11-30-full-review.md`、`tests/reports/2026-11-28-security-quality-fixes.md`、`backend/tests/f-enhancements.test.ts` |
| 0.4.0 备份恢复演练（33 表 / 2800 行 / 4 附件） | `tests/reports/2026-11-30-full-review.md`、`tests/reports/2026-11-28-backup-restore.md` |
| 撤销/修正专项测试 | `tests/reports/2026-11-26-record-undo.md` |
| 撤销/修正页面截图（记录台账 / 修正弹窗 / 390px） | `.shots/2026-11-26-undo-*.png` |
| 页面截图（异常复核 / 复检 / 决策 / 390px） | `.shots/2026-11-25-qc-*.png` |
| 受控设备边界与端到端截图 | `tests/reports/2026-11-22-devices.md` 第 4、5 节；`.shots/2026-11-22-device-*.png` |
| 部署、就绪与回退演练 | `tests/reports/2026-11-14-deploy-rollback.md` |
| 历史测试（0.1.0） | `tests/reports/2026-11-04-backend-tests.md` |
| 前端类型检查与构建 | `npm run typecheck`、`npm run build`（0.4.0 通过） |
| 截图过程材料 | `.shots/2026-11-14-*.png`（看板、通知、异常、审计、导入、附件、390px 视口；不入交付包） |
| 需求追溯 | `docs/traceability.csv` |