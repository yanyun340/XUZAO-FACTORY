# API 契约

版本：0.4.0｜Base URL：`/api/v1`
更新时间：2026-11-30
实现：`backend/src/routes/*.ts`；前端封装：`frontend/src/api/client.ts`

## 1. 通用规则

### 1.1 响应信封

成功：

```json
{
  "data": {},
  "meta": { "requestId": "uuid", "page": 1, "pageSize": 20, "total": 42, "totalPages": 3 }
}
```

失败：

```json
{
  "error": { "code": "ORDER_STATUS_CONFLICT", "message": "订单当前状态为 …", "details": { "current": "PENDING_PURCHASE", "expected": "PURCHASING" } },
  "meta": { "requestId": "uuid" }
}
```

`requestId` 同时写入审计，可与 5xx 日志核对。前端只根据 `error.code` 分支，不解析中文文案。

### 1.2 认证与写保护

- 认证：`Cookie: xuzao_session=<token>`，`HttpOnly`、`SameSite=Lax`、默认 168 小时。
- 未登录：401 `NOT_LOGGED_IN`；会话过期/被撤销：401 `SESSION_EXPIRED`。
- 角色不符：403 `FORBIDDEN`。
- 受控设备（R01F）：登录请求可带 `X-Device-Id`（16–128 位 `[A-Za-z0-9_-]`）。账号开启受控设备后，只有已批准设备能登录；未登记设备返回 403 `DEVICE_NOT_ALLOWED`，`details` 含 `deviceCode`、`deviceLabel`。格式非法返回 400 `DEVICE_KEY_INVALID`。
- 写请求（POST/PUT/PATCH/DELETE）必须是 `application/json`；附件上传用 `multipart/form-data` 且 `Origin` 必须等于 `APP_ORIGIN`。
- 未匹配路由：404 `ROUTE_NOT_FOUND`。

### 1.3 幂等

- 需要幂等的写接口必须带 `Idempotency-Key`（8–128 位字母、数字或 `. _ : -`），否则 400 `VALIDATION_ERROR`。
- 作用域：`(actorId, operation, key)`，有效期 24 小时；过期键不再重放并由后台清理任务周期性清除。
- 同键不同请求体：409 `IDEMPOTENCY_KEY_REUSED`；首次仍在处理：409 `REQUEST_IN_PROGRESS`。
- 已完成的请求重放：返回首次响应，HTTP 200，并带 `Idempotent-Replayed: true`。
- 适用接口：`POST /orders`、全部订单流转接口、五类记录的撤销/修正接口（`POST /arrivals|feedbacks|qc-records|packing-records|shipment-records/:id/undo|correct`）、全部库存写接口（配件调整、成品建档、成品调整）、`POST /imports/:entity/commit` 以及生产单价开关。
- 订单流转、撤销/修正、导入提交与库存写接口的请求哈希均包含路径资源 ID：同一个键打到另一个订单/记录/批次会被判为“同键异体”并返回 409。

### 1.4 分页与时间

- 分页参数：`page` 从 1 开始，`pageSize` 最大 100（基础数据最大 200）。
- 列表默认按 `createdAt desc, id desc` 稳定排序，避免同秒记录翻页重复。
- 时间戳为 ISO 8601 UTC；`dueDate` 为 `YYYY-MM-DD`；业务日按 `Asia/Shanghai`。

### 1.5 错误码目录

