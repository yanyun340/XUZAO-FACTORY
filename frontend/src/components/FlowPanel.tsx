import { useEffect, useRef, useState } from 'react';
import { ApiError, apiGet, apiGetPage, apiPatch, apiPost } from '../api/client';
import type {
  Department,
  OrderAction,
  OrderDetail,
  Part,
  PartSupplier,
  ProductionFlow,
  ProfitSnapshotEntry,
  QcDefectReasonCode,
  Supplier,
} from '../api/types';
import {
  ACTION_LABEL,
  QC_DEFECT_REASON_OPTIONS,
  formatDateTime,
  formatMoney,
  profitTriggerLabel,
  qcDefectReasonLabel,
} from '../lib/format';
import { generateUuid } from '../lib/uuid';
import { toast } from './Toast';
import { ArrowRight, CheckIcon } from './Icons';
import { Button, Field, InlineNotice } from './ui';

interface PanelProps {
  order: OrderDetail;
  onUpdated: (detail: OrderDetail) => void;
  /** 从待办队列点进来时，把对应动作排到第一个并高亮面板。 */
  focusAction?: OrderAction | null;
}

interface Ctx {
  order: OrderDetail;
  pending: OrderAction | null;
  run: (action: OrderAction, path: string, body: unknown) => void;
}

