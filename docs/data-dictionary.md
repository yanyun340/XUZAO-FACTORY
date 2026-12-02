# 数据字典与迁移

版本：0.4.0｜对应：`backend/prisma/schema.prisma` 与最新迁移
更新时间：2026-11-30

## 1. 全局约定

| 约定 | 说明 |
| --- | --- |
| 主键 | 全部 `uuid`，`id` 默认 `uuid()` |
| 时间 | `DateTime` 存 UTC；业务日按 `Asia/Shanghai`；交期用 `DATE`，JSON 中为 `YYYY-MM-DD` |
| 金额 | `Decimal(12,2)`，人民币、不含税；计算用 `Prisma.Decimal`，展示两位小数 |
| 数量 | `Int`，业务上必须为正整数（调整量可为负，但结果不能为负） |
| 停用 | 基础数据用 `active` 软停用，不物理删除；历史记录保留快照 |
| 快照 | 订单的客户名称/联系人、采购的供应商名称/配件名称规格在创建时写入，主数据改名不回写 |
| 敏感字段 | `passwordHash`、`tokenHash` 只在服务端使用；金额与客户联系方式按角色脱敏 |

## 2. 身份与组织

### `admin_users` 用户

| 字段 | 类型 / 默认 | 含义 | 约束/索引 |
| --- | --- | --- | --- |
| `id` | uuid | 用户 ID | PK |
| `username` | string | 登录名 | UNIQUE |
| `passwordHash` | string | scrypt 哈希（含 salt 参数） | 敏感，禁止出接口 |
| `displayName` | string | 展示名 | |
| `role` | enum `Role` | ADMIN/LOGISTICS/PRODUCTION/QC/PACKING | |
| `departmentId` | uuid? | 所属部门 | FK `departments` |
| `active` | bool，true | 是否启用 | 停用即拒绝登录 |
| `sessionVersion` | int，0 | 会话版本；改角色/停用/改密/开启受控设备时递增 | |
| `deviceBindingMode` | enum `DeviceBindingMode`，OFF | OFF=任意设备可登录；ENFORCED=只允许已批准设备 | 不能对自己开启 |
| `createdAt` / `updatedAt` | datetime | 创建/更新时间 | |

### `sessions` 会话

| 字段 | 类型 / 默认 | 含义 | 约束/索引 |
| --- | --- | --- | --- |
| `id` | uuid | 会话 ID | PK |
| `tokenHash` | string | 32 字节 token 的 SHA-256 | UNIQUE |
| `userId` | uuid | 所属用户 | FK，索引 |
| `deviceId` | uuid? | 签发时使用的受控设备；历史会话为空 | FK `devices` |
| `sessionVersion` | int，0 | 签发时记录的用户会话版本，请求校验需与 `admin_users.sessionVersion` 一致 | |
| `expiresAt` | datetime | 过期时间（默认 168h） | |
| `revokedAt` | datetime? | 主动撤销时间 | |
| `createdAt` | datetime | 签发时间 | |

### `devices` 受控设备（R01F）

| 字段 | 类型 / 默认 | 含义 | 约束/索引 |
| --- | --- | --- | --- |
| `userId` + `deviceKey` | uuid + string | 账号与浏览器生成的设备标识 | UNIQUE |
| `label` / `userAgent` | string / string? | 可读标签（如 Windows · Chrome）与原始 UA | 仅展示/审计，不作身份依据 |
| `status` | enum `DeviceStatus`，PENDING | PENDING 待批准 / ACTIVE 已授权 / REVOKED 已吊销 | 索引 `(userId, status)` |
| `boundById` | uuid? | 批准它的管理员 | |
| `lastSeenAt` | datetime? | 最近一次成功登录 | |
| `createdAt` | datetime | 首次发现时间 | |

**弱绑定边界**：`deviceKey` 存在浏览器 localStorage，清数据或被手工复制都能绕过；服务端用它做审批与审计，不宣称硬件级防伪造。

### `departments` 部门

| 字段 | 类型 / 默认 | 含义 | 约束 |
| --- | --- | --- | --- |
| `code` | string | 部门编码 | UNIQUE |
| `name` | string | 名称 | |
| `category` | enum `DepartmentCategory` | PRODUCTION/LOGISTICS/QC/PACKING | 生产下发必须为 PRODUCTION |
| `unitPriceVisible` | bool，false | 部门级工艺价可见开关（R08F） | 只对同部门的生产任务生效；任务级开关仍可单独覆盖 |
| `active` | bool，true | 启用状态 | 停用后不能作为新任务目标 |

