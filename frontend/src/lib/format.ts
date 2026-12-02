import type { OrderAction, OrderStatus, Role, StageKey } from '../api/types';

/**
 * 状态徽章只保留五个语义色：待接手、进行中、待放行、已完成、已逾期。
 * 两个 "waiting" 状态离得很远（采购前 / 质检前），同色不冲突。
 */
export type StatusTone = 'waiting' | 'active' | 'review' | 'done' | 'overdue';

export const STATUS_META: Record<
  OrderStatus,
  { label: string; tone: StatusTone; chart: string; short: string }
> = {
  PENDING_PURCHASE: { label: '待采购', tone: 'waiting', chart: 'amber', short: '待采购' },
  PURCHASING: { label: '采购中', tone: 'active', chart: 'amber', short: '采购中' },
  IN_PRODUCTION: { label: '生产中', tone: 'active', chart: 'blue', short: '生产中' },
  PENDING_QC: { label: '待质检', tone: 'waiting', chart: 'violet', short: '待质检' },
  QC_DONE: { label: '质检完成', tone: 'review', chart: 'teal', short: '质检完成' },
  PACKING: { label: '包装中', tone: 'active', chart: 'cyan', short: '包装中' },
  SHIPPING: { label: '发货中', tone: 'active', chart: 'orange', short: '发货中' },
  COMPLETED: { label: '已完成', tone: 'done', chart: 'green', short: '已完成' },
};

export const STATUS_FLOW: OrderStatus[] = [
  'PENDING_PURCHASE',
  'PURCHASING',
  'IN_PRODUCTION',
  'PENDING_QC',
  'QC_DONE',
  'PACKING',
  'SHIPPING',
  'COMPLETED',
];

export const ROLE_LABEL: Record<Role, string> = {
  ADMIN: '管理员',
  LOGISTICS: '物流',
  PRODUCTION: '生产',
  QC: '品控',
  PACKING: '包装',
};

/** 六段工序的固定顺序，与后端 computeStages 保持一致。 */
export const STAGE_LABELS: Record<StageKey, string> = {
  purchase: '采购',
  arrival: '到货',
  production: '生产',
  qc: '质检',
  packing: '包装',
  shipping: '发货',
};

/** 流转动作的按钮名，订单详情与待办队列共用。 */
export const ACTION_LABEL: Record<OrderAction, string> = {
  'create-purchase': '创建采购单',
  'record-arrival': '登记到货',
  'create-plating': '创建电镀单',
  'send-plating': '发送电镀',
  'receive-plating': '电镀收货',
  'dispatch-production': '下发生产',
  'production-feedback': '反馈完成数量',
  'dispatch-qc': '下发质检',
  'qc-entry': '录入质检结果',
  'qc-decision': '放行决策',
  'dispatch-packing': '下发包装',
  'record-packing': '登记包装',
  'trigger-shipping': '触发发货',
  'record-shipment': '登记发货',
};

/** 待办卡上的一句话说明：告诉现场角色这一步到底要录什么。 */
export const ACTION_HINT: Record<OrderAction, string> = {
  'create-purchase': '选供应商与配件，建立采购单',
  'record-arrival': '按到货批次登记实收数量',
  'create-plating': '为已到货的需电镀配件建外协单',
  'send-plating': '把电镀单发给外协厂商',
  'receive-plating': '登记电镀件收回厂内',
  'dispatch-production': '到货已齐，指派生产部门',
  'production-feedback': '报工本工序完成数量',
  'dispatch-qc': '完工批次送品控检验',
  'qc-entry': '录入检验数量与合格数',
  'qc-decision': '确定放行、返工或报废',
  'dispatch-packing': '放行批次交给包装',
  'record-packing': '按可包装剩余登记数量',
  'trigger-shipping': '包装完成，触发发货',
  'record-shipment': '登记本次发出的数量',
};

