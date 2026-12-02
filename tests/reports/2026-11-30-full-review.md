# 序造工厂协同管理系统（xuzao-factory）全量审查报告

- **审查对象**：`xuzao-factory` v0.4.0（基于提交 `a3bfd70` + 工作区未提交的 R03F / R09F / R15F 改动及迁移 `20261130120000_r03f_r09f_r15f`）
- **审查日期**：2026-11-30（Asia/Shanghai）
- **审查性质**：只读全量审查（不修改任何业务源码、测试、脚本或既有文档）
- **对照基准**：
  - `01_考核任务包_v1.2/02_最低实现与完整实现范围矩阵.md`
  - `01_考核任务包_v1.2/03_架构数据接口与安全规范.md`
  - `01_考核任务包_v1.2/04_测试验收与交付规范.md`
  - `01_考核任务包_v1.2/05_验收场景清单.md`
  - `xuzao-factory/docs/feature-status.md`、`xuzao-factory/CONSTRAINTS.md`

---

## 1. 审查结论总览

本轮审查共发现 **20 项问题**：**1 个 P0（安全阻断）**、**8 个 P1（功能/状态机/并发/Hooks/布局缺陷）**、**11 个 P2（体验/边界/文档同步/工程债务）**。

- **自动化基线**：`typecheck`、`build`、后端 17 个测试文件 / 186 个用例全部通过（Exit 0）。
- **隔离备份恢复演练**：33 张表（含新增 `order_profit_snapshots`）/ 2582 行 + 3 个附件在隔离库 `xuzao_restore_verify_20261130` 完整恢复且校验一致。
- **前端真实渲染与多视口视觉审计**：覆盖 10 个核心页面/弹窗与 3 个视口（1440×900、1024×768、390×844），控制台错误数为 0；发现订单总览筛选栏在 1024px/390px 横向溢出与折行崩坏、订单详情附件切换条在 1024px 溢出、台账 R09F 长文案在三视口被截断、库存页 390px 关键列被推到视口外。

---

## 2. 阶段 1：自动化基线体检结果（已实测通过）

| 检查项 | 命令 | 结果 | 关键输出 |
| --- | --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过（Exit 0） | `backend`（`tsc --noEmit`）与 `frontend`（`tsc --noEmit`）均无错误 |
| 生产构建 | `npm run build` | 通过（Exit 0） | Vite v6.4.5 构建 90 modules 耗时 2.48s；产物 `index.js` 473.18 kB（gzip 141.68 kB）、`index.css` 103.01 kB（gzip 19.97 kB） |
| 后端测试 | `npm run test` | 通过（Exit 0） | Vitest v3.2.7（`xuzao_test` 应用 13 条迁移）：**17/17 测试文件、186/186 用例全部通过**，耗时 73.76s |

> **注**：运行期观测到 Fastify `FSTDEP023`（`disableRequestLogging`）、Node `DEP0190`（`shell: true`）及 `pg` 并发 `client.query()` 弃用告警，已统一记入 `P2-10`。

---

## 3. 隔离环境 33 表备份与恢复演练记录（已实测通过）

- **备份源库**：`xuzao_dev`（已应用含 `20261130120000_r03f_r09f_r15f` 在内的全部 13 条迁移）。
- **备份执行**：`npm run backup`（`BACKUP_EXIT=0`）
  - 导出 **33 张表 / 2582 行**（含新增 `order_profit_snapshots: 5` 行）及 **3 个附件文件**。
  - 备份校验和（SHA-256）：`d54afe6846f4c4d34ee059255d49edeaf7d0b795908a26fa1740ec8066a8d017`。
- **恢复目标**：隔离库 `xuzao_restore_verify_20261130` + 临时隔离附件目录（`--force`）。
- **恢复与独立核对**：`npm run restore`（`RESTORE_EXIT=0`）
  - 13 条迁移全部按序成功应用。
  - 独立逐表核对：`devTableCount=33`、`restoredTableCount=33`、`totalRestoredRows=2582`、`mismatches=[]`。
  - 新增表核对：`orderProfitSnapshotsCount=5`、`orderProfitSnapshotsExactMatch=true`。
  - 附件核对：3 个附件（`51826a79-7bf1-47b2-8510-60a063d819fb.pdf`、`764cba5c-2429-497b-b637-171e5e8210e9.pdf`、`135b4f67-ca48-47ac-b281-1c48fba590dd.png`）字节数与 SHA-256 全部一致。