| HTTP | code | 场景 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Zod 校验失败，`details` 为 `{path,message}[]` |
| 400 | `CANNOT_DISABLE_SELF` / `CANNOT_CHANGE_OWN_ROLE` | 管理员对自己做危险操作 |
| 400 | `ATTACHMENT_REQUIRED` / `ATTACHMENT_TYPE_NOT_ALLOWED` / `ATTACHMENT_TYPE_MISMATCH` / `ATTACHMENT_EMPTY` | 上传校验 / 内容魔数不匹配 |
| 413 | `PAYLOAD_TOO_LARGE` | 超过 1MB（JSON）或 5MB / 2MB（附件 / 导入文件）限制 |
| 401 | `AUTH_INVALID_CREDENTIALS` | 用户名/密码错误或账号停用（统一文案） |
| 401 | `NOT_LOGGED_IN` / `SESSION_EXPIRED` | 未登录 / 会话失效 |
| 403 | `FORBIDDEN` | 角色或部门不匹配 |
| 403 | `DEVICE_NOT_ALLOWED` | 受控设备账号从未授权设备登录；`details` 含设备短码 |
| 400 | `DEVICE_KEY_INVALID` / `CANNOT_ENFORCE_SELF` | 设备标识格式非法 / 管理员对自己开启受控设备 |
| 404 | 资源码，如 `ORDER_NOT_FOUND`、`USER_NOT_FOUND` | 资源不存在 |
| 409 | `DUPLICATE_VALUE` | 唯一键冲突（编码、用户名等） |
| 409 | `ORDER_STATUS_CONFLICT` | 当前状态不允许该动作 |
| 409 | `PURCHASE_ALREADY_EXISTS` / `PRODUCTION_ALREADY_DISPATCHED` / `FEEDBACK_ALREADY_RECORDED` / `QC_ALREADY_DISPATCHED` / `QC_ALREADY_RECORDED` / `QC_ALREADY_DECIDED` | 重复动作 |
| 409 | `INSUFFICIENT_STOCK` | 库存扣减会变负 |
| 409 | `IDEMPOTENCY_KEY_REUSED` / `REQUEST_IN_PROGRESS` | 同键异体 / 同键处理中 |
| 409 | `EXCEPTION_STATUS_CONFLICT` / `IMPORT_ALREADY_COMMITTED` | 非法状态迁移 / 重复导入 |
| 409 | `QC_DECISION_PENDING` / `QC_ALL_INSPECTED` / `QC_PARENT_NOT_REWORK` / `QC_REWORK_COMPLETE` | 上一轮未决策 / 首检已满 / 父记录非返工 / 返工已复检完 |
| 409 | `EXCEPTION_REVIEW_REQUIRED` / `EXCEPTION_REVIEW_IN_PROGRESS` / `EXCEPTION_QC_PENDING_DECISION` | 手填 `WAITING_QC` / 同任务已有复核 / 质检未决策 |
| 409 | `EXCEPTION_QC_REQUIRED` / `EXCEPTION_QC_NOT_PASSED` | 质量异常无凭证 / 关联质检未 PASS |
| 409 | `RECORD_ALREADY_VOIDED` / `UNDO_WINDOW_EXPIRED` / `QC_RECORD_VOIDED` | 记录已作废 / 超过 10 分钟撤销窗口 / 已作废质检不能决策 |
| 409 | `UNDO_HAS_PRODUCTION` / `UNDO_HAS_PLATING` / `UNDO_HAS_QC` / `UNDO_HAS_CHILD_QC` / `UNDO_HAS_PACKING` / `UNDO_HAS_SHIPMENT` | R12F 下游依赖未解除，必须按依赖逆序撤销 |
| 409 | `UNDO_EXCEPTION_REVIEWING` / `UNDO_EXCEPTION_REFERENCED` | 被待复核异常引用 / 是已解决异常的凭证 |
| 422 | `QC_PASS_WITH_UNQUALIFIED` / `QC_NO_UNQUALIFIED` / `QC_EXCEEDS_REWORK` / `QC_DEFECT_REASON_REQUIRED` / `QC_SCRAP_REASON_REQUIRED` | PASS 带不合格 / 无不合格却返工报废 / 复检超返工量 / 有不合格量未选原因码 / 报废决策未填原因 |
| 422 | `EXCEPTION_NO_PRODUCTION` / `EXCEPTION_NO_PRODUCED_QTY` / `EXCEPTION_NO_QC_BASIS` / `EXCEPTION_QC_NOT_AVAILABLE` / `ORDER_PRODUCTION_MISMATCH` | 复核前置条件不满足 / 订单与生产任务不匹配 |
| 422 | 业务码，如 `ARRIVAL_EXCEEDS_REMAINING`、`QC_QTY_MISMATCH`、`PACKING_EXCEEDS_REMAINING`、`SHIPMENT_EXCEEDS_LIMIT` | 业务规则拒绝 |
| 422 | `IMPORT_HAS_ERRORS` / `IMPORT_DEPARTMENT_INVALID` | 预检有错误行 / 部门无效 |
| 422 | `SUPPLIER_NOT_IN_PART_SET` | 配件配置了供应商集合，但采购选了集合外供应商 |
| 422 | `PLATING_NOT_REQUIRED` / `PLATING_SUPPLIER_REQUIRED` / `PLATING_EXCEEDS_REMAINING` | 采购项不需电镀 / 厂商类型不对 / 超过已到货余量 |
| 422 | `PLATING_NOT_RECEIVED` / `PLATING_QTY_INSUFFICIENT` | 未电镀收货 / 生产数量超过已收数量 |
| 422 | `SUPPLIER_NOT_FOUND` / `PART_NOT_FOUND` / `CUSTOMER_NOT_FOUND` / `DEPARTMENT_NOT_FOUND` / `EMPLOYEE_NOT_FOUND` / `OWNER_INVALID` | 引用了不存在、已停用或角色不合法的主数据/负责人 |
| 404 | `OWNER_NOT_FOUND` / `IMPORT_BATCH_NOT_FOUND` / `EXCEPTION_NOT_FOUND` | 附件层级、导入批次、异常记录不存在 |
| 503 | `DATABASE_UNAVAILABLE` / `NOT_READY` | 数据库不可用 / 就绪检查未通过 |

