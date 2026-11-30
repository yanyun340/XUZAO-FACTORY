import { useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, apiPost } from '../api/client';
import type { ExceptionCategory } from '../api/types';
import { useModalFocus } from '../hooks/useModalFocus';
import { useExitClose } from '../hooks/useExitClose';
import { EXCEPTION_CATEGORY_LABEL } from '../lib/format';
import { AlertIcon } from './Icons';
import { announce } from './LiveAnnouncer';
import { Button } from './ui';

/** 平板端也能用：任何已登录角色都可以对当前订单（或生产任务）上报现场异常。 */
export function ReportException({
  orderId,
  productionOrderId = null,
  productionLabel = null,
}: {
  orderId: string;
  productionOrderId?: string | null;
  productionLabel?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<ExceptionCategory>('OTHER');
  const [linkProduction, setLinkProduction] = useState(Boolean(productionOrderId));
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const { leaving, requestClose } = useExitClose(() => setOpen(false));
  const cardRef = useModalFocus(open, requestClose, { canClose: () => !busy });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (description.trim().length < 4) {
      setError('请至少描述 4 个字，方便管理员判断');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await apiPost('/exceptions', {
        orderId,
        ...(productionOrderId && linkProduction ? { productionOrderId } : {}),
        category,
        description: description.trim(),
      });
      setDescription('');
      setDone(true);
      requestClose();
      announce('异常已上报');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '上报失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="exception-trigger"
        onClick={() => {
          setDone(false);
          setLinkProduction(Boolean(productionOrderId));
          setOpen(true);
        }}
      >
        <AlertIcon size={15} />
        上报异常
      </button>

      {done ? <p className="role-note">异常已上报，管理员会在异常列表看到。</p> : null}

      {open
        ? createPortal(
            // portal 到 body：页面入场动画的 transform 会让 fixed 弹窗偏位
            <div
              className={`modal${leaving ? ' modal--leaving' : ''}`}
              role="dialog"
              aria-modal="true"
              aria-label="上报异常"
            >
          <button
            type="button"
            className="modal__backdrop"
            aria-label="关闭"
            onClick={requestClose}
          />
          <form ref={cardRef} className="modal__card" onSubmit={(event) => void submit(event)}>
            <h2 className="modal__title">上报异常</h2>
            
            <label className="field">
              <span className="field__label">异常分类</span>
              <select
                className="input input--select"
                value={category}
                onChange={(event) => setCategory(event.target.value as ExceptionCategory)}
              >
                {Object.entries(EXCEPTION_CATEGORY_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            {productionOrderId ? (
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={linkProduction}
                  onChange={(event) => setLinkProduction(event.target.checked)}
                />
                <span>
                  关联当前生产任务{productionLabel ? `（${productionLabel}）` : ''}
                  ，便于管理员下发品控复核
                </span>
              </label>
            ) : null}

            <label className="field">
              <span className="field__label">异常描述</span>
              <textarea
                className="input input--textarea"
                rows={5}
                maxLength={500}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="例如：3 号机台配件尺寸偏差，无法装配，已暂停该批次"
                data-autofocus
              />
            </label>

            {error ? (
              <p className="field__error" role="alert">
                {error}
              </p>
            ) : null}

            <div className="modal__actions">
              <Button type="submit" loading={busy}>
                提交上报
              </Button>
              <button type="button" className="text-btn" onClick={requestClose}>
                取消
              </button>
            </div>
          </form>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}