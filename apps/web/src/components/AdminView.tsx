import React, { useEffect, useState } from 'react';
import {
  Check,
  KeyRound,
  Lock,
  Shield,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  LANGUAGES,
  MIN_ADMIN_PASSWORD_LENGTH,
  MIN_USER_PASSWORD_LENGTH,
  validatePasswordPolicy,
  type AppSettings,
  type GlossaryContribution,
  type UserAccount,
  type UserRole,
} from '@nch/shared';
import { api } from '../lib/api';
import { ApiKeyPoolPanel } from './ApiKeyPoolPanel';

interface AdminViewProps {
  currentUser: UserAccount;
  settings: AppSettings | null;
  onSettingsUpdated: (next: AppSettings) => void;
  onGlossaryChanged: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Quản trị viên',
  editor: 'Biên tập viên Từ điển',
  viewer: 'Thành viên',
};

export const AdminView: React.FC<AdminViewProps> = ({
  currentUser,
  settings,
  onSettingsUpdated,
  onGlossaryChanged,
}) => {
  const [adminTab, setAdminTab] = useState<'users' | 'api_keys'>('users');
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [contributions, setContributions] = useState<GlossaryContribution[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // Create user form
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newDepartment, setNewDepartment] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('editor');
  const [newPassword, setNewPassword] = useState('');
  const [creating, setCreating] = useState(false);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<UserAccount | null>(null);
  const [resetPasswordDraft, setResetPasswordDraft] = useState('');

  const loadAll = async () => {
    setLoading(true);
    try {
      const [userList, contribList] = await Promise.all([
        api.adminListUsers(),
        api.listContributions(),
      ]);
      setUsers(userList);
      setContributions(contribList);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không tải được dữ liệu quản trị.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const pwCheck = validatePasswordPolicy(newPassword, {
      role: newRole,
      username: newUsername,
    });
    if (!pwCheck.ok) {
      setBanner({ type: 'error', text: pwCheck.error ?? 'Mật khẩu chưa đạt yêu cầu bảo mật.' });
      return;
    }
    setCreating(true);
    setBanner(null);
    try {
      const created = await api.adminCreateUser({
        username: newUsername,
        displayName: newDisplayName,
        department: newDepartment,
        role: newRole,
        password: newPassword,
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewDepartment('');
      setNewPassword('');
      setNewRole('editor');
      setBanner({
        type: 'info',
        text: `Đã tạo tài khoản "${created.displayName}" (@${created.username}) với quyền ${ROLE_LABELS[created.role]}. Tài khoản này mặc định dùng được bộ API Quản trị mà không thấy Key.`,
      });
      void loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không tạo được tài khoản.',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleChangeRole = async (user: UserAccount, nextRole: UserRole) => {
    setBanner(null);
    try {
      await api.adminUpdateUser(user.id, { role: nextRole });
      setBanner({
        type: 'info',
        text: `Đã cập nhật quyền của "${user.displayName}" thành ${ROLE_LABELS[nextRole]}.`,
      });
      void loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không đổi được quyền.',
      });
    }
  };

  const handleToggleActive = async (user: UserAccount) => {
    setBanner(null);
    try {
      await api.adminUpdateUser(user.id, { isActive: !user.isActive });
      setBanner({
        type: 'info',
        text: user.isActive
          ? `Đã khóa tài khoản "${user.displayName}".`
          : `Đã mở khóa tài khoản "${user.displayName}".`,
      });
      void loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không cập nhật được trạng thái.',
      });
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    const pwCheck = validatePasswordPolicy(resetPasswordDraft, {
      role: resetTarget.role,
      username: resetTarget.username,
    });
    if (!pwCheck.ok) {
      setBanner({ type: 'error', text: pwCheck.error ?? 'Mật khẩu đặt lại chưa đạt yêu cầu bảo mật.' });
      return;
    }
    try {
      await api.adminUpdateUser(resetTarget.id, { newPassword: resetPasswordDraft.trim() });
      setBanner({
        type: 'info',
        text: `Đã đặt lại mật khẩu cho "${resetTarget.displayName}" (@${resetTarget.username}).`,
      });
      setResetTarget(null);
      setResetPasswordDraft('');
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không đặt lại được mật khẩu.',
      });
    }
  };

  const handleDeleteUser = async (user: UserAccount) => {
    if (!window.confirm(`Xóa vĩnh viễn tài khoản "${user.displayName}" (@${user.username})?`)) {
      return;
    }
    try {
      await api.adminDeleteUser(user.id);
      setBanner({ type: 'info', text: `Đã xóa tài khoản "${user.displayName}".` });
      void loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không xóa được tài khoản.',
      });
    }
  };

  const handleApproveContribution = async (c: GlossaryContribution) => {
    try {
      await api.approveContribution(c.id);
      setBanner({
        type: 'info',
        text: `Đã phê duyệt và nạp "${c.sourceTerm} → ${c.vietnameseTerm}" vào Bộ Từ điển Y khoa!`,
      });
      onGlossaryChanged();
      void loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Lỗi phê duyệt thuật ngữ.',
      });
    }
  };

  const handleRejectContribution = async (c: GlossaryContribution) => {
    const reason = window.prompt('Lý do từ chối (có thể để trống):') ?? '';
    try {
      await api.rejectContribution(c.id, reason);
      setBanner({ type: 'info', text: `Đã từ chối đề xuất "${c.sourceTerm}".` });
      void loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Lỗi từ chối đề xuất.',
      });
    }
  };

  const adminCount = users.filter((u) => u.role === 'admin' && u.isActive).length;
  const editorCount = users.filter((u) => u.role === 'editor' && u.isActive).length;
  const pendingContribs = contributions.filter((c) => c.status === 'pending');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Admin Section Switcher: Accounts vs 2-Section API Pools */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          id="admin-subtab-users"
          type="button"
          className={`btn ${adminTab === 'users' ? 'btn--primary' : ''}`}
          onClick={() => setAdminTab('users')}
        >
          <Users size={15} /> Tài khoản & Phân quyền ({users.length})
        </button>
        <button
          id="admin-subtab-api-keys"
          type="button"
          className={`btn ${adminTab === 'api_keys' ? 'btn--primary' : ''}`}
          onClick={() => setAdminTab('api_keys')}
        >
          <KeyRound size={15} /> Kho API Key (1. API Quản trị · 2. API User bổ sung)
        </button>
      </div>

      {adminTab === 'api_keys' ? (
        <ApiKeyPoolPanel
          currentUser={currentUser}
          settings={settings}
          onOpenLogin={() => undefined}
          onSettingsUpdated={onSettingsUpdated}
        />
      ) : (
        <>
          {/* Overview Stat Cards */}
          <div className="admin-stat-grid">
            <div className="admin-stat-card">
              <span className="admin-stat-label">Tổng tài khoản</span>
              <strong className="admin-stat-value">{users.length}</strong>
            </div>
            <div className="admin-stat-card">
              <span className="admin-stat-label">Quản trị viên</span>
              <strong className="admin-stat-value" style={{ color: 'var(--teal-700)' }}>{adminCount}</strong>
            </div>
            <div className="admin-stat-card">
              <span className="admin-stat-label">Biên tập viên Từ điển</span>
              <strong className="admin-stat-value" style={{ color: 'var(--blue-700)' }}>{editorCount}</strong>
            </div>
            <div className="admin-stat-card">
              <span className="admin-stat-label">Đề xuất Từ điển chờ duyệt</span>
              <strong className="admin-stat-value" style={{ color: pendingContribs.length > 0 ? '#b45309' : 'var(--ink-primary)' }}>
                {pendingContribs.length}
              </strong>
            </div>
          </div>

          {banner && (
            <div className={`notice-banner ${banner.type === 'error' ? 'notice-banner--error' : ''}`}>
              <span>{banner.text}</span>
              <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} onClick={() => setBanner(null)}>
                <X size={14} />
              </button>
            </div>
          )}

          {/* User Creation & RBAC Role Assignment */}
          <div className="page-card">
            <div className="page-header">
              <div>
                <h2 className="page-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <Users size={20} color="#0f766e" />
                  Quản lý Tài khoản & Cấp quyền Biên tập viên
                </h2>
                <p className="page-desc">
                  Tạo tài khoản đăng nhập cho bác sĩ / thư ký khoa học. Khi đăng nhập, user sẽ{' '}
                  <strong>mặc định dùng được bộ API Quản trị mặc định mà không xem được Key</strong>{' '}
                  (hoặc tự thêm API User bổ sung riêng).
                </p>
              </div>
            </div>

            <form
              onSubmit={handleCreateUser}
              style={{
            padding: 16,
            borderRadius: 12,
            background: 'var(--bg-subtle)',
            border: '1px solid var(--border-subtle)',
            marginBottom: 16,
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
            <UserPlus size={15} color="#0f766e" />
            Tạo tài khoản & cấp quyền nhanh
          </div>
          <div className="form-grid">
            <div className="field">
              <label>Tên đăng nhập *</label>
              <input
                id="admin-new-username"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="VD: bs.nguyenvana"
                required
              />
            </div>
            <div className="field">
              <label>Họ tên / Chức danh *</label>
              <input
                id="admin-new-displayname"
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="VD: BS. Nguyễn Văn A"
                required
              />
            </div>
            <div className="field">
              <label>Khoa / Phòng</label>
              <input
                value={newDepartment}
                onChange={(e) => setNewDepartment(e.target.value)}
                placeholder="VD: Khoa Hồi sức Nhi (PICU)"
              />
            </div>
            <div className="field">
              <label>Phân quyền *</label>
              <select
                id="admin-new-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
              >
                <option value="editor">Biên tập viên Từ điển (Được đóng góp & sửa từ điển)</option>
                <option value="admin">Quản trị viên (Toàn quyền hệ thống)</option>
                <option value="viewer">Thành viên (Chỉ sử dụng & gửi đề xuất)</option>
              </select>
            </div>
            <div className="field">
              <label>
                Mật khẩu khởi tạo * (
                {newRole === 'admin'
                  ? `≥ ${MIN_ADMIN_PASSWORD_LENGTH} ký tự, HOA + thường + số`
                  : `≥ ${MIN_USER_PASSWORD_LENGTH} ký tự, chữ + số`}
                )
              </label>
              <input
                id="admin-new-password"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={
                  newRole === 'admin'
                    ? `Tối thiểu ${MIN_ADMIN_PASSWORD_LENGTH} ký tự (HOA, thường, số)`
                    : `Tối thiểu ${MIN_USER_PASSWORD_LENGTH} ký tự (chữ và số)`
                }
                minLength={
                  newRole === 'admin' ? MIN_ADMIN_PASSWORD_LENGTH : MIN_USER_PASSWORD_LENGTH
                }
                required
              />
            </div>
            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <button
                id="btn-admin-create-user"
                type="submit"
                className="btn btn--primary"
                disabled={creating}
              >
                <UserPlus size={15} />
                {creating ? 'Đang tạo...' : 'Tạo tài khoản'}
              </button>
            </div>
          </div>
        </form>

        <div style={{ overflowX: 'auto', border: '1px solid var(--border-subtle)', borderRadius: 12 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Tài khoản</th>
                <th>Họ tên & Khoa phòng</th>
                <th>Quyền hạn (Đổi nhanh)</th>
                <th>Trạng thái</th>
                <th>Đăng nhập gần nhất</th>
                <th style={{ width: 136 }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 24, color: 'var(--ink-muted)' }}>
                    Đang tải danh sách tài khoản...
                  </td>
                </tr>
              ) : (
                users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  return (
                    <tr key={u.id}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                        @{u.username}
                        {isSelf && <span className="term-chip" style={{ marginLeft: 6 }}>Bạn</span>}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{u.displayName}</div>
                        {u.department && (
                          <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{u.department}</div>
                        )}
                      </td>
                      <td>
                        <select
                          aria-label={`Quyền của ${u.username}`}
                          value={u.role}
                          onChange={(e) => void handleChangeRole(u, e.target.value as UserRole)}
                          style={{
                            padding: '6px 9px',
                            borderRadius: 8,
                            border: '1px solid var(--border-strong)',
                            fontSize: 13,
                            fontWeight: 600,
                          }}
                        >
                          <option value="admin">Quản trị viên</option>
                          <option value="editor">Biên tập viên Từ điển</option>
                          <option value="viewer">Thành viên</option>
                        </select>
                      </td>
                      <td>
                        <span className={`role-badge ${u.isActive ? 'role-badge--admin' : 'role-badge--locked'}`}>
                          {u.isActive ? 'Đang hoạt động' : 'Đã khóa'}
                        </span>
                      </td>
                      <td style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                        {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('vi-VN') : 'Chưa đăng nhập'}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 30, height: 30 }}
                            title="Đặt lại mật khẩu"
                            onClick={() => {
                              setResetTarget(u);
                              setResetPasswordDraft('');
                            }}
                          >
                            <KeyRound size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 30, height: 30 }}
                            title={u.isActive ? 'Khóa tài khoản' : 'Mở khóa tài khoản'}
                            disabled={isSelf}
                            onClick={() => void handleToggleActive(u)}
                          >
                            {u.isActive ? <Lock size={13} /> : <Unlock size={13} />}
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 30, height: 30 }}
                            title="Xóa tài khoản"
                            disabled={isSelf}
                            onClick={() => void handleDeleteUser(u)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dictionary Contribution Approval Queue */}
      <div className="page-card">
        <div className="page-header" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="page-title" style={{ fontSize: 17, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Shield size={17} color="#0f766e" />
              Đề xuất Đóng góp Từ điển Y khoa ({pendingContribs.length} chờ duyệt)
            </h3>
            <p className="page-desc">
              Các bác sĩ chưa có quyền Biên tập viên vẫn có thể gửi đề xuất thuật ngữ mới tại đây để Quản trị viên hoặc Biên tập viên duyệt nạp vào kho chung.
            </p>
          </div>
        </div>

        <div style={{ overflowX: 'auto', border: '1px solid var(--border-subtle)', borderRadius: 12 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: 68 }}>Ngôn ngữ</th>
                <th>Thuật ngữ gốc</th>
                <th>Bản dịch đề xuất</th>
                <th>Chuyên khoa & Ghi chú</th>
                <th>Người đề xuất</th>
                <th>Trạng thái / Duyệt</th>
              </tr>
            </thead>
            <tbody>
              {contributions.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 26, color: 'var(--ink-muted)' }}>
                    Chưa có đề xuất đóng góp thuật ngữ nào.
                  </td>
                </tr>
              ) : (
                contributions.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <span className="term-chip">{LANGUAGES[c.language].shortCode}</span>
                    </td>
                    <td style={{ fontWeight: 600 }}>
                      {c.sourceTerm}
                      {c.abbreviation && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>({c.abbreviation})</div>
                      )}
                    </td>
                    <td style={{ fontWeight: 600, color: 'var(--teal-900)' }}>{c.vietnameseTerm}</td>
                    <td style={{ fontSize: 12.5 }}>
                      <div>{c.categoryName || c.categoryId}</div>
                      {c.notes && <div style={{ color: 'var(--ink-muted)' }}>{c.notes}</div>}
                    </td>
                    <td style={{ fontSize: 12.5 }}>
                      <strong>{c.submittedByName}</strong>
                      <div style={{ color: 'var(--ink-muted)', fontSize: 11.5 }}>
                        {new Date(c.createdAt).toLocaleString('vi-VN')}
                      </div>
                    </td>
                    <td>
                      {c.status === 'pending' ? (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            onClick={() => void handleApproveContribution(c)}
                          >
                            <Check size={13} /> Duyệt
                          </button>
                          <button
                            type="button"
                            className="btn btn--danger btn--sm"
                            onClick={() => void handleRejectContribution(c)}
                          >
                            <X size={13} /> Từ chối
                          </button>
                        </div>
                      ) : (
                        <div style={{ fontSize: 12 }}>
                          <span
                            className={`role-badge ${
                              c.status === 'approved' ? 'role-badge--admin' : 'role-badge--locked'
                            }`}
                          >
                            {c.status === 'approved' ? 'Đã duyệt nạp' : 'Đã từ chối'}
                          </span>
                          {c.reviewedByName && (
                            <div style={{ color: 'var(--ink-muted)', marginTop: 3 }}>
                              bởi {c.reviewedByName}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {resetTarget && (
        <div className="modal-backdrop" onClick={() => setResetTarget(null)}>
          <form
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleResetPassword}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                Đặt lại mật khẩu cho @{resetTarget.username}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setResetTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="field">
              <label>
                Mật khẩu mới (
                {resetTarget.role === 'admin'
                  ? `tối thiểu ${MIN_ADMIN_PASSWORD_LENGTH} ký tự gồm HOA, thường, số`
                  : `tối thiểu ${MIN_USER_PASSWORD_LENGTH} ký tự gồm chữ và số`}
                )
              </label>
              <input
                type="password"
                value={resetPasswordDraft}
                onChange={(e) => setResetPasswordDraft(e.target.value)}
                minLength={
                  resetTarget.role === 'admin'
                    ? MIN_ADMIN_PASSWORD_LENGTH
                    : MIN_USER_PASSWORD_LENGTH
                }
                required
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setResetTarget(null)}>
                Hủy
              </button>
              <button type="submit" className="btn btn--primary">
                Xác nhận đặt lại
              </button>
            </div>
          </form>
        </div>
      )}
        </>
      )}
    </div>
  );
};
