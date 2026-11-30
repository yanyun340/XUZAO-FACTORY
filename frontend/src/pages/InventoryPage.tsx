import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, apiGetPage, apiPost } from '../api/client';
import type { InventoryLogItem, PageMeta, PartStock, ProductStock } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { PlusIcon, SearchIcon } from '../components/Icons';
import { DataTable } from '../components/DataTable';
import { announce } from '../components/LiveAnnouncer';
import { Pagination } from '../components/Pagination';
import { Button, EmptyState, InlineNotice, LoadingBlock } from '../components/ui';
import { useExitClose } from '../hooks/useExitClose';
import { useModalFocus } from '../hooks/useModalFocus';
import { formatDateTime, formatNumber } from '../lib/format';
import { generateUuid } from '../lib/uuid';

type Tab = 'parts' | 'products' | 'logs';

const PAGE_SIZE = 15;

interface AdjustState {
  kind: 'part' | 'product';
  id: string;
  label: string;
  current: number;
}

export function InventoryPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [tab, setTab] = useState<Tab>('parts');
  const [keyword, setKeyword] = useState('');
  const [queryInput, setQueryInput] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [parts, setParts] = useState<PartStock[]>([]);
  const [products, setProducts] = useState<ProductStock[]>([]);
  const [logs, setLogs] = useState<InventoryLogItem[]>([]);
  const [meta, setMeta] = useState<PageMeta | null>(null);

  const [adjusting, setAdjusting] = useState<AdjustState | null>(null);
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  // R25F/R24：按请求体指纹绑定幂等键，原样重试复用同键、修改参数自动换键避免 409。
  const adjustKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const createKeyRef = useRef<{ signature: string; key: string } | null>(null);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSpec, setNewSpec] = useState('');
  const [newQty, setNewQty] = useState('0');
  const [logKind, setLogKind] = useState<'' | 'PART' | 'PRODUCT'>('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (keyword) params.set('keyword', keyword);
    if (tab === 'logs' && logKind) params.set('kind', logKind);

    const path =
      tab === 'logs' ? `/inventory/logs?${params.toString()}` : `/inventory/${tab}?${params.toString()}`;

    apiGetPage<unknown[]>(path)
      .then((result) => {
        if (cancelled) return;
        setMeta(result.meta);
        if (tab === 'parts') setParts(result.data as PartStock[]);
        else if (tab === 'products') setProducts(result.data as ProductStock[]);
        else setLogs(result.data as InventoryLogItem[]);
      })
      .catch((caught) => {
        if (cancelled) return;
        setError(caught instanceof ApiError ? caught.message : '库存加载失败，请稍后重试');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tab, page, keyword, logKind, reloadToken]);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setKeyword(queryInput.trim());
  };

  const openAdjust = (state: AdjustState) => {
    setAdjusting(state);
    setDelta('');
    setReason('');
    setAdjustError(null);
    adjustKeyRef.current = null;
  };

  const submitAdjust = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (!adjusting) return;

      const amount = Number(delta);
      if (!Number.isInteger(amount) || amount === 0) {
        setAdjustError('请输入非 0 的整数，负数表示出库');
        return;
      }
      if (reason.trim().length < 2) {
        setAdjustError('请填写至少 2 个字的调整原因');
        return;
      }

      const payload = { delta: amount, reason: reason.trim() };
      const signature = `${adjusting.kind}:${adjusting.id}:${JSON.stringify(payload)}`;
      if (!adjustKeyRef.current || adjustKeyRef.current.signature !== signature) {
        adjustKeyRef.current = { signature, key: generateUuid() };
      }

      setBusy(true);
      setAdjustError(null);
      try {
        await apiPost(
          `/inventory/${adjusting.kind === 'part' ? 'parts' : 'products'}/${adjusting.id}/adjust`,
          payload,
          { 'Idempotency-Key': adjustKeyRef.current.key },
        );
        adjustKeyRef.current = null;
        setAdjusting(null);
        announce(`库存已调整 ${amount > 0 ? '+' : ''}${amount}`);
        setReloadToken((token) => token + 1);
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === 'NETWORK_ERROR') {
          setAdjustError('网络中断，写入结果未知。可直接重试：本次沿用同一幂等键，不会重复扣减。');
        } else {
          setAdjustError(caught instanceof ApiError ? caught.message : '库存调整失败，请稍后重试');
        }
      } finally {
        setBusy(false);
      }
    },
    [adjusting, delta, reason],
  );

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!newName.trim() || !newSpec.trim()) {
      setError('产品名称和规格都不能为空');
      return;
    }

    const payload = {
      productName: newName.trim(),
      spec: newSpec.trim(),
      quantity: Number(newQty) || 0,
      reason: '新建商品档案',
    };
    const signature = JSON.stringify(payload);
    if (!createKeyRef.current || createKeyRef.current.signature !== signature) {
      createKeyRef.current = { signature, key: generateUuid() };
    }

    setBusy(true);
    setError(null);
    try {
      await apiPost('/inventory/products', payload, {
        'Idempotency-Key': createKeyRef.current.key,
      });
      createKeyRef.current = null;
      setCreating(false);
      setNewName('');
      setNewSpec('');
      setNewQty('0');
      setReloadToken((token) => token + 1);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'NETWORK_ERROR') {
        setError('网络中断，写入结果未知。可直接重试：本次沿用同一幂等键，不会重复创建。');
      } else {
        setError(caught instanceof ApiError ? caught.message : '新建商品失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const switchTab = (next: Tab) => {
    setTab(next);
    setPage(1);
    setKeyword('');
    setQueryInput('');
    setAdjusting(null);
  };

  return (
    <div className="page">
      <header className="page-head">
        <div className="page-head__copy">
          <h1 className="page-title">库存</h1>
        </div>
        {isAdmin && tab === 'products' ? (
          <div className="page-head__action">
            <Button
              onClick={() => {
                setCreating((value) => {
                  if (!value) createKeyRef.current = null;
                  return !value;
                });
              }}
              trailing={<PlusIcon size={16} />}
            >
              新增商品
            </Button>
          </div>
        ) : null}
      </header>

      <div className="segmented" role="tablist" aria-label="库存分类">
        {(
          [
            ['parts', '配件库存'],
            ['products', '商品库存'],
            ['logs', '出入库流水'],
          ] as Array<[Tab, string]>
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={`segmented__item${tab === value ? ' is-active' : ''}`}
            onClick={() => switchTab(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="filter-bar">
        {tab === 'logs' ? (
          <label className="select-wrap">
            <span className="select-wrap__label">类型</span>
            <select
              className="select"
              value={logKind}
              onChange={(event) => {
                setLogKind(event.target.value as '' | 'PART' | 'PRODUCT');
                setPage(1);
              }}
            >
              <option value="">全部流水</option>
              <option value="PART">配件库存</option>
              <option value="PRODUCT">商品库存</option>
            </select>
          </label>
        ) : (
          <form className="search" onSubmit={submitSearch} role="search">
            <SearchIcon size={17} />
            <input
              className="search__input"
              type="search"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="搜索编码、名称或规格"
              aria-label="搜索库存"
            />
          </form>
        )}
        {meta ? <span className="panel__count">共 {formatNumber(meta.total)} 条</span> : null}
      </div>

      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}

      {creating && tab === 'products' ? (
        <form className="panel panel--pad inline-form" onSubmit={(event) => void submitCreate(event)}>
          <div className="inline-form__grid">
            <label className="field">
              <span className="field__label">产品名称</span>
              <input
                className="input"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                maxLength={100}
                required
              />
            </label>
            <label className="field">
              <span className="field__label">规格</span>
              <input
                className="input"
                value={newSpec}
                onChange={(event) => setNewSpec(event.target.value)}
                maxLength={200}
                required
              />
            </label>
            <label className="field">
              <span className="field__label">初始库存</span>
              <input
                className="input"
                type="number"
                min={0}
                value={newQty}
                onChange={(event) => setNewQty(event.target.value)}
              />
            </label>
          </div>
          <div className="inline-form__actions">
            <Button type="submit" loading={busy}>
              保存
            </Button>
            <button type="button" className="text-btn" onClick={() => setCreating(false)}>
              取消
            </button>
          </div>
        </form>
      ) : null}

      <section className="panel" aria-busy={loading}>
        {loading ? (
          <LoadingBlock lines={6} />
        ) : tab === 'parts' ? (
          parts.length === 0 ? (
            <EmptyState title="没有匹配的配件库存" description="先在基础数据里创建配件，库存台账会自动生成。" />
          ) : (
            <DataTable
              label="配件库存"
              tableClassName="stock-table"
              headClassName="stock-table__head"
              rowClassName="stock-row"
              rowKey={(row) => row.id}
              rows={parts}
              columns={[
                {
                  key: 'name',
                  title: '配件',
                  className: 'stock-row__name',
                  cell: (row) => (
                    <>
                      <strong>{row.name}</strong>
                      <small className="mono">{row.code}</small>
                    </>
                  ),
                },
                {
                  key: 'spec',
                  title: '规格',
                  className: 'stock-row__spec',
                  cell: (row) => row.spec,
                },
                {
                  key: 'quantity',
                  title: '库存',
                  headClassName: 'stock-table__num',
                  className: (row) => `stock-row__num mono${row.quantity === 0 ? ' is-muted' : ''}`,
                  cell: (row) => formatNumber(row.quantity),
                },
                {
                  key: 'updatedAt',
                  title: '更新时间',
                  className: 'stock-row__time mono',
                  cell: (row) => formatDateTime(row.updatedAt),
                },
                {
                  key: 'action',
                  className: 'stock-row__action',
                  cell: (row) =>
                    isAdmin ? (
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() =>
                          openAdjust({
                            kind: 'part',
                            id: row.id,
                            label: `${row.code} ${row.name} / ${row.spec}`,
                            current: row.quantity,
                          })
                        }
                      >
                        调整
                      </button>
                    ) : null,
                },
              ]}
            />
          )
        ) : tab === 'products' ? (
          products.length === 0 ? (
            <EmptyState
              title="还没有商品库存"
              description="创建订单后产品会自动登记；也可以由管理员手动建档。"
            />
          ) : (
            <DataTable
              label="商品库存"
              tableClassName="stock-table"
              headClassName="stock-table__head"
              rowClassName="stock-row"
              rowKey={(row) => row.id}
              rows={products}
              columns={[
                {
                  key: 'name',
                  title: '商品',
                  className: 'stock-row__name',
                  cell: (row) => <strong>{row.productName}</strong>,
                },
                {
                  key: 'spec',
                  title: '规格',
                  className: 'stock-row__spec',
                  cell: (row) => row.spec,
                },
                {
                  key: 'quantity',
                  title: '库存',
                  headClassName: 'stock-table__num',
                  className: (row) => `stock-row__num mono${row.quantity === 0 ? ' is-muted' : ''}`,
                  cell: (row) => formatNumber(row.quantity),
                },
                {
                  key: 'updatedAt',
                  title: '更新时间',
                  className: 'stock-row__time mono',
                  cell: (row) => formatDateTime(row.updatedAt),
                },
                {
                  key: 'action',
                  className: 'stock-row__action',
                  cell: (row) =>
                    isAdmin ? (
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() =>
                          openAdjust({
                            kind: 'product',
                            id: row.id,
                            label: `${row.productName} / ${row.spec}`,
                            current: row.quantity,
                          })
                        }
                      >
                        调整
                      </button>
                    ) : null,
                },
              ]}
            />
          )
        ) : logs.length === 0 ? (
          <EmptyState title="还没有出入库记录" description="任何一次手工调整都会写一条流水。" />
        ) : (
          <DataTable
            label="出入库流水"
            tableClassName="log-table"
            rowClassName="log-row"
            rowKey={(row) => row.id}
            rows={logs}
            columns={[
              {
                key: 'kind',
                className: (row) => `log-row__kind log-row__kind--${row.kind.toLowerCase()}`,
                cell: (row) => (row.kind === 'PART' ? '配件' : '商品'),
              },
              {
                key: 'target',
                className: 'log-row__target',
                cell: (row) => row.target,
              },
              {
                key: 'delta',
                className: 'log-row__delta mono',
                cell: (row) => (
                  <>
                    {row.before} →{' '}
                    <strong className={row.delta > 0 ? 'is-up' : 'is-down'}>{row.after}</strong>
                    <small>
                      {row.delta > 0 ? '+' : ''}
                      {row.delta}
                    </small>
                  </>
                ),
              },
              {
                key: 'reason',
                className: 'log-row__reason',
                cell: (row) => row.reason,
              },
              {
                key: 'meta',
                className: 'log-row__meta mono',
                cell: (row) => (
                  <>
                    {row.operatorName} · {formatDateTime(row.createdAt)}
                  </>
                ),
              },
            ]}
          />
        )}

        <Pagination page={page} totalPages={meta?.totalPages ?? 1} onChange={setPage} />
      </section>

      {/* portal 到 body：.page 的入场 transform 会改变 fixed 的包含块，导致弹窗偏位 */}
      {adjusting ? (
        <AdjustStockDialog
          adjusting={adjusting}
          delta={delta}
          reason={reason}
          busy={busy}
          error={adjustError}
          onDeltaChange={setDelta}
          onReasonChange={setReason}
          onSubmit={(event) => void submitAdjust(event)}
          onClose={() => setAdjusting(null)}
        />
      ) : null}
    </div>
  );
}

function AdjustStockDialog({
  adjusting,
  delta,
  reason,
  busy,
  error,
  onDeltaChange,
  onReasonChange,
  onSubmit,
  onClose,
}: {
  adjusting: AdjustState;
  delta: string;
  reason: string;
  busy: boolean;
  error: string | null;
  onDeltaChange: (value: string) => void;
  onReasonChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onClose: () => void;
}) {
  const { leaving, requestClose } = useExitClose(onClose);
  const cardRef = useModalFocus(true, requestClose, { canClose: () => !busy });

  return createPortal(
    <div
      className={`modal${leaving ? ' modal--leaving' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="库存调整"
    >
      <button type="button" className="modal__backdrop" aria-label="关闭" onClick={requestClose} />
      <form ref={cardRef} className="modal__card" onSubmit={onSubmit}>
        <h2 className="modal__title">调整库存</h2>
        <p className="modal__sub">{adjusting.label}</p>
        <p className="modal__current mono">
          当前数量 <strong>{formatNumber(adjusting.current)}</strong>
        </p>

        <label className="field">
          <span className="field__label">调整数量</span>
          <input
            className="input"
            type="number"
            step={1}
            value={delta}
            onChange={(event) => onDeltaChange(event.target.value)}
            placeholder="正数入库，负数出库"
            data-autofocus
          />
        </label>

        <label className="field">
          <span className="field__label">调整原因</span>
          <input
            className="input"
            value={reason}
            onChange={(event) => onReasonChange(event.target.value)}
            maxLength={200}
            placeholder="例如：月度盘点差异 / 供应商补货"
          />
        </label>

        {error ? (
          <p className="field__error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="modal__actions">
          <Button type="submit" loading={busy}>
            确认调整
          </Button>
          <button type="button" className="text-btn" onClick={requestClose}>
            取消
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}