## 2. 认证与账号

| 方法/路径 | 角色 | 请求 | 成功 | 主要错误 |
| --- | --- | --- | --- | --- |
| `POST /auth/login` | 公开 | `{username, password}` + 可选 `X-Device-Id` | 200 `{user, expiresAt}` + Set-Cookie | 401 `AUTH_INVALID_CREDENTIALS`；403 `DEVICE_NOT_ALLOWED` |
| `GET /auth/me` | 登录 | — | 200 `{user, expiresAt}` | 401 |
| `GET /auth/devices` | 登录 | — | 200 自己的设备列表（短码/状态/最近登录） | 401 |
| `POST /auth/logout` | 公开/登录 | — | 200 `{loggedOut:true}`，清 Cookie | — |
| `GET /users` | ADMIN | `page,pageSize,keyword,role,active` | 200 分页用户（含 `activeSessions`） | 403 |
| `POST /users` | ADMIN | `{username,password,displayName,role,departmentId?}` | 201 用户 | 409 `DUPLICATE_VALUE`、404 `DEPARTMENT_NOT_FOUND` |
| `PATCH /users/:id` | ADMIN | `{displayName?,role?,departmentId?,active?,deviceBindingMode?}` 至少一项 | 200 用户 + `sessionsRevoked`；开启受控设备会撤销旧会话 | 400 自停用/自改角色/对自己开启受控、404 |
| `GET /users/:id/devices` | ADMIN | — | 200 设备列表（`deviceCode/label/status/lastSeenAt`） | 404 |
| `PATCH /users/:id/devices/:deviceId` | ADMIN | `{status?: ACTIVE\|REVOKED, label?}` 至少一项 | 200 设备；吊销会撤销该设备会话 | 404 `DEVICE_NOT_FOUND` |
| `DELETE /users/:id/devices/:deviceId` | ADMIN | — | 200 `{removed,remaining,bindingDisabled}`；删最后 ACTIVE 设备自动关闭受控 | 404 |
| `POST /users/:id/password` | ADMIN | `{password}` ≥8 位 | 200 `{reset:true,sessionsRevoked:true}` | 404 |
| `POST /users/:id/revoke-sessions` | ADMIN | — | 200 `{revoked: count}` | 404 |

用户 DTO：`{id, username, displayName, role, active, department: {id, code, name, category} | null}`；列表额外含 `activeSessions`、`createdAt`。

## 3. 基础数据

所有列表：登录即可读；`keyword` 模糊匹配名称/编码；`active=true|false` 过滤；`page,pageSize`。所有新增/修改：仅 ADMIN。