- **清理状态**：演练结束后已删除隔离库 `xuzao_restore_verify_20261130` 与临时目录，`xuzao_dev` 未受任何影响。

---

## 4. 阶段 3：前端真实渲染与多视口视觉审计结果

使用 `ego-browser` 在 **1440×900**、**1024×768**、**390×844** 三个视口实测登录页、工厂看板、订单总览、新建订单、订单详情（含流转/录入台账/利润快照/附件）、异常列表、库存页（含调整弹窗）、基础数据、账号与受控设备弹窗、审计日志，控制台错误数均为 **0**。

- **表现良好页面**：登录页、工厂看板（3 视口 `overflowX=false`，金额无截断）、新建订单、异常列表、基础数据、账号与设备弹窗、审计日志整体布局均衡、无横向溢出。
- **实测发现的渲染缺陷**：
  1. **订单总览 1024×768**：`scrollWidth=1248 > 1024`，`.filter-bar__right` 右侧溢出，且「客户」「负责人」「状态」标签被压缩折成竖排单字（见 `P1-7`）。
  2. **订单总览 390×844**：筛选栏未换行导致整页撑宽至 `767px`，右侧出现大面积留白（见 `P1-7`）。
  3. **订单详情 1024×768**：附件 `.segmented` 切换条冲出右侧卡片边界（`scrollWidth=1084`），质检决策区「确认放行」按钮文字折成两行（见 `P1-7`）。
  4. **订单详情 1440 / 1024 / 390 三视口**：录入记录台账 `.record-item__qty` 强制单行省略，把 R09F 质检不合格率、超阈预警和原因码截断为 `检验 100 · 合格 …`（`sw=461`，`cw=300/120/219`）（见 `P2-2`）。
  5. **库存页 390×844**：表格仅见「配件」「规格」，「库存数量」与「调整」列被推到视口外且缺少横向滚动提示（见 `P2-3`）。

---

## 5. 分级问题清单

### P0（阻塞 / 必改）

#### P0-1｜Multipart 上传/导入的 CSRF `Origin` 校验为死代码，跨站请求可直接绕过
- **位置**：`backend/src/app.ts:77-94`
- **现象与触发条件**：`preValidation` 钩子第 79 行先执行 `if (request.body === undefined) return;`。由于 `@fastify/multipart` 在流式解析模式下不会在 `preValidation` 阶段填充 `request.body`，该判断直接提前返回，导致第 83–89 行的 `multipart/form-data` `isAllowedOrigin(origin)` 校验永远不会执行。
- **实际影响**：任意恶意跨站页面携带伪造或非白名单 `Origin` 仍可向 `/attachments` 与 `/imports/*` 发起表单上传/导入请求，CSRF Origin 防线失效。
- **最小修复建议**：在 `preValidation` 中先读取 `contentType`，优先处理 `contentType.includes('multipart/form-data')` 并强制执行 `isAllowedOrigin(origin)` 校验；再对非 multipart 写请求处理无 body 场景（或统一校验 `Origin` / `Content-Type`），并补充跨站 `Origin` 拒绝集成测试。

---

### P1（重要缺陷）

#### P1-1｜利润快照 `marginPercent` 精度仅 `Decimal(7, 2)`，极端负毛利直接溢出导致核心写事务 500 回滚
- **位置**：`backend/prisma/schema.prisma:760`、`backend/src/lib/profit-snapshot.ts:39`
- **现象与触发条件**：`order_profit_snapshots.marginPercent` 定义为 `Decimal(7, 2)`，最大绝对值为 `99999.99`。当小额订单（如销售 10 元）产生较高采购/电镀/生产成本（如 20,000 元，毛利率 `-199900.00%`）时，写入快照触发 PostgreSQL `22003 numeric field overflow`。
- **实际影响**：`captureProfitSnapshot` 与主业务写操作在同一事务内，溢出将直接导致采购、生产反馈、电镀收货、撤销等核心写接口 500 崩溃并回滚。
- **最小修复建议**：新增迁移放宽 `marginPercent` 字段精度（如 `Decimal(12, 2)` 或更宽），或在 `computeProfit` 中定义明确的封顶/null 口径并在文档说明，同时补充极端负毛利单测与集成测试。