/** 时间线事件的中文名，订单详情与通知中心共用。 */
export const EVENT_LABEL: Record<string, string> = {
  ORDER_CREATED: '订单创建',
  PURCHASE_CREATED: '创建采购单',
  ARRIVAL_RECORDED: '登记到货',
  PRODUCTION_DISPATCHED: '下发生产',
  PRODUCTION_FEEDBACK: '生产反馈',
  PLATING_CREATED: '创建电镀单',
  PLATING_SENT: '电镀发出',
  PLATING_RECEIVED: '电镀收货',
  QC_DISPATCHED: '下发质检',
  QC_RECORDED: '质检录入',
  QC_PASSED: '质检放行',
  QC_REWORKED: '质检返工',
  QC_SCRAPPED: '质检报废',
  PACKING_DISPATCHED: '下发包装',
  PACKING_RECORDED: '包装登记',
  SHIPPING_TRIGGERED: '触发发货',
  SHIPMENT_RECORDED: '发货登记',
  // R12F：撤销与修正
  ARRIVAL_UNDONE: '撤销到货',
  ARRIVAL_CORRECTED: '修正到货',
  PRODUCTION_FEEDBACK_UNDONE: '撤销生产反馈',
  PRODUCTION_FEEDBACK_CORRECTED: '修正生产反馈',
  QC_RECORD_UNDONE: '撤销质检记录',
  QC_RECORD_CORRECTED: '修正质检记录',
  PACKING_UNDONE: '撤销包装',
  PACKING_CORRECTED: '修正包装',
  SHIPMENT_UNDONE: '撤销发货',
  SHIPMENT_CORRECTED: '修正发货',
  DUE_DATE_REMINDER: '交期提醒',
  DUE_DATE_OVERDUE: '逾期提醒',
};

export function eventLabel(type: string): string {
  return EVENT_LABEL[type] ?? type;
}

/** 通知业务分类（R20F），与后端 NotificationCategory 一一对应。 */
export const NOTIFICATION_CATEGORY_LABEL: Record<string, string> = {
  SYSTEM: '系统',
  ORDER: '订单',
  PRODUCTION: '生产',
  QC: '质检',
  PACKING: '包装',
  SHIPPING: '发货',
  INVENTORY: '库存',
  EXCEPTION: '异常',
  DUE_DATE: '交期',
};

export const NOTIFICATION_CATEGORY_OPTIONS = Object.entries(NOTIFICATION_CATEGORY_LABEL).map(
  ([value, label]) => ({ value, label }),
);

export function notificationCategoryLabel(category: string): string {
  return NOTIFICATION_CATEGORY_LABEL[category] ?? category;
}

export const SUPPLIER_TYPE_LABEL: Record<string, string> = {
  NORMAL: '普通供应商',
  ELECTROPLATING: '电镀厂商',
};

export const SUPPLIER_TYPE_OPTIONS = Object.entries(SUPPLIER_TYPE_LABEL).map(
  ([value, label]) => ({ value, label }),
);

export const EXCEPTION_CATEGORY_LABEL: Record<string, string> = {
  QUALITY: '质量',
  MATERIAL: '物料',
  EQUIPMENT: '设备',
  SCHEDULE: '排期',
  OTHER: '其他',
};

export const EXCEPTION_STATUS_LABEL: Record<string, string> = {
  OPEN: '待处理',
  IN_PROGRESS: '处理中',
  WAITING_QC: '待品控复核',
  RESOLVED: '已解决',
  CLOSED: '已关闭',
};

export function exceptionCategoryLabel(category: string): string {
  return EXCEPTION_CATEGORY_LABEL[category] ?? category;
}

export function exceptionStatusLabel(status: string): string {
  return EXCEPTION_STATUS_LABEL[status] ?? status;
}

/** R09F：质检不合格原因码中文映射。 */
export const QC_DEFECT_REASON_LABEL: Record<string, string> = {
  SURFACE_DEFECT: '表面瑕疵',
  DIMENSION_ERROR: '尺寸偏差',
  MATERIAL_DEFECT: '材质不良',
  ASSEMBLY_DEFECT: '装配不良',
  PLATING_DEFECT: '电镀不良',
  OTHER: '其他原因',
};

export const QC_DEFECT_REASON_OPTIONS = Object.entries(QC_DEFECT_REASON_LABEL).map(
  ([value, label]) => ({ value, label }),
);

export function qcDefectReasonLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return QC_DEFECT_REASON_LABEL[code] ?? code;
}

/** R15F：利润快照触发事件中文映射。 */
export const PROFIT_TRIGGER_LABEL: Record<string, string> = {
  ORDER_CREATED: '创建订单',
  PURCHASE_CREATED: '创建采购单',
  PLATING_RECEIVED: '电镀收货',
  PRODUCTION_FEEDBACK: '生产反馈',
  FEEDBACK_UNDONE: '撤销生产反馈',
  FEEDBACK_CORRECTED: '修正生产反馈',
};

export function profitTriggerLabel(trigger: string): string {
  return PROFIT_TRIGGER_LABEL[trigger] ?? trigger;
}