| 方法/路径 | 请求体 | 成功 | 说明 |
| --- | --- | --- | --- |
| `GET /customers`、`GET /suppliers` | — | 200 分页 | 含 `active`、`createdAt`；非 ADMIN/LOGISTICS 的 `contact`/`phone` 返回 `null` |
| `POST /customers`、`POST /suppliers` | `{code?, name, contact?, phone?, type?}`；`type ∈ NORMAL/ELECTROPLATING`，默认 NORMAL | 201 | 编码留空自动生成 `CUS-xxxx`/`SUP-xxxx` |
| `PATCH /customers/:id`、`PATCH /suppliers/:id` | 至少一个：`{code?,name,contact?,phone?,type?,active?}`（名字/编码规则同上） | 200 | 只改主数据；订单/采购快照不变 |
| `GET /parts` | — | 200 分页 | |
| `POST /parts` | `{code?, name, spec}` | 201 | 同时创建库存台账（数量 0） |
| `PATCH /parts/:id` | `{code?,name,spec?,active?}` | 200 | 规格、名称可改；历史采购快照不变 |
| `GET /parts/:id/suppliers` | — | 200 供应商集合（含 `isDefault/supplierType`） | 404 `PART_NOT_FOUND` |
| `POST /parts/:id/suppliers` | `{supplierId, isDefault?}` | 201 关联；设置默认会清掉同配件其他默认 | 422 `SUPPLIER_NOT_FOUND`；409 `PART_SUPPLIER_EXISTS` / `DEFAULT_SUPPLIER_CONFLICT` |
| `PATCH /parts/:id/suppliers/:supplierId` | `{isDefault}` | 200 关联 | 404 `PART_SUPPLIER_NOT_FOUND`；409 并发默认冲突 |
| `DELETE /parts/:id/suppliers/:supplierId` | — | 200 `{removed:true}`；写审计 | 404 `PART_SUPPLIER_NOT_FOUND` |
| `GET /departments` | — | 200 全量（不分页） | 含 `active` |
| `POST /departments` | `{code?, name, category}` | 201 | category ∈ PRODUCTION/LOGISTICS/QC/PACKING |
| `PATCH /departments/:id` | `{code?,name?,category?,active?,unitPriceVisible?}` | 200 | 已有生产任务时改类别/停用 → 409 `DEPARTMENT_IN_USE`；`unitPriceVisible` 为部门级工艺价开关 |
| `GET /employees` | `keyword, departmentId?, active?, page,pageSize` | 200 分页 | |
| `POST /employees` | `{code?, name, departmentId}` | 201 | 部门必须存在 |
| `PATCH /employees/:id` | `{code?,name?,departmentId?,active?}` | 200 | 已有生产任务时改部门/停用 → 409 `EMPLOYEE_IN_USE` |

## 4. 订单与流转

### 4.1 订单

| 方法/路径 | 角色 | 请求 | 成功 | 拒绝 |
| --- | --- | --- | --- | --- |
| `GET /orders` | 登录 | `status,keyword,customerId,ownerId,page,pageSize` | 200 分页订单摘要（含 `ownerId/ownerName`） | 400 参数不合法 |
| `GET /orders/owners` | 登录 | — | 200 可选订单负责人列表（`id/displayName/active`） | 401 |
| `GET /orders/:id` | 登录 | — | 200 订单详情（含 `flow`、`timeline`、`allowedActions`） | 404 `ORDER_NOT_FOUND` |
| `GET /orders/:id/profit-snapshots` | ADMIN | — | 200 订单利润快照版本历史（按 `version desc`） | 403、404 |
| `POST /orders` | ADMIN | `{customerId, customerContact?, externalOrderNo?, dueDate, remark?, ownerId?, items:[{productName,spec,quantity,unitPrice}]}` | 201 订单详情；`ownerId` 缺省为创建人，传入时须为启用中的 `ADMIN` | 422 客户停用 / `OWNER_INVALID`；400 校验 |
| `GET /orders/export.xlsx` | ADMIN | `status,keyword,customerId,ownerId` | 200 xlsx 附件（≤10000 行） | 403 |

订单详情结构：`summary + createdByName + items + flow + timeline`。`flow` 包含 `quantities`、`purchase`、`plating`、`production`、`qc`、`packing`、`shipping`、`profit`（非管理员为 null）。`plating` 含 `required/notApplicable/sentQty/receivedQty/outstandingQty/orders`。`qc` 含最近一轮的 `id/round/parentQcRecordId/decision`，并用 `records` 返回全部轮次（原不合格记录保留），`pendingReinspection` 给出下一轮可复检的父记录与数量。`allowedActions` 由后端按角色/状态/数量计算，前端不得自行推断。

### 4.2 流转动作