### `employees` 员工

| 字段 | 类型 / 默认 | 含义 | 约束 |
| --- | --- | --- | --- |
| `code` | string | 工号 | UNIQUE |
| `name` | string | 姓名（合成数据） | |
| `departmentId` | uuid | 所属部门 | FK，索引；生产任务指派时校验一致 |
| `active` | bool，true | 启用状态 | 停用后不能被新指派 |

## 3. 基础数据

### `customers` 客户 / `suppliers` 供应商

| 字段 | 类型 / 默认 | 含义 | 约束 |
| --- | --- | --- | --- |
| `code` | string | 编码 | UNIQUE；留空时系统生成 `CUS-xxxx` / `SUP-xxxx` |
| `name` | string | 名称 | 必填 |
| `contact` | string? | 联系人 | 客户联系人对现场角色隐藏 |
| `phone` | string? | 电话 | |
| `type` | enum `SupplierType`，NORMAL | 普通供应商 / 电镀厂商（R02F） | 用于区分普通采购供应商与电镀外协厂商（R06F） |
| `active` | bool，true | 启用状态 | 停用后不能用于新订单/新采购，历史记录不受影响 |

### `parts` 配件

| 字段 | 类型 / 默认 | 含义 | 约束 |
| --- | --- | --- | --- |
| `code` | string | 编码 | UNIQUE |
| `name` | string | 名称 | |
| `spec` | string | 规格 | |
| `active` | bool，true | 启用状态 | 停用后不能新建采购 |

### `part_suppliers` 配件-供应商（R02F）

| 字段 | 类型 / 默认 | 含义 | 约束 |
| --- | --- | --- | --- |
| `partId` + `supplierId` | uuid | 多对多关联 | UNIQUE |
| `isDefault` | bool，false | 默认供应商 | 每个配件至多一个；由部分唯一索引 `part_suppliers_one_default_per_part` 兜底 |

采购规则：配件一旦配置了供应商集合，采购只能从集合中选；没有配置时保持原有“任意有效供应商”行为。采购单保存 `supplierName` 快照，改默认供应商不影响历史采购。

## 4. 订单主链

### `orders` 订单

| 字段 | 类型 / 默认 | 含义 | 约束/索引 |
| --- | --- | --- | --- |
| `orderNo` | string | 系统号 `XZ-YYYYMMDD-0001` | UNIQUE |
| `externalOrderNo` | string? | 人工外部单号（R03F），仅搜索与展示，不代替内部关联 | 索引 |
| `customerId` | uuid | 客户 | FK |
| `customerName` | string | **创建时快照** | 客户改名不回写 |
| `customerContact` | string? | **创建时快照**（未传则取客户默认联系人） | |
| `dueDate` | date | 交期 | 创建时必须是有效 `YYYY-MM-DD` |
| `remark` | string? | 备注 ≤500 字 | |
| `status` | enum `OrderStatus`，PENDING_PURCHASE | 当前状态 | 索引 `(status, createdAt)` |
| `createdById` | uuid | 创建人 | FK |
| `ownerId` | uuid? | 业务负责人（R21F 筛选维度） | FK；历史订单回填为创建人；索引 `(ownerId, createdAt)` |
| `createdAt` / `updatedAt` | datetime | 时间 | 索引 `(createdAt, id)` |
| `completedAt` | datetime? | 完成时间 | 发货累计足量时写入 |

### `order_items` 订单明细

| 字段 | 类型 | 含义 | 约束 |
| --- | --- | --- | --- |
| `orderId` | uuid | 所属订单 | FK，索引 |
| `productName` / `spec` | string | 产品名称/规格 | 下单时快照 |
| `quantity` | int | 数量 >0 | |
| `unitPrice` | decimal(12,2) | 单价（不含税） | ≥0，最多两位小数 |

M 交付按“单产品”验收，但表结构允许一单多条明细；当前业务动作（采购/生产/包装/发货）取第一条明细执行，多产品并行尚未实现。