#### P1-2｜创建订单未校验 `ownerId` 的存在性、启用状态与管理员角色
- **位置**：`backend/src/routes/orders.ts:231`
- **现象与触发条件**：建单接口直接将 `body.ownerId ?? auth.user.id` 写入 `orders.ownerId`，未查库校验目标用户。
- **实际影响**：可将已停用账号或非 `ADMIN` 现场角色设为订单负责人；传入不存在的 UUID 时会直接透出底层 Prisma `P2003`（`REFERENCE_NOT_FOUND`）而非业务错误码。
- **最小修复建议**：当显式传入 `body.ownerId` 时，在事务内查询 `adminUser` 并校验 `owner && owner.active && owner.role === 'ADMIN'`，不满足时抛出明确的业务错误码（如 `OWNER_NOT_FOUND` / `OWNER_INVALID`）。

#### P1-3｜管理员调用 `/undo` 绕过 10 分钟窗口限制，可免填修正原因
- **位置**：`backend/src/routes/record-undo.ts:429-441`（对比 `docs/permissions.md:74`、`docs/api-contract.md:174`）
- **现象与触发条件**：第 434 行条件为 `if (!isAdmin && !isWithinUndoWindow(record.createdAt))`。当记录已超过 10 分钟窗口时，管理员直接调用 `/undo` 仍可成功作废记录，无需走 `/correct` 并填写 2–200 字留痕原因。
- **实际影响**：与权限与接口文档「超时后仅管理员可留痕修正（必填原因）」口径冲突，削弱超时修改的审计可追溯性。
- **最小修复建议**：对 `/undo` 统一强制校验 `isWithinUndoWindow(record.createdAt)`（超时一律要求调用 `/correct` 并必填原因），或明确同步修改权限文档与前端交互口径。

#### P1-4｜电镀单修改/删除/发送/收货未校验订单处于 `PURCHASING` 状态
- **位置**：`backend/src/routes/flow.ts:440-630`
- **现象与触发条件**：仅 `POST /orders/:id/plating-orders` 校验 `order.status !== 'PURCHASING'`；`PATCH /plating-orders/:id`、`DELETE /plating-orders/:id`、`POST /plating-orders/:id/send`、`POST /plating-orders/:id/receive` 均未检查订单状态。
- **实际影响**：在部分电镀收货后即可下发生产的场景下，订单进入 `IN_PRODUCTION` 乃至 `COMPLETED` 后仍可修改、删除、发送或收货电镀单，导致已流转/已完成订单的历史成本被倒改并追加利润快照。
- **最小修复建议**：上述四个接口在 `lockOrder` 后加载订单并校验 `order.status === 'PURCHASING'`（若有意支持生产并行收尾电镀，须在状态机与利润冻结规则中明确界定并补齐测试）。

#### P1-5｜待办队列 `taskQuantity` 在返工复检与待决策场景算错数量
- **位置**：`backend/src/domain/orders.ts:235-238`
- **现象与触发条件**：`qc-entry` 分支计算为 `producedQty - inspectedQty`，在首检已覆盖全部产量、当前处于返工复检阶段时结果为 `0` 而非待复检返工量；`qc-decision` 分支返回累计 `inspectedQty` 而非当前待决策那条质检记录的 `inspectedQty`。
- **实际影响**：品控与管理员在 `/tasks` 待办队列看到的「本次可处理量」失真（复检显示 0 件、分批决策显示累计总数）。
- **最小修复建议**：`qc-entry` 存在待复检量时返回 `reworkPendingQty`（否则 `producedQty - inspectedQty`）；`qc-decision` 读取当前有效且未决策质检记录的 `inspectedQty`。