| 方法/路径 | 角色 | 请求体 | 前置状态 | 成功变化 | 关键拒绝码 |
| --- | --- | --- | --- | --- | --- |
| `POST /orders/:id/purchase` | ADMIN | `{supplierId, partId, quantity, unitPrice}` | PENDING_PURCHASE 且无采购单 | 建采购单，状态→PURCHASING | `PURCHASE_ALREADY_EXISTS`、`SUPPLIER_NOT_FOUND`、`PART_NOT_FOUND`、`ORDER_STATUS_CONFLICT` |
| `POST /purchases/:id/arrivals` | LOGISTICS | `{quantity}` | 订单 PURCHASING | 写到货，累计 ≤ 采购量 | `ARRIVAL_EXCEEDS_REMAINING`、`PURCHASE_NOT_FOUND` |
| `POST /orders/:id/productions` | ADMIN | `{departmentId, employeeId?, processName, quantity, unitPrice, dueDate?, unitPriceVisible?}` | PURCHASING 且采购全部到货、无生产任务 | 建生产任务，状态→IN_PRODUCTION | `ARRIVAL_INCOMPLETE`、`DEPARTMENT_CATEGORY_MISMATCH`、`EMPLOYEE_DEPARTMENT_MISMATCH`、`PRODUCTION_ALREADY_DISPATCHED` |
| `POST /productions/:id/feedback` | PRODUCTION（同部门） | `{quantity}` | IN_PRODUCTION，未反馈 | 写反馈，数量 ≤ 任务量 | 403 非本部门、`FEEDBACK_EXCEEDS_TASK`、`FEEDBACK_ALREADY_RECORDED` |
| `POST /orders/:id/qc-dispatch` | ADMIN | 空对象 | IN_PRODUCTION 且已有反馈 | 状态→PENDING_QC | `NO_PRODUCED_QTY`、`QC_ALREADY_DISPATCHED` |
| `POST /productions/:id/qc-records` | QC | `{inspectedQty, qualifiedQty, unqualifiedQty, defectReasonCode?, parentQcRecordId?}`；有不合格量时必传原因码，首检不传父记录，复检必传 | PENDING_QC；无未决策记录；首检累计未满或存在待复检返工量 | 写质检记录（`round`、`parentQcRecordId`），并自动关联同生产任务 `WAITING_QC` 异常；超阈值触发预警通知 | `QC_QTY_MISMATCH`、`QC_EXCEEDS_PRODUCED`、`QC_DECISION_PENDING`、`QC_ALL_INSPECTED`、`QC_PARENT_NOT_FOUND`、`QC_PARENT_NOT_REWORK`、`QC_EXCEEDS_REWORK`、`QC_REWORK_COMPLETE`、`QC_DEFECT_REASON_REQUIRED` |
| `POST /qc-records/:id/decision` | ADMIN | `{decision:'PASS'|'REWORK'|'SCRAP', scrapReason?}`；`SCRAP` 必传原因 | PENDING_QC 且该记录未决策 | 写决策（`releasedQty`/`scrapQty`）；已检量全部有归宿时状态→QC_DONE，否则留 PENDING_QC | `QC_ALREADY_DECIDED`、`QC_PASS_WITH_UNQUALIFIED`、`QC_NO_UNQUALIFIED`、`QC_SCRAP_REASON_REQUIRED` |
| `POST /orders/:id/packing-dispatch` | ADMIN | 空对象 | QC_DONE 且放行量 >0 | 状态→PACKING | `NO_RELEASED_QTY` |
| `POST /orders/:id/packing-records` | PACKING | `{quantity}` | PACKING | 写包装记录，累计 ≤ 放行量 | `PACKING_EXCEEDS_REMAINING` |
| `POST /orders/:id/shipping-trigger` | ADMIN | 空对象 | PACKING 且已包装 >0 | 状态→SHIPPING | `NO_PACKED_QTY` |
| `POST /orders/:id/shipment-records` | LOGISTICS | `{quantity}` | SHIPPING | 写发货记录；累计 ≥ 订单量→COMPLETED | `SHIPMENT_EXCEEDS_LIMIT`（上限 `min(可发货剩余, 应交剩余)`） |
| `POST /orders/:id/plating-orders` | ADMIN | `{purchaseItemId, supplierId, quantity, unitPrice}` | PURCHASING，采购项 `platingRequired=true`，厂商 `type=ELECTROPLATING` | 建电镀单，状态 PENDING | `PLATING_NOT_REQUIRED`、`PLATING_SUPPLIER_REQUIRED`、`PLATING_EXCEEDS_REMAINING` |
| `PATCH /plating-orders/:id` | ADMIN | `{quantity?, unitPrice?}` | 订单 PURCHASING 且电镀单 PENDING | 改数量/单价 | 409 `ORDER_STATUS_CONFLICT` / `PLATING_LOCKED` |
| `DELETE /plating-orders/:id` | ADMIN | — | 订单 PURCHASING 且电镀单 PENDING | 删除电镀单 | 409 `ORDER_STATUS_CONFLICT` / `PLATING_LOCKED` |
| `POST /plating-orders/:id/send` | LOGISTICS | — | 订单 PURCHASING 且电镀单 PENDING | PENDING→SENT，写发送人/时间 | 409 `ORDER_STATUS_CONFLICT` / `PLATING_ALREADY_SENT` |
| `POST /plating-orders/:id/receive` | LOGISTICS | — | 订单 PURCHASING 且电镀单 SENT | SENT→RECEIVED，写收货人/时间 | 409 `ORDER_STATUS_CONFLICT` / `PLATING_NOT_SENT` / `PLATING_ALREADY_RECEIVED` |
| `PATCH /productions/:id/price-visibility` | ADMIN | `{visible: boolean}` | 生产任务存在 | 200 `{id,unitPriceVisible}`；写审计 | 404 `PRODUCTION_NOT_FOUND` |
| `GET /productions/:id/price-visibility-history` | ADMIN | — | 200 开关变更历史（来自审计） | 404 |