function toInt(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function useStock<T>(path: string | null): T[] {
  const [items, setItems] = useState<T[]>([]);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    apiGetPage<T[]>(path)
      .then((result) => {
        if (!cancelled) setItems(result.data);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);
  return items;
}

/* ---------- 采购 ---------- */
function PurchaseForm({ ctx }: { ctx: Ctx }) {
  const suppliers = useStock<Supplier>('/suppliers?active=true&pageSize=200');
  const parts = useStock<Part>('/parts?active=true&pageSize=200');
  const [supplierId, setSupplierId] = useState('');
  const [partId, setPartId] = useState('');
  const [partSuppliers, setPartSuppliers] = useState<PartSupplier[]>([]);
  const [quantity, setQuantity] = useState(String(ctx.order.flow.quantities.orderQty || 1));
  const [unitPrice, setUnitPrice] = useState('');
  const [platingRequired, setPlatingRequired] = useState(false);

  // R02F：配件配置了供应商集合后，下拉只显示集合内供应商，并预选默认供应商。
  useEffect(() => {
    if (!partId) {
      setPartSuppliers([]);
      return;
    }
    let cancelled = false;
    apiGet<PartSupplier[]>(`/parts/${partId}/suppliers`)
      .then((rows) => {
        if (cancelled) return;
        setPartSuppliers(rows);
        // R02F：只从启用状态的供应商里预选默认/首个，避免隐藏选中已停用供应商 ID。
        const activeRows = rows.filter((row) => row.supplierActive);
        if (activeRows.length > 0) {
          const preferred = activeRows.find((row) => row.isDefault) ?? activeRows[0]!;
          setSupplierId((current) =>
            activeRows.some((row) => row.supplierId === current) ? current : preferred.supplierId,
          );
        } else if (rows.length > 0) {
          setSupplierId('');
        } else {
          setSupplierId((current) =>
            suppliers.some((supplier) => supplier.id === current) ? current : '',
          );
        }
      })
      .catch(() => {
        if (!cancelled) setPartSuppliers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [partId, suppliers]);

  const visibleSuppliers =
    partSuppliers.length > 0
      ? suppliers.filter((supplier) =>
          partSuppliers.some((row) => row.supplierId === supplier.id),
        )
      : suppliers;

  const qty = toInt(quantity);
  const priceOk = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(unitPrice.trim());
  const ready = supplierId !== '' && partId !== '' && qty !== null && priceOk;

  // 按钮为什么点不了，必须写在按钮旁边；只给 not-allowed 光标不算解释。
  const missing: string[] = [];
  if (!supplierId) missing.push('供应商');
  if (!partId) missing.push('配件');
  if (qty === null) missing.push('采购数量（正整数）');
  if (!priceOk) missing.push('采购单价（最多两位小数）');

  return (
    <div className="flow-form">
      <Field label="配件" htmlFor="flow-part" required>
        <select
          id="flow-part"
          className="select"
          value={partId}
          onChange={(event) => setPartId(event.target.value)}
        >
          <option value="">选择配件</option>
          {parts.map((part) => (
            <option key={part.id} value={part.id}>
              {part.name} · {part.spec}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="供应商"
        htmlFor="flow-supplier"
        required
        hint={
          partSuppliers.length > 0
            ? `该配件已配置 ${partSuppliers.length} 家供应商`
            : undefined
        }
      >
        <select
          id="flow-supplier"
          className="select"
          value={supplierId}
          onChange={(event) => setSupplierId(event.target.value)}
        >
          <option value="">选择供应商</option>
          {visibleSuppliers.map((supplier) => (
            <option key={supplier.id} value={supplier.id}>
              {supplier.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="flow-form__row">
        <Field label="采购数量" htmlFor="flow-purchase-qty" required>
          <input
            id="flow-purchase-qty"
            className="input mono"
            inputMode="numeric"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </Field>
        <Field label="采购单价（元 / 件）" htmlFor="flow-purchase-price" required>
          <input
            id="flow-purchase-price"
            className="input mono"
            inputMode="decimal"
            step="0.01"
            min="0"
            placeholder="如 12.50"
            value={unitPrice}
            onChange={(event) => setUnitPrice(event.target.value)}
          />
        </Field>
      </div>
      <label className="check-field">
        <input
          type="checkbox"
          checked={platingRequired}
          onChange={(event) => setPlatingRequired(event.target.checked)}
        />
        <span>该采购项需要外协电镀（收货后才能下发生产）</span>
      </label>
      <p className="flow-form__meta">
        {platingRequired
          ? '到货后管理员建电镀单、物流发送并收货；电镀费按已收数量计入利润。'
          : '不勾选则不需要电镀，采购到齐后可直接下发生产。'}
      </p>
      {ready ? null : (
        <p className="flow-form__hint" role="status" aria-live="polite">
          还需填写：{missing.join('、')}
        </p>
      )}
      <Button
        loading={ctx.pending === 'create-purchase'}
        disabled={!ready}
        trailing={<ArrowRight size={15} />}
        onClick={() =>
          ctx.run('create-purchase', `/orders/${ctx.order.id}/purchase`, {
            supplierId,
            partId,
            quantity: qty,
            unitPrice: unitPrice.trim(),
            platingRequired,
          })
        }
      >
        创建采购单
      </Button>
    </div>
  );
}

/* ---------- 到货 ---------- */
function ArrivalForm({ ctx }: { ctx: Ctx }) {
  const purchase = ctx.order.flow.purchase;
  const item = purchase?.items[0];
  const remaining = item ? item.quantity - item.arrivedQty : 0;
  const [quantity, setQuantity] = useState(String(Math.max(remaining, 1)));
  const qty = toInt(quantity);

  if (!purchase || !item) return null;

  return (
    <div className="flow-form">
      <p className="flow-form__lead">
        {purchase.supplierName} · {item.partName} {item.partSpec}
      </p>
      <p className="flow-form__meta mono">
        已到 {item.arrivedQty} / {item.quantity} · 剩余 {remaining}
      </p>
      <Field label="本次到货数量" htmlFor="flow-arrival-qty" required>
        <input
          id="flow-arrival-qty"
          className="input mono"
          inputMode="numeric"
          max={remaining}
          aria-describedby="flow-arrival-qty-constraint"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
        />
        <span id="flow-arrival-qty-constraint" className="sr-only">
          最多 {remaining}
        </span>
      </Field>
      <Button
        loading={ctx.pending === 'record-arrival'}
        disabled={qty === null || qty > remaining}
        trailing={<ArrowRight size={15} />}
        onClick={() =>
          ctx.run('record-arrival', `/purchases/${purchase.id}/arrivals`, { quantity: qty })
        }
      >
        登记到货
      </Button>
    </div>
  );
}

/* ---------- 生产下发 ---------- */
function ProductionDispatchForm({ ctx }: { ctx: Ctx }) {
  const departments = useStock<Department>('/departments');
  const productionDepartments = departments.filter(
    (department) => department.category === 'PRODUCTION',
  );
  const [departmentId, setDepartmentId] = useState('');
  const [processName, setProcessName] = useState('');
  const platingQty = ctx.order.flow.quantities.platingReceivedQty;
  const platingRequired = ctx.order.flow.quantities.platingRequiredQty > 0;
  const maxQty = platingRequired
    ? platingQty
    : ctx.order.flow.quantities.orderQty || 1;
  const [quantity, setQuantity] = useState(String(maxQty));
  const [unitPrice, setUnitPrice] = useState('');
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!departmentId && productionDepartments[0]) {
      setDepartmentId(productionDepartments[0].id);
    }
  }, [departmentId, productionDepartments]);

  const qty = toInt(quantity);
  const priceOk = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(unitPrice.trim());
  const ready =
    departmentId !== '' && processName.trim() !== '' && qty !== null && qty <= maxQty && priceOk;

  return (
    <div className="flow-form">
      <p className="flow-form__lead">
        {platingRequired
          ? `电镀已收回 ${platingQty} 件，本次生产不能超过该数量。`
          : '采购已全部到货，选择生产部门与工艺下发任务。'}
      </p>
      <Field label="生产部门" htmlFor="flow-department" required>
        <select
          id="flow-department"
          className="select"
          value={departmentId}
          onChange={(event) => setDepartmentId(event.target.value)}
        >
          {productionDepartments.map((department) => (
            <option key={department.id} value={department.id}>
              {department.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="工艺" htmlFor="flow-process" required>
        <input
          id="flow-process"
          className="input"
          placeholder="例如 机加工 / 装配"
          value={processName}
          onChange={(event) => setProcessName(event.target.value)}
        />
      </Field>
      <div className="flow-form__row">
        <Field
          label="任务数量"
          htmlFor="flow-production-qty"
          required
          hint={`本次上限 ${maxQty}`}
        >
          <input
            id="flow-production-qty"
            className="input mono"
            inputMode="numeric"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </Field>
        <Field label="加工单价（元 / 件）" htmlFor="flow-production-price" required>
          <input
            id="flow-production-price"
            className="input mono"
            inputMode="decimal"
            step="0.01"
            min="0"
            placeholder="0.00"
            value={unitPrice}
            onChange={(event) => setUnitPrice(event.target.value)}
          />
        </Field>
      </div>
      <label className="toggle">
        <input
          type="checkbox"
          checked={visible}
          onChange={(event) => setVisible(event.target.checked)}
        />
        <span className="toggle__track" aria-hidden>
          <span className="toggle__thumb" />
        </span>
        <span className="toggle__text">允许生产人员看到本任务加工单价</span>
      </label>
      <Button
        loading={ctx.pending === 'dispatch-production'}
        disabled={!ready}
        trailing={<ArrowRight size={15} />}
        onClick={() =>
          ctx.run('dispatch-production', `/orders/${ctx.order.id}/productions`, {
            departmentId,
            processName: processName.trim(),
            quantity: qty,
            unitPrice: unitPrice.trim(),
            unitPriceVisible: visible,
          })
        }
      >
        下发生产
      </Button>
    </div>
  );
}

/* ---------- 生产反馈 ---------- */
function FeedbackForm({ ctx }: { ctx: Ctx }) {
  const production = ctx.order.flow.production;
  const [quantity, setQuantity] = useState(String(production?.quantity ?? 1));
  const qty = toInt(quantity);
  if (!production) return null;

  return (
    <div className="flow-form">
      <p className="flow-form__lead">
        {production.departmentName} · {production.processName}
      </p>
      <p className="flow-form__meta mono">任务数量 {production.quantity}</p>
      {production.unitPriceForWorker ? (
        <p className="flow-form__meta mono">本任务加工单价 ¥{production.unitPriceForWorker}</p>
      ) : null}
      <Field label="本次完成数量" htmlFor="flow-feedback-qty" required>
        <input
          id="flow-feedback-qty"
          className="input mono"
          inputMode="numeric"
          max={production.quantity}
          aria-describedby="flow-feedback-qty-constraint"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
        />
        <span id="flow-feedback-qty-constraint" className="sr-only">
          最多 {production.quantity}
        </span>
      </Field>
      <Button
        loading={ctx.pending === 'production-feedback'}
        disabled={qty === null || qty > production.quantity}
        trailing={<ArrowRight size={15} />}
        onClick={() =>
          ctx.run('production-feedback', `/productions/${production.id}/feedback`, { quantity: qty })
        }
      >
        提交反馈
      </Button>
    </div>
  );
}

/* ---------- 质检录入（首检分批 / 返工复检） ---------- */
function QcEntryForm({ ctx }: { ctx: Ctx }) {
  const production = ctx.order.flow.production;
  const qc = ctx.order.flow.qc;
  const threshold = ctx.order.flow.qcThresholdPercent ?? 20;
  const { producedQty, inspectedQty, reworkPendingQty } = ctx.order.flow.quantities;
  const pendingReinspection = qc?.pendingReinspection ?? null;
  const max = pendingReinspection ? pendingReinspection.quantity : producedQty - inspectedQty;

  const [quantity, setQuantity] = useState(String(max || 1));
  const [qualified, setQualified] = useState(String(max || 1));
  const [defectReasonCode, setDefectReasonCode] = useState<QcDefectReasonCode | ''>('');
  const [defectReasonNote, setDefectReasonNote] = useState('');
  const qty = toInt(quantity);
  const ok = toIntOrZero(qualified);
  const bad = qty === null || !Number.isFinite(ok) ? null : qty - ok;
  const qualifiedInvalid = bad !== null && bad < 0;
  const hasDefect = bad !== null && bad > 0;
  const defectRate = qty && bad !== null && bad >= 0 ? (bad * 100) / qty : null;
  const exceedsThreshold =
    qty !== null && bad !== null && bad > 0 && bad * 100 > qty * threshold;
  const reasonMissing = hasDefect && !defectReasonCode;

  if (!production) return null;

  const isReinspect = pendingReinspection !== null;

  return (
    <div className="flow-form">
      <p className="flow-form__lead">
        {isReinspect
          ? `返工复检：原质检判返工 ${reworkPendingQty} 件，本轮最多复检 ${max} 件。`
          : `首检：已生产 ${producedQty}，已检 ${inspectedQty}，本轮最多检验 ${max} 件。`}
      </p>
      <div className="flow-form__row">
        <Field label="检验数量" htmlFor="flow-qc-qty" required>
          <input
            id="flow-qc-qty"
            className="input mono"
            inputMode="numeric"
            max={max}
            aria-describedby="flow-qc-qty-constraint"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
          <span id="flow-qc-qty-constraint" className="sr-only">
            最多 {max}
          </span>
        </Field>
        <Field label="合格数量" htmlFor="flow-qc-ok" required>
          <input
            id="flow-qc-ok"
            className="input mono"
            inputMode="numeric"
            aria-describedby="flow-qc-ok-constraint"
            value={qualified}
            onChange={(event) => setQualified(event.target.value)}
          />
          <span id="flow-qc-ok-constraint" className="sr-only">
            不能超过检验数量
          </span>
        </Field>
      </div>
      <p className="flow-form__meta mono">
        不合格 {bad ?? '—'} 件
        {defectRate !== null ? ` · 不合格率 ${defectRate.toFixed(2)}%` : ''}
        {exceedsThreshold ? ` · 超阈（> ${threshold}%）` : ''}
      </p>
      {hasDefect ? (
        <div className="flow-form__row">
          <Field label="不合格原因码" htmlFor="flow-qc-reason" required>
            <select
              id="flow-qc-reason"
              className="input input--select"
              value={defectReasonCode}
              onChange={(event) => setDefectReasonCode(event.target.value as QcDefectReasonCode | '')}
            >
              <option value="">选择不合格原因</option>
              {QC_DEFECT_REASON_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="原因说明（选填）" htmlFor="flow-qc-note">
            <input
              id="flow-qc-note"
              className="input"
              maxLength={200}
              value={defectReasonNote}
              onChange={(event) => setDefectReasonNote(event.target.value)}
              placeholder="补充瑕疵部位或批次信息"
            />
          </Field>
        </div>
      ) : null}
      {exceedsThreshold ? (
        <p className="flow-form__hint" role="status">
          本批不合格率超过配置阈值 {threshold}%，提交后将触发超阈预警通知管理员。
        </p>
      ) : null}
      {qty !== null && qty > max ? (
        <p className="flow-form__hint" role="status">
          本轮最多 {max} 件{isReinspect ? '（返工量）' : '（未检数量）'}。
        </p>
      ) : null}
      {qualifiedInvalid ? (
        <p className="flow-form__hint" role="status">
          合格数量必须是 0 到检验数量之间的整数。
        </p>
      ) : null}
      <Button
        loading={ctx.pending === 'qc-entry'}
        disabled={qty === null || qty > max || bad === null || qualifiedInvalid || reasonMissing}
        trailing={<ArrowRight size={15} />}
        onClick={() =>
          ctx.run('qc-entry', `/productions/${production.id}/qc-records`, {
            inspectedQty: qty,
            qualifiedQty: ok,
            unqualifiedQty: bad,
            ...(hasDefect && defectReasonCode ? { defectReasonCode } : {}),
            ...(hasDefect && defectReasonNote.trim()
              ? { defectReasonNote: defectReasonNote.trim() }
              : {}),
            ...(pendingReinspection
              ? { parentQcRecordId: pendingReinspection.parentQcRecordId }
              : {}),
          })
        }
      >
        {isReinspect ? '提交复检结果' : '提交质检结果'}
      </Button>
    </div>
  );
}

function toIntOrZero(value: string): number {
  if (value.trim() === '') return 0;
  if (!/^\d+$/.test(value.trim())) return Number.NaN;
  return Number(value);
}

/* ---------- 质检决策 ---------- */
const DECISION_LABEL: Record<string, string> = {
  PASS: '放行',
  REWORK: '返工',
  SCRAP: '报废',
};

function QcDecisionForm({ ctx }: { ctx: Ctx }) {
  const qc = ctx.order.flow.qc;
  const threshold = ctx.order.flow.qcThresholdPercent ?? 20;
  const [reason, setReason] = useState('');
  if (!qc) return null;
  const hasUnqualified = qc.unqualifiedQty > 0;
  const trimmedReason = reason.trim();
  const scrapReady = trimmedReason.length >= 2;

  return (
    <div className="flow-form">
      <p className="flow-form__lead">
        品控录入（第 {qc.round} 轮）：检验 {qc.inspectedQty} · 合格 {qc.qualifiedQty} · 不合格{' '}
        {qc.unqualifiedQty}（{qc.defectRatePercent}%
        {qc.exceedsThreshold ? ` · 超阈 > ${threshold}%` : ''}）
      </p>
      {qc.defectReasonCode ? (
        <p className="flow-form__meta">
          不合格原因：{qcDefectReasonLabel(qc.defectReasonCode)}
          {qc.defectReasonNote ? ` · ${qc.defectReasonNote}` : ''}
        </p>
      ) : null}
      <p className="flow-form__meta">
        {hasUnqualified
          ? '合格量无论选哪种决策都会放行；返工需品控复检，报废需填原因并直接结案。'
          : '全部合格，确认放行后该数量才可供包装使用。'}
      </p>
      {hasUnqualified ? (
        <Field label="处置原因（判报废必填，至少 2 字）" htmlFor="flow-qc-decision-reason">
          <input
            id="flow-qc-decision-reason"
            className="input"
            maxLength={200}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：尺寸超差无法返修，核准报废"
          />
        </Field>
      ) : null}
      <div className="flow-form__row flow-form__row--triple">
        <Button
          loading={ctx.pending === 'qc-decision'}
          disabled={hasUnqualified}
          trailing={<CheckIcon size={15} />}
          onClick={() =>
            ctx.run('qc-decision', `/qc-records/${qc.id}/decision`, { decision: 'PASS' })
          }
        >
          确认放行
        </Button>
        <Button
          variant="secondary"
          loading={ctx.pending === 'qc-decision'}
          disabled={!hasUnqualified}
          onClick={() =>
            ctx.run('qc-decision', `/qc-records/${qc.id}/decision`, {
              decision: 'REWORK',
              ...(trimmedReason ? { reason: trimmedReason } : {}),
            })
          }
        >
          判返工
        </Button>
        <Button
          variant="secondary"
          loading={ctx.pending === 'qc-decision'}
          disabled={!hasUnqualified || !scrapReady}
          onClick={() =>
            ctx.run('qc-decision', `/qc-records/${qc.id}/decision`, {
              decision: 'SCRAP',
              reason: trimmedReason,
            })
          }
        >
          判报废
        </Button>
      </div>
      {hasUnqualified ? null : (
        <p className="flow-form__hint" role="status">
          没有不合格量，返工与报废不可选。
        </p>
      )}
    </div>
  );
}

/* ---------- 包装 / 发货 ---------- */
function QuantityForm({
  ctx,
  action,
  path,
  max,
  label,
  suffix,
}: {
  ctx: Ctx;
  action: OrderAction;
  path: string;
  max: number;
  label: string;
  suffix: string;
}) {
  const [quantity, setQuantity] = useState(String(Math.max(max, 1)));
  const qty = toInt(quantity);
  return (
    <div className="flow-form">
      <p className="flow-form__meta mono">{suffix}</p>
      <Field label={label} htmlFor={`flow-${action}-qty`} required>
        <input
          id={`flow-${action}-qty`}
          className="input mono"
          inputMode="numeric"
          max={max}
          aria-describedby={`flow-${action}-qty-constraint`}
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
        />
        <span id={`flow-${action}-qty-constraint`} className="sr-only">
          最多 {max}
        </span>
      </Field>
      <Button
        loading={ctx.pending === action}
        disabled={qty === null || qty > max}
        trailing={<ArrowRight size={15} />}
        onClick={() => ctx.run(action, path, { quantity: qty })}
      >
        {ACTION_LABEL[action]}
      </Button>
    </div>
  );
}

function ConfirmForm({
  ctx,
  action,
  path,
  text,
}: {
  ctx: Ctx;
  action: OrderAction;
  path: string;
  text: string;
}) {
  return (
    <div className="flow-form">
      <p className="flow-form__lead">{text}</p>
      <Button
        loading={ctx.pending === action}
        trailing={<ArrowRight size={15} />}
        onClick={() => ctx.run(action, path, {})}
      >
        {ACTION_LABEL[action]}
      </Button>
    </div>
  );
}

function renderAction(action: OrderAction, ctx: Ctx, key: string) {
  const q = ctx.order.flow.quantities;
  const orderId = ctx.order.id;
  switch (action) {
    case 'create-purchase':
      return <PurchaseForm key={key} ctx={ctx} />;
    case 'record-arrival':
      return <ArrivalForm key={key} ctx={ctx} />;
    case 'create-plating':
      return (
        <div key={key} className="flow-form">
          <p className="flow-form__hint">
            需电镀物料已到货，请在左侧「电镀」卡片中创建外协电镀单；电镀收货后即可下发生产。
          </p>
        </div>
      );
    case 'send-plating': {
      const target = ctx.order.flow.plating?.orders.find((row) => row.status === 'PENDING');
      if (!target) return null;
      return (
        <ConfirmForm
          key={key}
          ctx={ctx}
          action="send-plating"
          path={`/plating-orders/${target.id}/send`}
          text={`把 ${target.quantity} 件 ${target.partName} 发给 ${target.supplierName}，发送后不能再改数量或删除。`}
        />
      );
    }
    case 'receive-plating': {
      const target = ctx.order.flow.plating?.orders.find((row) => row.status === 'SENT');
      if (!target) return null;
      return (
        <ConfirmForm
          key={key}
          ctx={ctx}
          action="receive-plating"
          path={`/plating-orders/${target.id}/receive`}
          text={`登记 ${target.supplierName} 的 ${target.quantity} 件电镀件已收回，收货后才能下发生产。`}
        />
      );
    }
    case 'dispatch-production':
      return <ProductionDispatchForm key={key} ctx={ctx} />;
    case 'production-feedback':
      return <FeedbackForm key={key} ctx={ctx} />;
    case 'qc-entry':
      return <QcEntryForm key={key} ctx={ctx} />;
    case 'qc-decision':
      return <QcDecisionForm key={key} ctx={ctx} />;
    case 'dispatch-qc':
      return (
        <ConfirmForm
          key={key}
          ctx={ctx}
          action="dispatch-qc"
          path={`/orders/${orderId}/qc-dispatch`}
          text={`已生产 ${q.producedQty} 件，下发质检后由品控录入结果。`}
        />
      );
    case 'dispatch-packing':
      return (
        <ConfirmForm
          key={key}
          ctx={ctx}
          action="dispatch-packing"
          path={`/orders/${orderId}/packing-dispatch`}
          text={`已放行 ${q.releasedQty} 件，下发包装后由包装人员登记。`}
        />
      );
    case 'record-packing':
      return (
        <QuantityForm
          key={key}
          ctx={ctx}
          action="record-packing"
          path={`/orders/${orderId}/packing-records`}
          max={q.packableRemaining}
          label="本次包装数量"
          suffix={`放行 ${q.releasedQty} · 已包装 ${q.packedQty} · 可包装剩余 ${q.packableRemaining}`}
        />
      );
    case 'trigger-shipping':
      return (
        <ConfirmForm
          key={key}
          ctx={ctx}
          action="trigger-shipping"
          path={`/orders/${orderId}/shipping-trigger`}
          text={`已包装 ${q.packedQty} 件，触发发货后由物流登记。`}
        />
      );
    case 'record-shipment':
      return (
        <QuantityForm
          key={key}
          ctx={ctx}
          action="record-shipment"
          path={`/orders/${orderId}/shipment-records`}
          max={Math.min(q.shippableRemaining, q.dueRemaining)}
          label="本次发货数量"
          suffix={`已包装 ${q.packedQty} · 已发货 ${q.shippedQty} · 应交剩余 ${q.dueRemaining}`}
        />
      );
    default:
      return null;
  }
}

export function FlowPanel({ order, onUpdated, focusAction }: PanelProps) {
  const [pending, setPending] = useState<OrderAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef<{ signature: string; key: string } | null>(null);

  const actions = order.allowedActions.filter(
    (action): action is OrderAction => action !== 'view',
  );
  if (focusAction) {
    actions.sort((a, b) => Number(b === focusAction) - Number(a === focusAction));
  }

  const run = async (action: OrderAction, path: string, body: unknown) => {
    setPending(action);
    setError(null);
    // R24：按动作 + 请求体指纹绑定幂等键，弱网原样重试复用同键，修改参数自动换键避免 409。
    const signature = `${action}:${path}:${JSON.stringify(body ?? null)}`;
    const activeKey =
      keyRef.current && keyRef.current.signature === signature
        ? keyRef.current.key
        : generateUuid();
    keyRef.current = { signature, key: activeKey };
    try {
      const next = await apiPost<OrderDetail>(path, body, {
        'Idempotency-Key': activeKey,
      });
      keyRef.current = null;
      onUpdated(next);
      toast(`${ACTION_LABEL[action]}已完成`);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'NETWORK_ERROR') {
        setError('网络中断，写入结果未知。可直接重试：本次沿用同一幂等键，不会重复写入。');
      } else if (caught instanceof ApiError) {
        setError(caught.message);
      } else {
        setError('操作失败，请稍后重试');
      }
    } finally {
      setPending(null);
    }
  };

  const ctx: Ctx = { order, pending, run };

  if (actions.length === 0) return null;

  return (
    <div
      id="flow-actions"
      className={`detail-card detail-card--tight${
        focusAction && actions[0] === focusAction ? ' detail-card--focus' : ''
      }`}
    >
      <p className="eyebrow">流转操作</p>
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      {actions.map((action) => renderAction(action, ctx, `${action}-${order.updatedAt}`))}
    </div>
  );
}

/* ---------- R15F：利润快照版本历史 ---------- */
function ProfitSnapshotHistory({
  orderId,
  snapshotVersion,
  formulaVersion,
}: {
  orderId: string;
  snapshotVersion: number | null;
  formulaVersion: string;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<ProfitSnapshotEntry[]>([]);

  useEffect(() => {
    setOpen(false);
    setSnapshots([]);
    setError(null);
  }, [orderId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiGet<ProfitSnapshotEntry[]>(`/orders/${orderId}/profit-snapshots`)
      .then((result) => {
        if (!cancelled) setSnapshots(result);
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof ApiError ? caught.message : '快照历史加载失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, orderId, snapshotVersion]);

  return (
    <div style={{ marginTop: 10 }}>
      <div className="detail-card__head" style={{ marginBottom: 4 }}>
        <span className="detail-card__lock mono" style={{ margin: 0 }}>
          口径 {formulaVersion}
          {snapshotVersion !== null ? ` · 当前快照 v${snapshotVersion}` : ' · 暂无历史快照'}
        </span>
        <button
          type="button"
          className="text-btn"
          onClick={() => setOpen((current) => !current)}
        >
          {open ? '收起快照版本' : '查看快照历史'}
        </button>
      </div>
      {open ? (
        error ? (
          <InlineNotice tone="error">{error}</InlineNotice>
        ) : loading ? (
          <p className="next-step__hint">正在读取利润快照…</p>
        ) : snapshots.length === 0 ? (
          <p className="next-step__hint">暂无快照记录。</p>
        ) : (
          <ul className="price-history">
            {snapshots.map((item) => (
              <li key={item.id} className="price-history__item mono">
                v{item.version}（{item.formulaVersion}）· {profitTriggerLabel(item.triggerEvent)} ·
                利润 {formatMoney(item.profit)}（{item.marginPercent}%）· {item.actorName} ·{' '}
                {formatDateTime(item.createdAt)}
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

/* ---------- 流转台账 ---------- */
export function FlowLedger({ order }: { order: OrderDetail }) {
  const { purchase, plating, production, qc, packing, shipping, quantities, profit } = order.flow;
  const rows: Array<{ label: string; value: string; note?: string }> = [];

  if (purchase?.items[0]) {
    const item = purchase.items[0];
    rows.push({
      label: '采购',
      value: `${item.partName} × ${item.quantity}`,
      note: `${purchase.supplierName} · 已到 ${item.arrivedQty}`,
    });
    if (plating?.required) {
      rows.push({
        label: '电镀',
        value: `已收 ${plating.receivedQty} / 需 ${quantities.platingRequiredQty}`,
        note:
          plating.outstandingQty > 0
            ? `待收 ${plating.outstandingQty} 件`
            : '已全部收回',
      });
    }
  }
  if (production) {
    rows.push({
      label: '生产',
      value: `${production.processName} × ${production.quantity}`,
      note: `${production.departmentName} · 已完成 ${production.completedQty}`,
    });
  }
  if (qc) {
    const lastDecision = [...qc.records].reverse().find((record) => record.decision)?.decision;
    rows.push({
      label: '质检',
      value: `首检 ${quantities.inspectedQty} · 合格 ${quantities.qualifiedQty} · 放行 ${quantities.releasedQty}`,
      note:
        quantities.reworkPendingQty > 0
          ? `返工待复检 ${quantities.reworkPendingQty} 件`
          : quantities.scrappedQty > 0
            ? `报废 ${quantities.scrappedQty} 件`
            : lastDecision
              ? `${DECISION_LABEL[lastDecision.decision]} · ${qc.records.length} 次检验`
              : '等待管理员决策',
    });
  }
  const activePacking = packing.records.filter((record) => !record.voidedAt);
  if (activePacking.length > 0) {
    rows.push({
      label: '包装',
      value: `${quantities.packedQty} 件`,
      note: `${activePacking.length} 次登记`,
    });
  }
  const activeShipping = shipping.records.filter((record) => !record.voidedAt);
  if (activeShipping.length > 0) {
    rows.push({
      label: '发货',
      value: `${quantities.shippedQty} / ${quantities.orderQty}`,
      note: `应交剩余 ${quantities.dueRemaining}`,
    });
  }

  if (rows.length === 0 && !profit) return null;

  const profitValue = profit ? Number(profit.profit) : 0;
  const profitToneClass =
    profitValue > 0
      ? ' profit__item--positive'
      : profitValue < 0
        ? ' profit__item--negative'
        : '';

  return (
    <section className="detail-card">
      <div className="detail-card__head">
        <h2>{rows.length > 0 ? '流转台账' : '预计利润'}</h2>
      </div>
      {rows.length > 0 ? (
        <ul className="ledger">
          {rows.map((row) => (
            <li className="ledger__row" key={row.label}>
              <span className="ledger__label">{row.label}</span>
              <span className="ledger__value">{row.value}</span>
              <span className="ledger__note">{row.note}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {profit ? (
        <>
          <div className="profit">
            <div className="profit__item">
              <span>销售额</span>
              <strong className="mono">{formatMoney(profit.sales)}</strong>
            </div>
            <div className="profit__item">
              <span>采购成本</span>
              <strong className="mono">{formatMoney(profit.purchaseCost)}</strong>
            </div>
            <div className="profit__item">
              <span>生产成本</span>
              <strong className="mono">{formatMoney(profit.productionCost)}</strong>
            </div>
            <div className="profit__item">
              <span>电镀成本</span>
              <strong className="mono">{formatMoney(profit.platingCost)}</strong>
            </div>
            <div className={`profit__item profit__item--total${profitToneClass}`}>
              <span>预计利润</span>
              <strong className="mono">{formatMoney(profit.profit)}</strong>
              <small>毛利率 {profit.marginPercent}%</small>
            </div>
          </div>
          <p className="detail-card__lock">
            预计利润按订单快照与有效业务记录计算，不代表客户已付款或工厂已结清费用。
          </p>
          <ProfitSnapshotHistory
            orderId={order.id}
            snapshotVersion={profit.snapshotVersion}
            formulaVersion={profit.formulaVersion}
          />
        </>
      ) : null}
    </section>
  );
}
/* ---------- R08F：生产计件单价可见开关 ---------- */
interface PriceHistoryEntry {
  id: string;
  actorName: string | null;
  after: unknown;
  createdAt: string;
}

function formatPriceVisibilityAfter(after: unknown): string {
  if (after && typeof after === 'object' && 'unitPriceVisible' in after) {
    return (after as { unitPriceVisible?: unknown }).unitPriceVisible
      ? '改为现场可见'
      : '改为仅管理员可见';
  }
  if (typeof after === 'boolean') {
    return after ? '改为现场可见' : '改为仅管理员可见';
  }
  return '已更新可见性';
}

export function PriceVisibilityControl({
  production,
  onVisibleChange,
}: {
  production: ProductionFlow;
  onVisibleChange: (visible: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 同一意图重试复用同一个幂等键；成功后换新键。
  const priceKeyRef = useRef('');
  const [history, setHistory] = useState<PriceHistoryEntry[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const loadHistory = async () => {
    try {
      setHistory(await apiGet<PriceHistoryEntry[]>(`/productions/${production.id}/price-visibility-history`));
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '历史记录加载失败');
    }
  };

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!priceKeyRef.current) priceKeyRef.current = generateUuid();
      const result = await apiPatch<{ unitPriceVisible: boolean }>(
        `/productions/${production.id}/price-visibility`,
        { visible: !production.unitPriceVisible },
        { 'Idempotency-Key': priceKeyRef.current },
      );
      priceKeyRef.current = '';
      onVisibleChange(result.unitPriceVisible);
      if (showHistory) await loadHistory();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '开关更新失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="detail-card detail-card--tight">
      <h2 className="next-step__owner">工艺单价可见性</h2>
      <p className="next-step__text">
        任务级开关：{production.unitPriceVisible ? '现场人员可见' : '仅管理员可见'}。
        部门级开关在「基础数据 → 部门」配置，只对同部门任务生效。
      </p>
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      <div className="exception-dispose__actions">
        <Button loading={busy} onClick={() => void toggle()}>
          {production.unitPriceVisible ? '关闭任务级可见' : '开启任务级可见'}
        </Button>
        <button
          type="button"
          className="text-btn"
          onClick={() => {
            setShowHistory((value) => !value);
            if (!showHistory) void loadHistory();
          }}
        >
          {showHistory ? '收起变更历史' : '查看变更历史'}
        </button>
      </div>
      {showHistory ? (
        history.length === 0 ? (
          <p className="next-step__hint">还没有开关变更记录。</p>
        ) : (
          <ul className="price-history">
            {history.map((entry) => (
              <li key={entry.id} className="price-history__item mono">
                {formatDateTime(entry.createdAt)} · {entry.actorName ?? '系统'} ·{' '}
                {formatPriceVisibilityAfter(entry.after)}
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}