#### P1-6｜`NewOrderPage` 在条件 `return` 之后调用 `useState`，违反 React Hooks 规则
- **位置**：`frontend/src/pages/NewOrderPage.tsx:164-195`
- **现象与触发条件**：第 164 行 `if (user && user.role !== 'ADMIN') return (...)` 之后，第 195 行才调用 `useState<string | null>(null)`（`removingKey`）。
- **实际影响**：会话初始化异步切换或同页角色变化触发重渲染时，将直接违反 React Hooks 调用顺序一致性并导致运行时崩溃。
- **最小修复建议**：将 `removingKey` 的 `useState` 声明上移至第 164 行条件返回之前。

#### P1-7｜订单总览与订单详情在 1024×768 / 390×844 出现横向溢出与控件换行崩坏（截图实测）
- **位置**：`frontend/src/styles/layout.css:1276-1335`、`frontend/src/styles/components.css:276-285`、`frontend/src/styles/responsive.css:326-338`、`frontend/src/components/AttachmentPanel.tsx`、`frontend/src/components/FlowPanel.tsx`
- **现象与触发条件**：订单总览新增「负责人」筛选器后，`.filter-bar__right` 缺少 `flex-wrap: wrap` 且 `.select-wrap__label` 缺少 `white-space: nowrap; flex-shrink: 0;`，导致 1024px 横屏溢出至 `1248px`、390px 窄屏撑宽至 `767px` 且筛选标签折成竖排单字；订单详情 1024px 下附件 `.segmented` 切换条冲出右侧栏（`1084px`），「确认放行」按钮折成两行。
- **实际影响**：平板横屏与移动端页面出现明显横向滚动条、留白错位与按钮排版变形。
- **最小修复建议**：为 `.filter-bar` / `.filter-bar__right` 启用 `flex-wrap: wrap`，为 `.select-wrap__label` 增加 `white-space: nowrap; flex-shrink: 0;`；附件 `.segmented` 在窄容器内允许换行或横向滚动；决策按钮组采用自适应换行布局。

#### P1-8｜异常下发复核接口缺少订单行锁 `lockOrder`，存在状态并发竞态
- **位置**：`backend/src/routes/collab.ts:742-864`
- **现象与触发条件**：`POST /api/v1/exceptions/:id/review` 会校验同任务无其他 `WAITING_QC` 异常，并将订单状态由 `IN_PRODUCTION` 推进至 `PENDING_QC`，但事务内未调用 `lockOrder(tx, order.id)`。
- **实际影响**：与 `flow.ts` 或 `record-undo.ts` 并发执行时存在竞态，可能绕过单任务同时仅允许一张 `WAITING_QC` 异常的约束或与撤销生产反馈发生状态冲突。
- **最小修复建议**：在校验生产任务、异常状态和推进订单状态前先调用 `lockOrder(tx, production.orderId)`。

---

### P2（改进项）

#### P2-1｜利润快照历史展开后不随订单切换或版本递增自动刷新
- **位置**：`frontend/src/components/FlowPanel.tsx:907-965`
- **现象与影响**：`ProfitSnapshotHistory` 仅在点击展开按钮时触发 `load()`；同页执行采购/生产反馈/撤销使 `snapshotVersion` 递增或切换 `orderId` 时，已展开面板仍展示旧数据。
- **建议**：增加依赖 `[open, orderId, snapshotVersion]` 的 `useEffect` 自动同步，并在 `orderId` 变化时重置本地列表。

#### P2-2｜录入记录台账在三视口下均截断 R09F 质检不合格率、超阈告警与原因码
- **位置**：`frontend/src/styles/pages-extra.css:2776-2782`
- **现象与影响**：`.record-item__qty` 强制 `white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`，导致包含不合格率、超阈提示与原因码的质检记录在 1440/1024/390 三视口下全部截断为 `检验 100 · 合格 …`（`sw=461`）。
- **建议**：允许 `.record-item__qty` 折行，或将超阈标签与不合格原因拆至次行展示。