所有流转接口返回最新订单详情；新建类动作初始返回 201，重放返回 200。

### 4.3 撤销与修正（R12F）

五类录入记录支持在 **10 分钟窗口内撤销**；超时后仅管理员可「留痕修正」（必填原因）。两者都只置作废标记，不删行。

| 方法/路径 | 角色 | 请求体 | 成功 | 关键拒绝码 |
| --- | --- | --- | --- | --- |
| `POST /arrivals/:id/undo` | 原操作者或 ADMIN | 空对象 | 200 最新订单详情 | `UNDO_WINDOW_EXPIRED`、`RECORD_ALREADY_VOIDED`、`UNDO_HAS_PRODUCTION`、`UNDO_HAS_PLATING` |
| `POST /feedbacks/:id/undo` | 原操作者或 ADMIN | 空对象 | 同上 | `UNDO_HAS_QC`、`UNDO_EXCEPTION_REVIEWING` |
| `POST /qc-records/:id/undo` | 原操作者或 ADMIN | 空对象 | 同上；决策同事务作废 | `UNDO_HAS_CHILD_QC`、`UNDO_HAS_PACKING`、`UNDO_EXCEPTION_REFERENCED` |
| `POST /packing-records/:id/undo` | 原操作者或 ADMIN | 空对象 | 同上 | `UNDO_HAS_SHIPMENT` |
| `POST /shipment-records/:id/undo` | 原操作者或 ADMIN | 空对象 | 同上；`COMPLETED` 退回 `SHIPPING` | — |
| `POST /arrivals|feedbacks|qc-records|packing-records|shipment-records/:id/correct` | ADMIN | `{reason}` 2–200 字 | 200 最新订单详情 | 400 `VALIDATION_ERROR` |

口径：

- 必须带 `Idempotency-Key`；重放返回首次响应，HTTP 200，带 `Idempotent-Replayed: true`。
- 「原操作者」按记录的 `operatorId` 判定；其他人 403 `FORBIDDEN`。管理员不受操作者限制，但 `/undo` 仍受 10 分钟窗口限制，超时须走 `/correct` 并填写原因。
- 作废行仍在订单详情的 `arrivals` / `qc.records` / `packing.records` / `shipping.records` 里返回，但**不参与任何数量计算**。
- 订单状态只允许三条反向边：`COMPLETED→SHIPPING`（清 `completedAt`）、`QC_DONE→PENDING_QC`、`PENDING_QC→IN_PRODUCTION`；`PACKING`/`SHIPPING` 不因数量归零而回退。
- 每条记录附带 `voidedAt/voidReason/voidedByName` 与 `undo{canUndo,canCorrect,undoableUntil,remainingMs}`。`canUndo` 只表达「身份 + 窗口」资格，**不代表下游依赖一定通过**；最终以服务端守卫为准，前端按返回的错误码提示。
- 事件类型：`ARRIVAL_UNDONE`/`CORRECTED`、`PRODUCTION_FEEDBACK_UNDONE`/`CORRECTED`、`QC_RECORD_UNDONE`/`CORRECTED`、`PACKING_UNDONE`/`CORRECTED`、`SHIPMENT_UNDONE`/`CORRECTED`。