### `purchase_orders` / `purchase_items` / `arrival_records`

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `purchase_orders` | `orderId`、`supplierId`、`supplierName`（快照）、`createdById` | M 每单最多一张采购单 |
| `purchase_items` | `purchaseOrderId`、`partId`、`partName`/`partSpec`（快照）、`quantity`、`unitPrice`、`platingRequired`（默认 false） | 每张采购单一条明细；`platingRequired=true` 时必须建电镀单并收货后才能生产 |
| `arrival_records` | `purchaseItemId`、`quantity`、`operatorId`、`createdAt`、`voidedAt`/`voidedById`/`voidReason` | 累计到货不得超过采购数量；支持多次到货直至到齐；R12F 作废行不计入到货量 |

### `plating_orders` 电镀外协（R06F）

| 字段 | 类型 / 默认 | 含义 | 约束/索引 |
| --- | --- | --- | --- |
| `orderId` / `purchaseItemId` | uuid | 所属订单与采购项 | 索引 |
| `supplierId` / `supplierName` | uuid / string | 电镀厂商与名称快照 | 厂商必须 `type=ELECTROPLATING` 且启用 |
| `quantity` / `unitPrice` | int / decimal(12,2) | 整件计价：数量 × 单价 | 数量 ≤ 已到货 − 其他电镀单数量 |
| `status` | enum `PlatingStatus`，PENDING | PENDING 待发送 / SENT 已发送 / RECEIVED 已收货 | 发送后改删拒绝 |
| `sentById` / `sentAt` | uuid? / datetime? | 物流发送人与时间 | |
| `receivedById` / `receivedAt` | uuid? / datetime? | 物流收货人与时间 | |
| `createdById` / `createdAt` / `updatedAt` | uuid / datetime | 建单人与时间 | |

利润只统计 `RECEIVED` 电镀单；`SENT`/`PENDING` 不计入。

### `production_orders` / `production_feedbacks`

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `production_orders` | `orderId`、`orderItemId`、`departmentId`、`employeeId?`、`processName`、`quantity`、`unitPrice`、`dueDate?`、`unitPriceVisible`、`createdById` | 部门必须是 PRODUCTION；员工必须同部门且启用 |
| `production_feedbacks` | `productionOrderId`、`quantity`、`operatorId`、`voidedAt`/`voidedById`/`voidReason` | M 每任务一次有效反馈；数量不得超过任务量；作废后不计入产量与生产成本 |

### `qc_records` / `qc_decisions`

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `qc_records` | `productionOrderId`、`inspectedQty`、`qualifiedQty`、`unqualifiedQty`、`defectReasonCode?`、`round`、`parentQcRecordId`、`operatorId`、`voidedAt`/`voidedById`/`voidReason` | 合格 + 不合格必须等于检验量；有不合格量时必选 6 类原因码；`round=1` 为首检（可分批，累计 ≤ 生产量），`>1` 为返工复检且必须有父记录；原记录不被覆盖；作废记录不计入数量，也不阻塞新一轮录入 |
| `qc_decisions` | `qcRecordId`（UNIQUE）、`decision`、`releasedQty`、`scrapQty`、`scrapReason?`、`decidedById`、`voidedAt`/`voidReason` | `PASS` 要求不合格 = 0；`REWORK`/`SCRAP` 要求不合格 > 0（`SCRAP` 必填报废原因）；三种决策都设 `releasedQty = qualifiedQty`，`scrapQty` 仅 `SCRAP` 非 0；一条记录只有一条决策；R12F 撤销记录时决策同事务作废，作废决策视同未决策 |

### `order_profit_snapshots` 订单利润快照（R15F）

| 字段 | 类型 / 默认 | 含义 | 约束/索引 |
| --- | --- | --- | --- |
| `orderId` | uuid | 所属订单 | FK，UNIQUE `(orderId, version)` |
| `version` | int | 订单内单调递增快照版本号 | |
| `formulaVersion` | string | 口径版本标识（当前 `v1.0`） | |
| `triggerEvent` | string | 触发快照的业务事件 | |
| `sales` / `purchaseCost` / `productionCost` / `platingCost` / `profit` | `Decimal(12,2)` | 销售额、各项成本与预计利润 | |
| `marginPercent` | `Decimal(18,2)` | 毛利率（%）；销售额为 0 时为 0 | 兼容极端负毛利 |
| `actorId` / `createdAt` | uuid / datetime | 触发人 / 创建时间 | 索引 `(orderId, createdAt)` |