#### P2-3｜库存页 390×844 窄屏隐藏库存数量与调整列且无横向滚动提示
- **位置**：`frontend/src/pages/InventoryPage.tsx`
- **现象与影响**：实测 390px 视口仅可见「配件」「规格」，核心「库存数量」与「调整」列被推到容器右侧外且缺少滚动提示。
- **建议**：窄屏改用卡片式布局，或收缩前两列宽度并为滚动容器增加明显的横向滚动引导提示。

#### P2-4｜未授权设备告警通知去重使用 UTC 日期而非业务日 `Asia/Shanghai`
- **位置**：`backend/src/routes/auth.ts:97`
- **现象与影响**：`new Date().toISOString().slice(0, 10)` 使用 UTC 日期，与 `docs/data-dictionary.md:11` 规定的 `Asia/Shanghai` 业务日口径不一致，北京时间 00:00–08:00 跨日去重键会偏移一天。
- **建议**：替换为项目既有的 `shanghaiDateKey()`。

#### P2-5｜`restore.ts` 未加载 `dotenv/config`，直跑 CLI 时次级防护静默失效
- **位置**：`backend/scripts/restore.ts:12-20, 77-88`
- **现象与影响**：脚本未导入 `dotenv/config`，直接运行 `npm run restore` 时 `process.env.DATABASE_URL` 与 `UPLOAD_DIR` 为空，仅剩库名/目录正则校验兜底，对比源库/源目录的次级防误覆盖守卫未生效。
- **建议**：在文件顶部补充 `import 'dotenv/config';`。

#### P2-6｜幂等表 `expiresAt` 未参与重放判定且无清理任务
- **位置**：`backend/src/lib/idempotency.ts:61, 85-111`、`backend/src/jobs/scheduler.ts`
- **现象与影响**：`expiresAt` 仅写入并建索引，重放查询未校验是否过期，且无定时清理任务，导致表数据无限增长、过期键仍无限重放。
- **建议**：明确过期策略（过期清理或超时拒绝重放）并在 `scheduler.ts` 注册低频清理任务。

#### P2-7｜演示种子订单缺少 `ownerId`、初始时间线与 v1 利润快照
- **位置**：`backend/prisma/seed-demo.ts:130-153`
- **现象与影响**：演示订单 `XZ-20261103-9001` 未写入 `ownerId`、`ORDER_CREATED` 时间线事件与 v1 `OrderProfitSnapshot`，干净环境初始化后按负责人筛选会漏掉该单且详情历程/快照历史为空。
- **建议**：在种子脚本中补齐 `ownerId: admin.id`，并幂等补建初始时间线与 v1 利润快照。

#### P2-8｜文档与追溯表多处未与当前 R03F / R09F / R15F 改动同步
- **位置**：`docs/traceability.csv`、`docs/api-contract.md`、`docs/data-dictionary.md`、`docs/feature-status.md`、`CHANGELOG.md`
- **具体偏差**：
  - `docs/traceability.csv`：`R09F` 仍写「未做不合格率阈值与原因码」；`R15` / `R15F` 仍写「快照/版本未做」；部分用例计数滞后（`basedata` 写 7 实为 8、`attachments` 写 6 实为 7、`imports` 写 6 实为 7）。
  - `docs/api-contract.md`：漏记 `GET /orders/owners`、`GET /orders/:id/profit-snapshots`、`POST /orders` 的 `externalOrderNo`、`GET /orders/export.xlsx` 的 `ownerId` 参数，以及质检 `defectReasonCode` / `scrapReason`。
  - `docs/data-dictionary.md`：漏记 `order_profit_snapshots` 表、`qc_records.defectReasonCode`、`qc_decisions.scrapReason`，且第 90 行仍写「电镀业务链路仍是未选做」。
  - `docs/feature-status.md`：更新时间仍为 `2026-11-28`，备份恢复证据仍写 `32 表 / 2329 行`（当前实际为 `33 表 / 2582 行`）。