## 5. 库存

| 方法/路径 | 角色 | 请求 | 成功 | 说明 |
| --- | --- | --- | --- | --- |
| `GET /inventory/parts` | 登录 | `keyword,page,pageSize` | 200 分页 | 含 `quantity`、`version`、`updatedAt` |
| `GET /inventory/products` | 登录 | 同上 | 200 分页 | 同名同规格唯一 |
| `POST /inventory/parts/:id/adjust` | ADMIN | `{delta, reason}`，delta 非 0、|delta|≤100 万、reason 2–200 字 | 200 `{before,after,version}` | 扣成负数 → 409 `INSUFFICIENT_STOCK` |
| `POST /inventory/products/:id/adjust` | ADMIN | 同上 | 同上 | 同上 |
| `POST /inventory/products` | ADMIN | `{productName,spec,quantity?≥0,reason?}` | 201 台账 | 重复身份 → 409 `PRODUCT_ALREADY_EXISTS` |
| `GET /inventory/logs` | 登录 | `kind=PART|PRODUCT,page,pageSize` | 200 分页流水 | 含调整前后值、原因、操作者 |

库存调整与成品建档均强制携带 `Idempotency-Key` 并走同事务幂等保护，重放不会重复增减库存或重复建档。

## 6. 通知、看板、异常

| 方法/路径 | 角色 | 请求 | 成功 |
| --- | --- | --- | --- |
| `GET /notifications` | 登录 | `unread=true|false,category=ORDER|PRODUCTION|QC|PACKING|SHIPPING|INVENTORY|EXCEPTION|DUE_DATE|SYSTEM,page,pageSize` | 200 分页；含 `category`；`meta.unread` 为当前筛选未读数 |
| `GET /notifications/summary` | 登录 | — | 200 `{unread,total,byCategory}` |
| `POST /notifications/:id/read` | 登录（本人） | — | 200 `{id,readAt}`；重复标记幂等 |
| `POST /notifications/read-all` | 登录 | — | 200 `{updated}` |
| `GET /dashboard` | 登录 | `from=YYYY-MM-DD,to=YYYY-MM-DD,ownerId` | 200 `{filters,owners,statusCounts,totalOrders,production,productionBoard,inventory,shipping,profit,recentOrders}`；非管理员 `profit=null` |
| `POST /jobs/due-reminders` | ADMIN | — | 200 `{businessDate,orders,recipients,created}`；同日重复执行为 `created:0` |
| `POST /exceptions` | 登录 | `{orderId?|productionOrderId?, category?, description}`（至少一个关联，4–500 字） | 201 异常；同时通知管理员 |
| `GET /exceptions` | ADMIN | `status,category,handlerId,keyword,page,pageSize` | 200 分页异常 |
| `PATCH /exceptions/:id` | ADMIN | `{status?,handlerId?,expectedAt?,resolution?,waiveQc?}` 至少一项 | 200 更新后的异常；非法状态迁移 409；RESOLVED 缺说明 400；质量异常无 PASS 凭证且未 `waiveQc` → 409 `EXCEPTION_QC_REQUIRED` / `EXCEPTION_QC_NOT_PASSED`；手填 `WAITING_QC` → 409 `EXCEPTION_REVIEW_REQUIRED` |
| `POST /exceptions/:id/review` | ADMIN | `{expectedAt?}`，需幂等键 | 200 异常（状态 `WAITING_QC`）；未关联生产任务 422 `EXCEPTION_NO_PRODUCTION`；同任务已有待复核 409 `EXCEPTION_REVIEW_IN_PROGRESS`；无待复检返工量 422 `EXCEPTION_NO_QC_BASIS` |

## 7. 附件