/** 审计动作的中文名，审计日志页使用；未登记的动作回退成原始 code。 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  'auth.login': '登录',
  'auth.logout': '退出登录',
  'order.create': '创建订单',
  'purchase.create': '创建采购单',
  'arrival.create': '登记到货',
  'production.dispatch': '下发生产',
  'production.feedback': '生产反馈',
  'qc.dispatch': '下发质检',
  'qc.record': '录入质检',
  'qc.decide': '质检放行',
  'packing.dispatch': '下发包装',
  'packing.record': '包装登记',
  'shipping.trigger': '触发发货',
  'shipment.record': '发货登记',
  // R12F：撤销与修正
  'arrival.undo': '撤销到货',
  'arrival.correct': '修正到货',
  'production.feedback.undo': '撤销生产反馈',
  'production.feedback.correct': '修正生产反馈',
  'qc.undo': '撤销质检记录',
  'qc.correct': '修正质检记录',
  'packing.undo': '撤销包装',
  'packing.correct': '修正包装',
  'shipment.undo': '撤销发货',
  'shipment.correct': '修正发货',
  'inventory.part.adjust': '配件库存调整',
  'inventory.product.adjust': '商品库存调整',
  'inventory.product.create': '新建商品库存',
  'attachment.upload': '上传附件',
  'attachment.delete': '删除附件',
  'exception.report': '上报异常',
  'exception.update': '处置异常',
  'exception.review': '下发异常复核',
  'customer.create': '新建客户',
  'customer.update': '修改客户',
  'supplier.create': '新建供应商',
  'supplier.update': '修改供应商',
  'part.create': '新建配件',
  'part.update': '修改配件',
  'department.create': '新建部门',
  'department.update': '修改部门',
  'employee.create': '新建员工',
  'employee.update': '修改员工',
  'part.supplier.add': '关联配件供应商',
  'part.supplier.default': '设置默认供应商',
  'part.supplier.remove': '移除配件供应商',
  'plating.create': '创建电镀单',
  'plating.update': '修改电镀单',
  'plating.delete': '删除电镀单',
  'plating.send': '电镀发送',
  'plating.receive': '电镀收货',
  'production.price_visibility': '切换工艺价可见',
  'user.create': '新建账号',
  'user.update': '修改账号',
  'user.password.reset': '重置密码',
  'user.sessions.revoke': '撤销会话',
  'user.device.approve': '批准受控设备',
  'user.device.revoke': '吊销受控设备',
  'user.device.update': '修改受控设备',
  'user.device.remove': '删除受控设备',
  'import.commit': 'Excel 导入提交',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABEL[action] ?? action;
}

export const AUDIT_RESOURCE_LABEL: Record<string, string> = {
  auth: '登录会话',
  order: '订单',
  purchase: '采购单',
  arrival: '到货',
  production: '生产任务',
  production_feedback: '生产反馈',
  qc: '质检记录',
  qc_decision: '质检放行',
  packing: '包装',
  shipment: '发货',
  part_inventory: '配件库存',
  product_inventory: '商品库存',
  attachment: '附件',
  exception: '异常',
  customer: '客户',
  supplier: '供应商',
  part: '配件',
  department: '部门',
  employee: '员工',
  plating_order: '电镀单',
  device: '受控设备',
  user: '账号',
  import_batch: '导入批次',
};

export function auditResourceLabel(type: string): string {
  return AUDIT_RESOURCE_LABEL[type] ?? type;
}

export const STATUS_OPTIONS = (Object.keys(STATUS_META) as OrderStatus[]).map((value) => ({
  value,
  label: STATUS_META[value].label,
}));

const moneyFormatter = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatMoney(value: string | null): string {
  if (value === null) return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return value;
  return moneyFormatter.format(numeric).replace('CN¥', '¥');
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('zh-CN').format(value);
}

export function formatDateOnly(value: string): string {
  return value.replaceAll('-', '.');
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}.${get('month')}.${get('day')} ${get('hour')}:${get('minute')}`;
}

export function todayDateInput(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function dueHint(dueDate: string): { text: string; tone: 'normal' | 'soon' | 'overdue' } {
  const today = todayDateInput();
  const todayTime = Date.parse(`${today}T00:00:00Z`);
  const dueTime = Date.parse(`${dueDate}T00:00:00Z`);
  const days = Math.round((dueTime - todayTime) / 86_400_000);

  if (days < 0) return { text: `已逾期 ${Math.abs(days)} 天`, tone: 'overdue' };
  if (days === 0) return { text: '今天到期', tone: 'soon' };
  if (days <= 7) return { text: `剩余 ${days} 天`, tone: 'soon' };
  return { text: `剩余 ${days} 天`, tone: 'normal' };
}

export function currentStageIndex(status: OrderStatus): number {
  return STATUS_FLOW.indexOf(status);
}

export function greeting(): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      hour12: false,
    }).format(new Date()),
  );
  if (hour < 6) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 13) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}