### `packing_records` / `shipment_records`

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `packing_records` | `orderId`、`orderItemId`、`quantity`、`operatorId`、`voidedAt`/`voidedById`/`voidReason` | 累计包装不得超过放行量；作废后不计入已包装量 |
| `shipment_records` | `orderId`、`orderItemId`、`quantity`、`operatorId`、`voidedAt`/`voidedById`/`voidReason` | 累计发货不得超过 `min(已包装−已发货, 订单量−已发货)`；作废后订单可能由 `COMPLETED` 退回 `SHIPPING` |

## 5. 库存

### `part_inventories` 配件库存

| 字段 | 类型 / 默认 | 说明 |
| --- | --- | --- |
| `partId` | uuid | UNIQUE，一件配件一条台账 |
| `quantity` | int，0 | 不允许为负（原子 SQL 保证） |
| `version` | int，0 | 每次调整 +1，用于观察并发更新 |
| `updatedAt` | datetime | 原子 SQL 写入 UTC 时间 |

### `product_inventories` 成品库存

| 字段 | 类型 / 默认 | 说明 |
| --- | --- | --- |
| `productKey` | string | UNIQUE，`名称小写|规格小写`，同名不同规格不合并 |
| `productName` / `spec` | string | 产品身份 |
| `quantity` | int，0 | 不允许为负 |
| `version` | int，0 | 每次调整 +1 |

订单创建时按产品 upsert 台账（数量 0），保证库存页可检索；库存数量只由管理员手工调整，不随发货自动扣减。

### `inventory_logs` 库存流水

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `kind` | enum PART/PRODUCT | 流水类型 |
| `partId` / `productInventoryId` | uuid? | 二选一 |
| `before` / `delta` / `after` | int | 调整前、调整量、调整后；`delta ≠ 0` |
| `reason` | string | 至少 2 字，≤200 |
| `operatorId` | uuid | 操作者 |

## 6. 配套能力

### `attachments` 附件

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `ownerType` / `ownerId` | string / uuid | `order`、`purchase`、`production`、`qc`、`shipment`；上传/列表时校验资源存在 |
| `fileName` | string | 展示名，去除控制字符，≤200 |
| `storageKey` | string | UNIQUE，服务端 UUID + 白名单扩展名 |
| `mimeType` / `size` | string / int | 白名单类型；≤5MB |
| `uploadedById` | uuid | 上传人 |
| `deletedAt` | datetime? | 软删除时间；已删除的列表与下载都不可见；超过 7 天由清理任务删除文件与元数据 |

### `notifications` 通知

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `eventType` | string | 业务事件类型，如 `ORDER_CREATED`、`DUE_DATE_REMINDER` |
| `category` | enum `NotificationCategory`，SYSTEM | ORDER/PRODUCTION/QC/PACKING/SHIPPING/INVENTORY/EXCEPTION/DUE_DATE/SYSTEM；写入时确定，查询按此过滤 |
| `title` / `body` | string | 直接展示的中文文案 |
| `recipientId` | uuid | 收件人；业务事件默认发给启用中的管理员 |
| `orderId` | uuid? | 关联订单 |
| `businessDate` | date? | 交期提醒的业务日期 |
| `readAt` | datetime? | 已读时间 |
| `dedupeKey` | string | UNIQUE；交期提醒为 `due:日期:订单:收件人` |

### `audit_logs` 审计

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `requestId` | string | 与响应 `meta.requestId` 对应 |
| `actorId` | uuid? | 登录失败时可能为空 |
| `action` | string | 如 `order.create`、`inventory.part.adjust` |
| `resourceType` / `resourceId` | string / string? | 资源定位 |
| `result` | enum SUCCESS/FAILURE | 结果 |
| `beforeJson` / `afterJson` | json? | 前后变化；不含密码、token |
| `createdAt` | datetime | 索引 |

审计只读：没有修改/删除接口，现场角色访问列表返回 403。