| 方法/路径 | 角色 | 请求 | 成功 | 拒绝 |
| --- | --- | --- | --- | --- |
| `POST /orders/:id/attachments` | 登录 | multipart，单文件字段 | 201 `{id,ownerType,ownerId,fileName,mimeType,size,createdAt,uploadedById,uploadedByName}` | 400 类型/魔数/空文件、413 >5MB；403 Origin 不符 |
| `GET /orders/:id/attachments` | 登录 | — | 200 附件列表（软删除除外） | 404 订单不存在 |
| `POST /:ownerType/:ownerId/attachments` | 登录 | multipart；`ownerType ∈ order/purchase/production/qc/shipment` | 201 附件（同上） | 404 `OWNER_NOT_FOUND`、400 类型/魔数、413 >5MB |
| `GET /:ownerType/:ownerId/attachments` | 登录 | — | 200 附件列表（软删除除外） | 404 `OWNER_NOT_FOUND` |
| `GET /attachments/:id/download` | 登录 | — | 200 文件流，`Content-Disposition` 保留中文名 | 404 `ATTACHMENT_NOT_FOUND` / `ATTACHMENT_FILE_MISSING` |
| `DELETE /attachments/:id` | 上传者或 ADMIN | — | 200 `{id,deleted:true}`，写 `deletedAt` 与审计 | 403 非上传者且非管理员 |
| `GET /imports/:entity/template.xlsx` | ADMIN | `entity ∈ customer/supplier/part/employee` | 200 xlsx 模板 | 403 |
| `POST /imports/:entity/preflight` | ADMIN | multipart xlsx，≤2MB、≤500 行 | 201 `{batchId,rowCount,errorCount,errors}`；不写业务表 | 400 表头/类型/空文件、413 >2MB |
| `POST /imports/:entity/commit` | ADMIN | `{batchId}` + `Idempotency-Key` | 200 `{batchId,entity,committed}`；单事务整批写入 | 422 `IMPORT_HAS_ERRORS`；409 `IMPORT_ALREADY_COMMITTED` |

允许的 MIME：PDF、PNG、JPEG、WEBP、TXT、CSV、XLSX、DOCX；上限 5MB。

## 8. 审计

| 方法/路径 | 角色 | 请求 | 成功 |
| --- | --- | --- | --- |
| `GET /audit-logs` | ADMIN | `action,resourceType,resourceId,actorId,keyword,from,to,page,pageSize` | 200 分页；含脱敏后的 `before/after`、`changes`，以及反查的 `orderId/orderNo`（无订单上下文为 null） |
| `GET /audit-logs/export.xlsx` | ADMIN | 同列表筛选条件 | 200 xlsx（≤10000 行），含“订单号”列，敏感字段 `***` | 403 |
| `GET /audit-logs/facets` | ADMIN | — | 200 `{actions,resourceTypes,actors}` |

现场角色访问返回 403；审计没有修改/删除接口。

## 9. 健康检查

| 方法/路径 | 认证 | 成功 | 失败 |
| --- | --- | --- | --- |
| `GET /health` | 无 | 200 `{status:'ok',database:'up',time,requestId}` | 503 `DATABASE_UNAVAILABLE` |
| `GET /ready` | 无 | 200 `{status:'ready',checks:[{name,ok,detail?}]}`；检查 database/migrations/uploads（不泄露物理路径或原始异常） | 503 `NOT_READY` |

## 10. 前端调用与测试对应

| 域 | 前端 | 测试 |
| --- | --- | --- |
| 认证/用户 | `LoginPage`、`UsersPage`、`AuthContext` | `backend/tests/auth.test.ts` |
| 订单主链 | `NewOrderPage`、`OrderDetailPage`、`FlowPanel` | `backend/tests/flow.test.ts`、`domain.test.ts` |
| 撤销/修正（R12F） | `OrderDetailPage`、`RecordsPanel` | `backend/tests/undo.test.ts`、`domain.test.ts` |
| 基础数据 | `BaseDataPage` | `backend/tests/basedata.test.ts` |
| 库存 | `InventoryPage` | `backend/tests/inventory.test.ts` |
| 通知/提醒 | `NotificationsPage`、`AppShell` | `backend/tests/jobs.test.ts` |
| 审计 | `AuditLogPage` | 手工冒烟 + `auth/basedata/flow` 中的审计断言 |