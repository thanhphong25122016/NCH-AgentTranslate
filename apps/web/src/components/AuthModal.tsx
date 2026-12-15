import React, { useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogIn,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  MIN_ADMIN_PASSWORD_LENGTH,
  MIN_USER_PASSWORD_LENGTH,
  validatePasswordPolicy,
  type UserAccount,
  type UserRole,
} from '@nch/shared';
import { api } from '../lib/api';

interface AuthModalProps {
  mode: 'setup_admin' | 'login' | 'change_password';
  needsAdminSetup: boolean;
  currentUserRole?: UserRole;
  onSuccessLogin: (user: UserAccount) => void;
  onSuccessPasswordChange: () => void;
  onClose: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  mode,
  needsAdminSetup,
  currentUserRole,
  onSuccessLogin,
  onSuccessPasswordChange,
  onClose,
}) => {
  const effectiveMode = mode === 'login' && needsAdminSetup ? 'setup_admin' : mode;

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [department, setDepartment] = useState('');
  const [password, setPassword] = useState('');
  const [confirmSetupPassword, setConfirmSetupPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isChangeAdmin = currentUserRole === 'admin';
  const minChangeLen = isChangeAdmin ? MIN_ADMIN_PASSWORD_LENGTH : MIN_USER_PASSWORD_LENGTH;

  const handleSetupAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanUser = username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(cleanUser)) {
      setError('Tên đăng nhập chỉ gồm chữ thường, số, dấu chấm hoặc gạch ngang (3–32 ký tự).');
      return;
    }

    const pwCheck = validatePasswordPolicy(password, { role: 'admin', username: cleanUser });
    if (!pwCheck.ok) {
      setError(pwCheck.error ?? 'Mật khẩu chưa đạt yêu cầu bảo mật.');
      return;
    }

    if (password !== confirmSetupPassword) {
      setError('Xác nhận mật khẩu không khớp.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.setupInitialAdmin({
        username: cleanUser,
        displayName: displayName.trim() || 'Quản trị viên Hệ thống',
        department: department.trim() || 'Ban Quản trị NCH',
        password,
      });
      onSuccessLogin(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không khởi tạo được tài khoản Quản trị.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.login(username, password);
      onSuccessLogin(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đăng nhập thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const pwCheck = validatePasswordPolicy(newPassword, { role: currentUserRole });
    if (!pwCheck.ok) {
      setError(pwCheck.error ?? 'Mật khẩu mới chưa đạt yêu cầu bảo mật.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Xác nhận mật khẩu mới không khớp.');
      return;
    }
    setSubmitting(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      onSuccessPasswordChange();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không đổi được mật khẩu.');
    } finally {
      setSubmitting(false);
    }
  };

  const hasMinAdminLen = password.trim().length >= MIN_ADMIN_PASSWORD_LENGTH;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /\d/.test(password);

  return (
    <div id="auth-modal" className="modal-backdrop" onClick={onClose}>
      {effectiveMode === 'setup_admin' ? (
        <form
          className="modal-card"
          onClick={(e) => e.stopPropagation()}
          onSubmit={handleSetupAdmin}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 17, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={18} color="#0f766e" />
              Khởi tạo Tài khoản Quản trị Lần đầu
            </h3>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>

          <div className="notice-banner" style={{ fontSize: 12.5, margin: 0 }}>
            <span>
              <strong>Bảo mật khởi tạo lần đầu:</strong> Hệ thống không sử dụng mật khẩu mặc định
              công khai. Hãy tự đặt <strong>Tên đăng nhập</strong> và{' '}
              <strong>Mật khẩu mạnh riêng</strong> cho tài khoản Quản trị cao nhất.
            </span>
          </div>

          {error && (
            <div className="notice-banner notice-banner--error" style={{ fontSize: 12.5, margin: 0 }}>
              <span>{error}</span>
            </div>
          )}

          <div className="field">
            <label htmlFor="setup-admin-username">Tên đăng nhập Quản trị *</label>
            <input
              id="setup-admin-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="VD: admin hoặc quantri.nch"
              autoComplete="username"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="setup-admin-displayname">Họ tên / Chức danh hiển thị</label>
            <input
              id="setup-admin-displayname"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="VD: Quản trị viên Hệ thống"
            />
          </div>

          <div className="field">
            <label htmlFor="setup-admin-department">Đơn vị / Khoa phòng (tùy chọn)</label>
            <input
              id="setup-admin-department"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              placeholder="VD: Phòng CNTT / Ban Quản trị"
            />
          </div>

          <div className="field">
            <label htmlFor="setup-admin-password">
              Mật khẩu mạnh (tối thiểu {MIN_ADMIN_PASSWORD_LENGTH} ký tự) *
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                id="setup-admin-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Gồm chữ HOA, chữ thường và chữ số..."
                autoComplete="new-password"
                minLength={MIN_ADMIN_PASSWORD_LENGTH}
                required
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => setShowPassword((v) => !v)}
                title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
              >
                {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                fontSize: 11.5,
                marginTop: 4,
                color: 'var(--ink-muted)',
              }}
            >
              <span style={{ color: hasMinAdminLen ? '#0f766e' : undefined, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <CheckCircle2 size={12} /> ≥ {MIN_ADMIN_PASSWORD_LENGTH} ký tự
              </span>
              <span style={{ color: hasUpper ? '#0f766e' : undefined, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <CheckCircle2 size={12} /> Chữ HOA
              </span>
              <span style={{ color: hasLower ? '#0f766e' : undefined, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <CheckCircle2 size={12} /> Chữ thường
              </span>
              <span style={{ color: hasDigit ? '#0f766e' : undefined, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <CheckCircle2 size={12} /> Chữ số
              </span>
            </div>
          </div>

          <div className="field">
            <label htmlFor="setup-admin-confirm">Xác nhận mật khẩu *</label>
            <input
              id="setup-admin-confirm"
              type={showPassword ? 'text' : 'password'}
              value={confirmSetupPassword}
              onChange={(e) => setConfirmSetupPassword(e.target.value)}
              placeholder="Nhập lại mật khẩu..."
              autoComplete="new-password"
              minLength={MIN_ADMIN_PASSWORD_LENGTH}
              required
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Để sau
            </button>
            <button
              id="btn-submit-setup-admin"
              type="submit"
              className="btn btn--primary"
              disabled={submitting}
            >
              <UserPlus size={15} />
              {submitting ? 'Đang khởi tạo...' : 'Khởi tạo Quản trị & Đăng nhập'}
            </button>
          </div>
        </form>
      ) : effectiveMode === 'login' ? (
        <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleLogin}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 17, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={18} color="#0f766e" />
              Đăng nhập Hệ thống
            </h3>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>

          <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
            Đăng nhập bằng tài khoản do Quản trị viên cấp để phiên dịch AI, quản lý{' '}
            <strong>Từ điển Y khoa</strong> hoặc quản trị hệ thống.
          </p>

          {error && (
            <div className="notice-banner notice-banner--error" style={{ fontSize: 12.5 }}>
              <span>{error}</span>
            </div>
          )}

          <div className="field">
            <label htmlFor="login-username">Tên đăng nhập</label>
            <input
              id="login-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Nhập tên đăng nhập..."
              autoComplete="username"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Mật khẩu</label>
            <input
              id="login-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Nhập mật khẩu..."
              autoComplete="current-password"
              required
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Hủy
            </button>
            <button
              id="btn-submit-login"
              type="submit"
              className="btn btn--primary"
              disabled={submitting}
            >
              <LogIn size={15} />
              {submitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
            </button>
          </div>
        </form>
      ) : (
        <form
          className="modal-card"
          onClick={(e) => e.stopPropagation()}
          onSubmit={handleChangePassword}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 17, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <KeyRound size={18} color="#0f766e" />
              Đổi mật khẩu tài khoản
            </h3>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>

          {error && (
            <div className="notice-banner notice-banner--error" style={{ fontSize: 12.5 }}>
              <span>{error}</span>
            </div>
          )}

          <div className="field">
            <label>Mật khẩu hiện tại</label>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          <div className="field">
            <label>
              Mật khẩu mới (
              {isChangeAdmin
                ? `tối thiểu ${MIN_ADMIN_PASSWORD_LENGTH} ký tự gồm chữ HOA, chữ thường và số`
                : `tối thiểu ${MIN_USER_PASSWORD_LENGTH} ký tự gồm chữ cái và số`}
              )
            </label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              minLength={minChangeLen}
              required
            />
          </div>
          <div className="field">
            <label>Nhập lại mật khẩu mới</label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              minLength={minChangeLen}
              required
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Hủy
            </button>
            <button type="submit" className="btn btn--primary" disabled={submitting}>
              <Lock size={15} />
              {submitting ? 'Đang cập nhật...' : 'Cập nhật mật khẩu'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
