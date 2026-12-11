import React, { useState } from 'react';
import { KeyRound, Lock, LogIn, ShieldCheck, X } from 'lucide-react';
import type { UserAccount } from '@nch/shared';
import { api } from '../lib/api';

interface AuthModalProps {
  mode: 'login' | 'change_password';
  defaultAdminActive: boolean;
  onSuccessLogin: (user: UserAccount) => void;
  onSuccessPasswordChange: () => void;
  onClose: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  mode,
  defaultAdminActive,
  onSuccessLogin,
  onSuccessPasswordChange,
  onClose,
}) => {
  const [username, setUsername] = useState(defaultAdminActive ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    if (newPassword.trim().length < 6) {
      setError('Mật khẩu mới cần tối thiểu 6 ký tự.');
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

  return (
    <div id="auth-modal" className="modal-backdrop" onClick={onClose}>
      {mode === 'login' ? (
        <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleLogin}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 17, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={18} color="#0f766e" />
              Đăng nhập Quản trị / Biên tập viên
            </h3>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>

          <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
            Đăng nhập bằng tài khoản được cấp để quản lý người dùng, cấp quyền <strong>Biên tập viên Từ điển</strong>, bổ sung thuật ngữ Y khoa hoặc cấu hình API Key máy chủ.
          </p>

          {defaultAdminActive && (
            <div className="notice-banner notice-banner--warning" style={{ fontSize: 12.5 }}>
              <span>
                <strong>Thiết lập lần đầu:</strong> Tài khoản Quản trị mặc định là{' '}
                <code>admin</code> / <code>Admin@NCH2026</code>. Hãy đổi mật khẩu ngay sau khi đăng nhập.
              </span>
            </div>
          )}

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
              placeholder="VD: admin hoặc bs.lan"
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
              required
            />
          </div>
          <div className="field">
            <label>Mật khẩu mới (tối thiểu 6 ký tự)</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={6}
              required
            />
          </div>
          <div className="field">
            <label>Nhập lại mật khẩu mới</label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={6}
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
