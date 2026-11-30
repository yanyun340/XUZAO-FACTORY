import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, apiGetPage, apiPatch, apiPost } from '../api/client';
import type { Department, ManagedUser, PageMeta, Role } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { PlusIcon } from '../components/Icons';
import { UserDevicesDialog } from '../components/UserDevicesDialog';
import { Button, EmptyState, InlineNotice, LoadingBlock } from '../components/ui';
import { useExitClose } from '../hooks/useExitClose';
import { useModalFocus } from '../hooks/useModalFocus';
import { ROLE_LABEL } from '../lib/format';

const ROLES: Role[] = ['ADMIN', 'LOGISTICS', 'PRODUCTION', 'QC', 'PACKING'];

type ModalState =
  | { mode: 'create' }
  | { mode: 'edit'; user: ManagedUser }
  | { mode: 'password'; user: ManagedUser }
  | null;

export function UsersPage() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [modal, setModal] = useState<ModalState>(null);
  const [devicesFor, setDevicesFor] = useState<ManagedUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // 弹窗表单
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('ADMIN');
  const [departmentId, setDepartmentId] = useState('');
  const [active, setActive] = useState(true);

  const loadUsers = useCallback(async (mode: 'initial' | 'silent') => {
    try {
      const result = await apiGetPage<ManagedUser[]>('/users?page=1&pageSize=100');
      setUsers(result.data);
      setMeta(result.meta);
    } catch (caught) {
      // 静默轮询失败不打断当前页面，下一轮会重试
      if (mode === 'initial') {
        setError(caught instanceof ApiError ? caught.message : '账号列表加载失败');
      }
    } finally {
      if (mode === 'initial') setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers('initial');

    apiGetPage<Department[]>('/departments')
      .then((result) => setDepartments(result.data))
      .catch(() => {
        // 部门下拉失败不影响账号列表
      });
  }, [reloadToken, loadUsers]);

  // 别的终端尝试登录时，账号页不手动刷新也能看到「待批准 N」
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadUsers('silent');
    }, 15_000);

    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadUsers('silent');
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadUsers]);

  const reload = useCallback(() => setReloadToken((token) => token + 1), []);

  const openCreate = () => {
    setUsername('');
    setPassword('');
    setDisplayName('');
    setRole('QC');
    setDepartmentId('');
    setActive(true);
    setFormError(null);
    setModal({ mode: 'create' });
  };

  const openEdit = (target: ManagedUser) => {
    setDisplayName(target.displayName);
    setRole(target.role);
    setDepartmentId(target.department?.id ?? '');
    setActive(target.active);
    setFormError(null);
    setModal({ mode: 'edit', user: target });
  };

  const openPassword = (target: ManagedUser) => {
    setPassword('');
    setFormError(null);
    setModal({ mode: 'password', user: target });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!modal) return;

    setBusy(true);
    setFormError(null);
    try {
      if (modal.mode === 'create') {
        if (password.length < 8) {
          setFormError('密码至少 8 位');
          return;
        }
        await apiPost('/users', {
          username: username.trim(),
          password,
          displayName: displayName.trim(),
          role,
          departmentId: departmentId || null,
        });
        setNotice(`账号 ${username.trim()} 已创建`);
      } else if (modal.mode === 'edit') {
        const result = await apiPatch<{ sessionsRevoked: boolean }>(`/users/${modal.user.id}`, {
          displayName: displayName.trim(),
          role,
          departmentId: departmentId || null,
          active,
        });
        setNotice(
          result.sessionsRevoked
            ? `已保存，${modal.user.displayName} 的登录会话已全部失效`
            : `已保存 ${modal.user.displayName} 的账号信息`,
        );
      } else {
        if (password.length < 8) {
          setFormError('密码至少 8 位');
          return;
        }
        await apiPost(`/users/${modal.user.id}/password`, { password });
        setNotice(`已重置 ${modal.user.displayName} 的密码，旧会话已失效`);
      }
      setModal(null);
      reload();
    } catch (caught) {
      setFormError(caught instanceof ApiError ? caught.message : '保存失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const revokeSessions = async (target: ManagedUser) => {
    setError(null);
    try {
      const result = await apiPost<{ revoked: number }>(`/users/${target.id}/revoke-sessions`);
      setNotice(`已吊销 ${target.displayName} 的 ${result.revoked} 个会话`);
      reload();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '吊销会话失败');
    }
  };

  const toggleActive = async (target: ManagedUser) => {
    setError(null);
    try {
      const result = await apiPatch<{ sessionsRevoked: boolean }>(`/users/${target.id}`, {
        active: !target.active,
      });
      setNotice(
        target.active
          ? `已停用 ${target.displayName}，其会话已失效`
          : `已启用 ${target.displayName}${result.sessionsRevoked ? '（需重新登录）' : ''}`,
      );
      reload();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '操作失败');
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div className="page-head__copy">
          <h1 className="page-title">账号管理</h1>
        </div>
        <div className="page-head__action">
          <Button onClick={openCreate} trailing={<PlusIcon size={16} />}>
            新建账号
          </Button>
        </div>
      </header>

      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      {notice ? (
        <InlineNotice tone="info">
          <span>{notice}</span>
          <button type="button" className="notice__retry" onClick={() => setNotice(null)}>
            知道了
          </button>
        </InlineNotice>
      ) : null}

      <section className="panel" aria-busy={loading}>
        <div className="panel__head">
          <div>
            <h2 className="panel__title">全部账号</h2>
            <p className="panel__meta">{meta ? `共 ${meta.total} 个` : '读取中'}</p>
          </div>
        </div>

        {loading ? (
          <LoadingBlock lines={5} />
        ) : users.length === 0 ? (
          <EmptyState title="还没有账号" description="点击右上角新建账号。" />
        ) : (
          <>
            <p className="data-table__hint">左右滑动查看全部列 ›</p>
            <div className="user-table">
            <div className="user-table__head" aria-hidden>
              <span>姓名 / 用户名</span>
              <span>角色</span>
              <span>部门</span>
              <span>状态</span>
              <span>受控设备</span>
              <span>会话</span>
              <span>操作</span>
            </div>

            {users.map((item) => {
              const isSelf = item.id === currentUser?.id;
              return (
                <div className="user-row" key={item.id}>
                  <span className="user-row__name">
                    <strong>
                      {item.displayName}
                      {isSelf ? <em className="user-row__self">本人</em> : null}
                    </strong>
                    <small className="mono">{item.username}</small>
                  </span>
                  <span>
                    <span className={`role-pill role-pill--${item.role.toLowerCase()}`}>
                      {ROLE_LABEL[item.role]}
                    </span>
                  </span>
                  <span className="user-row__dept">{item.department?.name ?? '—'}</span>
                  <span>
                    <span className={`user-row__state${item.active ? ' is-on' : ' is-off'}`}>
                      {item.active ? '启用' : '停用'}
                    </span>
                  </span>
                  <span className="user-row__devices">
                    <span className="user-row__devices-text">
                      {item.deviceBindingMode === 'ENFORCED'
                        ? `已启用（${item.activeDevices} 台）`
                        : '关闭'}
                    </span>
                    {item.pendingDevices > 0 ? (
                      <span
                        className="device-pending-pill"
                        title={`${item.pendingDevices} 台设备等待批准`}
                      >
                        待批准 {item.pendingDevices}
                      </span>
                    ) : null}
                  </span>
                  <span className="user-row__sessions mono">{item.activeSessions}</span>
                  <span className="user-row__actions">
                    <button type="button" className="text-btn" onClick={() => setDevicesFor(item)}>
                      设备
                    </button>
                    <button type="button" className="text-btn" onClick={() => openEdit(item)}>
                      编辑
                    </button>
                    <button type="button" className="text-btn" onClick={() => openPassword(item)}>
                      密码
                    </button>
                    <button
                      type="button"
                      className="text-btn text-btn--danger"
                      onClick={() => void revokeSessions(item)}
                      disabled={item.activeSessions === 0}
                    >
                      吊销
                    </button>
                    <button
                      type="button"
                      className={`text-btn${item.active ? ' text-btn--danger' : ''}`}
                      onClick={() => void toggleActive(item)}
                      disabled={isSelf}
                    >
                      {item.active ? '停用' : '启用'}
                    </button>
                  </span>
                </div>
              );
            })}
            </div>
          </>
        )}
      </section>

      <p className="role-note">
        建号时间最早的一批来自演示种子数据；账号信息只在本机数据库，不包含任何真实员工资料。
      </p>

      {modal ? (
        <UserFormDialog
          modal={modal}
          currentUserId={currentUser?.id}
          departments={departments}
          username={username}
          displayName={displayName}
          role={role}
          departmentId={departmentId}
          password={password}
          active={active}
          busy={busy}
          formError={formError}
          onUsernameChange={setUsername}
          onDisplayNameChange={setDisplayName}
          onRoleChange={setRole}
          onDepartmentChange={setDepartmentId}
          onPasswordChange={setPassword}
          onActiveChange={setActive}
          onSubmit={(event) => void submit(event)}
          onClose={() => setModal(null)}
        />
      ) : null}

      {devicesFor ? (
        <UserDevicesDialog
          key={devicesFor.id}
          user={users.find((item) => item.id === devicesFor.id) ?? devicesFor}
          onClose={() => setDevicesFor(null)}
          onChanged={reload}
        />
      ) : null}
    </div>
  );
}