#### P2-9｜测试覆盖盲区：缺少真正事务中途失败注入与本次高风险边界用例
- **位置**：`backend/tests/inventory.test.ts`、`backend/tests/f-enhancements.test.ts` 等
- **现象与影响**：`docs/feature-status.md` 对 R25 标注「失败注入回滚」，但现有用例主要测写前参数/库存不足拦截，缺真实写中异常回滚断言；同时缺少 multipart 跨站 `Origin` 拒绝、极端负 `marginPercent`、非法 `ownerId`、生产后改电镀单、管理员超时 `/undo` 测试。
- **建议**：补充上述高风险边界与真实事务中途失败回滚集成测试。

#### P2-10｜运行期依赖弃用警告未清理
- **位置**：`backend/src/app.ts:60`、`backend/scripts/restore.ts`、`backend/tests/global-setup.ts`
- **现象与影响**：测试与运行输出包含 Fastify `FSTDEP023`（`disableRequestLogging`）、Node `DEP0190`（`shell: true` 传参）及 `pg` 并发 `client.query()` 弃用告警。
- **建议**：升级前逐步替换弃用配置与调用方式，减少日志噪音与未来升级风险。

#### P2-11｜交付打包净化提醒
- **位置**：`xuzao-factory/backend/.env`、`xuzao-factory/backend/backups/`
- **确认结果**：`git ls-files backend/.env` 为空（未被 git 追踪，安全）；但本地工作区存在 `backend/.env` 及 `backend/backups/` 中 4 份历史备份 JSON 与附件。
- **建议**：按 `04_测试验收与交付规范.md` §7.1 打包交付物前务必做目录净化，排除 `.env`、运行数据库、本地上传文件与临时备份产物。

---

## 6. R01–R27 范围核对偏差表

- **无偏差确认**：M 最低实现（R01–R27）全部 27 项核心业务闭环均已具备真实后端实现、数据库迁移/约束、前端页面与自动化测试证据。
- **存在偏差 / 滞后的条目**：

| 编号 | 核对发现的偏差或滞后项 | 关联问题 |
| --- | --- | --- |
| R01 / R17 / R18 | Multipart 上传/导入 CSRF `Origin` 校验为死代码 | `P0-1` |
| R03F | `ownerId` 未校验有效管理员；订单总览筛选栏在 1024px/390px 溢屏；种子订单缺 `ownerId` | `P1-2`、`P1-7`、`P2-7` |
| R06F | 非 `PURCHASING` 状态下电镀单修改/删除/发送/收货未加锁拦截；`data-dictionary.md` 仍留过期文案 | `P1-4`、`P2-8` |
| R09F | 待办 `taskQuantity` 在返工复检与待决策场景算错；台账截断不合格率与原因码；`traceability.csv` 未同步 | `P1-5`、`P2-2`、`P2-8` |
| R12F | 管理员超时调用 `/undo` 可绕过原因必填约束 | `P1-3` |
| R15F | `marginPercent` 精度 `Decimal(7,2)` 极端负毛利会溢出；快照历史展开不自动刷新；`traceability.csv` 未同步 | `P1-1`、`P2-1`、`P2-8` |
| R22F | `/exceptions/:id/review` 缺少 `lockOrder` 行锁 | `P1-8` |
| R25 | 失败注入测试仅覆盖写前拦截；幂等表 `expiresAt` 未参与重放判定且无清理任务 | `P2-6`、`P2-9` |
| R26 | `restore.ts` 未加载 `dotenv/config`；文档仍记 `32 表 / 2329 行` | `P2-5`、`P2-8` |
| R27 | `traceability.csv`、`api-contract.md`、`data-dictionary.md`、`feature-status.md` 4 份文档未与未提交代码同步 | `P2-8` |

---

## 7. 建议修复顺序

1. **第一批（合入提交前必改）**：`P0-1` → `P1-1` ~ `P1-8`。
2. **第二批（交付前收口）**：`P2-1` ~ `P2-8`（优先处理 UI 截断/移动端适配与 4 份核心文档对齐）。
3. **第三批（加分打磨与最终封版）**：`P2-9` ~ `P2-11`，全部修复后重跑一次 `npm run typecheck`、`npm run build`、`npm run test` 与多视口截图复测，确认无误后再净化打包。