### `tablet_exceptions` 异常

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `orderId` / `productionOrderId` | uuid? | 至少关联一个 |
| `reporterId` | uuid | 上报人（认证身份） |
| `category` | string，OTHER | QUALITY/MATERIAL/EQUIPMENT/SCHEDULE/OTHER |
| `description` | string | 4–500 字 |
| `status` | string，OPEN | OPEN → IN_PROGRESS → WAITING_QC → RESOLVED → CLOSED；允许 OPEN/IN_PROGRESS 直接 CLOSED；`WAITING_QC` 只能由复核接口写入 |
| `handlerId` / `expectedAt` | uuid? / datetime? | 处理人与预计完成时间 |
| `resolvedAt` / `resolution` | datetime? / string? | 标记解决时写入；解决必须有说明 |
| `qcRecordId` | uuid? UNIQUE | 下发复核后由品控录入的质检记录；`RESOLVED` 前该记录必须 PASS |
| `qcWaived` | boolean，false | 质量异常未走质检、管理员显式留痕豁免时置真，同时要求填写处理说明 |
| `updatedAt` | datetime | 每次处置更新时间 |

### `timeline_events` 时间线

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `orderId` | uuid | 所属订单，索引 `(orderId, createdAt)` |
| `type` | string | `ORDER_CREATED`、`PURCHASE_CREATED`、`ARRIVAL_RECORDED`… |
| `actorId` | uuid | 操作者 |
| `payload` | json? | 业务快照字段（数量、单号等） |

### `idempotency_requests` 幂等记录

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `actorId` + `operation` + `key` | uuid/string/string | UNIQUE，作用域为“人 + 操作 + 键” |
| `requestHash` | string | 规范化请求体 SHA-256；同键不同体拒绝 |
| `status` | string | IN_PROGRESS / COMPLETED |
| `responseJson` | json? | 首次成功响应，重放原样返回 |
| `resourceId` | string? | 创建出的资源 ID |
| `expiresAt` | datetime | 24 小时 |

### `import_batches` Excel 导入批次

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `entity` | enum `ImportEntity` | CUSTOMER / SUPPLIER / PART / EMPLOYEE |
| `status` | string，PREFLIGHTED | COMMITTED 后不能再提交；重复提交返回 409 |
| `fileName` / `rowCount` / `errorCount` | string / int / int | 上传文件与预检统计 |
| `errors` / `rows` | json? | 行级错误与规范化后的行；提交成功后清空 `rows` |
| `createdById` / `createdAt` / `committedAt` | uuid / datetime / datetime? | 操作者与时间 |

### `sequence_counters` 编号计数器

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string PK | 如 `order:20261104`、`customer` |
| `value` | int | 当前值；与业务写入同事务递增 |

## 7. 关系与删除行为

- 订单 → 明细/采购/生产/包装/发货/时间线/通知/异常均为一对多；删除订单会因外键失败而拒绝，系统不提供删除接口。
- 基础数据停用不级联；历史订单、采购引用的是快照字段，因此改名或停用不会破坏历史。
- 会话随用户存在；用户停用不删除，只撤销会话。
- 附件删除为软删除：超过 7 天后清理任务删除物理文件与元数据行，审计保留 `attachment.delete` 记录。
- **业务记录不物理删除**：R12F 撤销/修正只置 `voidedAt`/`voidedById`/`voidReason`，行保留，时间线与审计同时留痕；所有数量聚合都过滤作废行。

## 8. 迁移与初始化

| 项 | 说明 |
| --- | --- |
| 迁移文件 | 初始迁移 `20261104112845_init`；增量迁移见 `backend/prisma/migrations/`（共 14 个迁移，最新为 `20261130230000_margin_percent_precision`，紧接 `20261130120000_r03f_r09f_r15f`） |
| 测试库 | `prisma migrate deploy` 由 `backend/tests/global-setup.ts` 自动执行，然后清空业务表 |
| 演示数据 | `backend/prisma/seed-demo.ts`，按唯一业务键 upsert，可重复执行；生产环境直接拒绝 |
| 编号同步 | `syncCodeSequences` 在夹具/种子写入硬编码编码后抬高计数器，避免自动编号撞唯一键 |
| 备份 | 逻辑 JSON + 同名 `.assets` 附件目录；恢复前校验全局 SHA-256 |
| 恢复限制 | 目标库名必须含 restore/verify/test 且不能等于 `DATABASE_URL`；附件目录同理 |

回退风险：迁移只新增、不改写；若 schema 需要回退，应新写一条前向迁移并先用逻辑备份恢复到隔离库演练，不要直接改已应用迁移。