function UserFormDialog({
  modal,
  currentUserId,
  departments,
  username,
  displayName,
  role,
  departmentId,
  password,
  active,
  busy,
  formError,
  onUsernameChange,
  onDisplayNameChange,
  onRoleChange,
  onDepartmentChange,
  onPasswordChange,
  onActiveChange,
  onSubmit,
  onClose,
}: {
  modal: Exclude<ModalState, null>;
  currentUserId?: string;
  departments: Department[];
  username: string;
  displayName: string;
  role: Role;
  departmentId: string;
  password: string;
  active: boolean;
  busy: boolean;
  formError: string | null;
  onUsernameChange: (value: string) => void;
  onDisplayNameChange: (value: string) => void;
  onRoleChange: (value: Role) => void;
  onDepartmentChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onActiveChange: (value: boolean) => void;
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
      aria-label="账号"
    >
      <button type="button" className="modal__backdrop" aria-label="关闭" onClick={requestClose} />
      <form ref={cardRef} className="modal__card" onSubmit={onSubmit}>
        <h2 className="modal__title">
          {modal.mode === 'create'
            ? '新建账号'
            : modal.mode === 'edit'
              ? modal.user.displayName
              : `重置 ${modal.user.displayName} 的密码`}
        </h2>
        <p className="modal__sub">
          {modal.mode === 'password'
            ? '重置后旧密码立即失效，该账号的所有登录会话也会被吊销。'
            : '角色决定能看到什么、能提交什么，服务端会再次校验。'}
        </p>

        {modal.mode === 'create' ? (
          <>
            <label className="field">
              <span className="field__label">用户名</span>
              <input
                className="input"
                value={username}
                onChange={(event) => onUsernameChange(event.target.value)}
                maxLength={30}
                placeholder="字母、数字、下划线"
                data-autofocus
                required
              />
            </label>
            <label className="field">
              <span className="field__label">显示名称</span>
              <input
                className="input"
                value={displayName}
                onChange={(event) => onDisplayNameChange(event.target.value)}
                maxLength={50}
                required
              />
            </label>
          </>
        ) : null}

        {modal.mode === 'edit' ? (
          <label className="field">
            <span className="field__label">显示名称</span>
            <input
              className="input"
              value={displayName}
              onChange={(event) => onDisplayNameChange(event.target.value)}
              maxLength={50}
              required
            />
          </label>
        ) : null}

        {modal.mode !== 'password' ? (
          <>
            <label className="field">
              <span className="field__label">角色</span>
              <select
                className="input input--select"
                value={role}
                onChange={(event) => onRoleChange(event.target.value as Role)}
              >
                {ROLES.map((value) => (
                  <option key={value} value={value}>
                    {ROLE_LABEL[value]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span className="field__label">部门</span>
              <select
                className="input input--select"
                value={departmentId}
                onChange={(event) => onDepartmentChange(event.target.value)}
              >
                <option value="">不归属部门</option>
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}

        {modal.mode === 'create' || modal.mode === 'password' ? (
          <label className="field">
            <span className="field__label">密码</span>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
              minLength={8}
              maxLength={200}
              placeholder="至少 8 位"
              autoComplete="new-password"
              required
            />
          </label>
        ) : null}

        {modal.mode === 'edit' ? (
          <label className="check-field">
            <input
              type="checkbox"
              checked={active}
              onChange={(event) => onActiveChange(event.target.checked)}
              disabled={modal.user.id === currentUserId}
            />
            <span>账号启用（取消勾选会立即使其会话失效）</span>
          </label>
        ) : null}

        {formError ? (
          <p className="field__error" role="alert">
            {formError}
          </p>
        ) : null}

        <div className="modal__actions">
          <Button type="submit" loading={busy}>
            {modal.mode === 'create' ? '创建' : modal.mode === 'edit' ? '保存' : '重置密码'}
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