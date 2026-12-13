import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  type AIProviderId,
  type ApiKeyPoolOverview,
  type ApiKeyScope,
  type AppSettings,
  type ManagedApiKey,
  type UserAccount,
} from '@nch/shared';
import { api, getRuntimeMode } from '../lib/api';

const PROVIDER_ORDER: AIProviderId[] = ['gemini', 'openai', 'claude', 'grok', 'custom'];

interface ApiKeyPoolPanelProps {
  currentUser: UserAccount | null;
  settings: AppSettings | null;
  onOpenLogin: () => void;
  onSettingsUpdated?: (next: AppSettings) => void;
  /** Optional filter to render 'both' (default), 'admin', or 'user' */
  sectionMode?: 'both' | 'admin' | 'user';
}

interface DraftAddState {
  label: string;
  apiKey: string;
  baseUrl: string;
}

const emptyDraft = (): DraftAddState => ({ label: '', apiKey: '', baseUrl: '' });

export const ApiKeyPoolPanel: React.FC<ApiKeyPoolPanelProps> = ({
  currentUser,
  settings,
  onOpenLogin,
  onSettingsUpdated,
  sectionMode = 'both',
}) => {
  const isStandalone = getRuntimeMode() === 'standalone';
  const isAdmin = currentUser?.role === 'admin';

  const [pool, setPool] = useState<ApiKeyPoolOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // Per-(scope:provider) add form drafts
  const [drafts, setDrafts] = useState<Record<string, DraftAddState>>({});
  const [addingBucket, setAddingBucket] = useState<string | null>(null);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [keyTestResults, setKeyTestResults] = useState<
    Record<string, { ok: boolean; message: string; latencyMs: number; sample?: string }>
  >({});
  const [savingModelFor, setSavingModelFor] = useState<AIProviderId | null>(null);

  const loadPool = async () => {
    if (!currentUser) {
      setPool(null);
      return;
    }
    setLoading(true);
    try {
      const overview = await api.listApiKeys();
      setPool(overview);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không tải được danh sách API Key.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPool();
  }, [currentUser?.id, currentUser?.role]);

  const getDraft = (scope: ApiKeyScope, pid: AIProviderId): DraftAddState =>
    drafts[`${scope}:${pid}`] ?? emptyDraft();

  const patchDraft = (scope: ApiKeyScope, pid: AIProviderId, patch: Partial<DraftAddState>) => {
    const k = `${scope}:${pid}`;
    setDrafts((prev) => ({
      ...prev,
      [k]: { ...(prev[k] ?? emptyDraft()), ...patch },
    }));
  };

  const refreshAll = async () => {
    await loadPool();
    if (onSettingsUpdated) {
      try {
        const nextSettings = await api.getSettings();
        onSettingsUpdated(nextSettings);
      } catch {
        // ignore secondary refresh errors
      }
    }
  };

  const handleAddKey = async (scope: ApiKeyScope, pid: AIProviderId) => {
    const draft = getDraft(scope, pid);
    const cleanKey = draft.apiKey.trim();
    if (!cleanKey && pid !== 'custom') {
      setBanner({
        type: 'error',
        text: `Vui lòng dán API Key ${AI_PROVIDER_CATALOG[pid].name} trước khi bấm Thêm.`,
      });
      return;
    }
    const bucket = `${scope}:${pid}`;
    setAddingBucket(bucket);
    setBanner(null);
    try {
      const created = await api.addApiKey({
        scope,
        provider: pid,
        label: draft.label.trim() || undefined,
        apiKey: cleanKey,
        model: settings?.providers[pid]?.model,
        baseUrl: pid === 'custom' ? draft.baseUrl.trim() || settings?.providers.custom.baseUrl : undefined,
      });
      patchDraft(scope, pid, emptyDraft());
      setBanner({
        type: 'info',
        text: `Đã thêm "${created.label}" vào ${
          scope === 'admin' ? 'API Quản trị mặc định' : 'API User bổ sung'
        }. Hệ thống sẽ tự động xoay sang Key này khi cần dự phòng hạn mức.`,
      });
      await refreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thêm được API Key.',
      });
    } finally {
      setAddingBucket(null);
    }
  };

  const handleToggleEnabled = async (key: ManagedApiKey) => {
    setBanner(null);
    try {
      await api.updateApiKey(key.id, { enabled: !key.enabled });
      await refreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không cập nhật được trạng thái Key.',
      });
    }
  };

  const handleResetStatus = async (key: ManagedApiKey) => {
    setBanner(null);
    try {
      await api.updateApiKey(key.id, { resetStatus: true });
      setBanner({
        type: 'info',
        text: `Đã khôi phục trạng thái sẵn sàng cho "${key.label}".`,
      });
      await refreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không đặt lại được trạng thái Key.',
      });
    }
  };

  const handleDeleteKey = async (key: ManagedApiKey) => {
    if (!window.confirm(`Xóa API Key "${key.label}" (${key.maskedKey || 'nội bộ'})?`)) return;
    setBanner(null);
    try {
      await api.deleteApiKey(key.id);
      setBanner({ type: 'info', text: `Đã xóa API Key "${key.label}".` });
      await refreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không xóa được API Key.',
      });
    }
  };

  const handleTestKey = async (key: ManagedApiKey) => {
    setTestingKeyId(key.id);
    try {
      const res = await api.testApiKeyById(key.id);
      setKeyTestResults((prev) => ({
        ...prev,
        [key.id]: {
          ok: res.ok,
          message: res.message,
          latencyMs: res.latencyMs,
          sample: res.sampleReply,
        },
      }));
      await loadPool();
    } catch (err) {
      setKeyTestResults((prev) => ({
        ...prev,
        [key.id]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Lỗi kiểm tra API Key.',
          latencyMs: 0,
        },
      }));
    } finally {
      setTestingKeyId(null);
    }
  };

  const handleChangeProviderModel = async (pid: AIProviderId, model: string) => {
    setSavingModelFor(pid);
    try {
      const updated = await api.updateSettings({
        providerUpdates: { [pid]: { model } },
      });
      onSettingsUpdated?.(updated);
      setBanner({
        type: 'info',
        text: `Đã đổi mô hình mặc định ${AI_PROVIDER_CATALOG[pid].name} sang ${model}.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không cập nhật được mô hình mặc định.',
      });
    } finally {
      setSavingModelFor(null);
    }
  };

  // STRICT GUEST LOCK: Unauthenticated users cannot see/use Admin keys OR add User keys
  if (!currentUser) {
    return (
      <div className="page-card" style={{ borderColor: '#f59e0b', background: '#fffbeb' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, maxWidth: 680 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: '#fef3c7',
                color: '#b45309',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <Lock size={20} />
            </div>
            <div>
              <h3 style={{ margin: '0 0 4px', fontSize: 16, color: '#92400e' }}>
                Yêu cầu Đăng nhập để sử dụng & quản lý API Key
              </h3>
              <p style={{ margin: 0, fontSize: 13.5, color: '#78350f', lineHeight: 1.55 }}>
                Theo chính sách bảo mật, tài khoản <strong>chưa đăng nhập</strong> không được phép sử
                dụng <strong>API Quản trị mặc định</strong> và không thể thêm{' '}
                <strong>API User bổ sung</strong>. Hãy đăng nhập bằng tài khoản do Quản trị viên cấp
                để dùng ngay API đã cấu hình sẵn hoặc tự thêm API cá nhân.
              </p>
            </div>
          </div>
          <button
            id="btn-login-for-api-keys"
            type="button"
            className="btn btn--primary"
            onClick={onOpenLogin}
          >
            <ShieldCheck size={15} /> Đăng nhập ngay
          </button>
        </div>
      </div>
    );
  }

  const renderKeyStatusChip = (key: ManagedApiKey) => {
    if (!key.enabled) {
      return (
        <span className="status-chip" style={{ fontSize: 11, padding: '2px 8px', opacity: 0.7 }}>
          Đã tắt
        </span>
      );
    }
    if (key.status === 'cooldown') {
      return (
        <span
          className="status-chip status-chip--warn"
          style={{ fontSize: 11, padding: '2px 8px' }}
          title={key.lastError || 'Đang tạm nghỉ do hết hạn mức, hệ thống tự chuyển key khác'}
        >
          Hết hạn mức (tự chuyển)
        </span>
      );
    }
    if (key.status === 'error') {
      return (
        <span
          className="status-chip"
          style={{
            fontSize: 11,
            padding: '2px 8px',
            background: '#fef2f2',
            color: '#b91c1c',
            borderColor: '#fecaca',
          }}
          title={key.lastError || 'Key không hợp lệ hoặc bị thu hồi'}
        >
          Lỗi Key
        </span>
      );
    }
    return (
      <span className="status-chip" style={{ fontSize: 11, padding: '2px 8px' }}>
        Sẵn sàng
      </span>
    );
  };

  const renderEditablePoolGrid = (scope: ApiKeyScope, keys: ManagedApiKey[]) => {
    return (
      <div className="provider-grid">
        {PROVIDER_ORDER.map((pid) => {
          const meta = AI_PROVIDER_CATALOG[pid];
          const providerKeys = keys.filter((k) => k.provider === pid);
          const enabledCount = providerKeys.filter((k) => k.enabled).length;
          const activeCount = providerKeys.filter((k) => k.enabled && k.status === 'active').length;
          const adminSummary = pool?.adminProviderCounts[pid];
          const effectiveSource = pool?.effectiveSourceByProvider[pid] ?? 'none';
          const draft = getDraft(scope, pid);
          const bucketId = `${scope}:${pid}`;
          const currentModel = settings?.providers[pid]?.model ?? meta.defaultTextModel;

          return (
            <div
              key={bucketId}
              className={`provider-card ${enabledCount > 0 ? 'provider-card--configured' : ''}`}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <strong style={{ fontSize: 15 }}>{meta.name}</strong>
                <span
                  className={`status-chip ${enabledCount > 0 ? '' : 'status-chip--warn'}`}
                  style={{ fontSize: 11.5, padding: '3px 9px' }}
                >
                  {enabledCount > 0
                    ? `${activeCount}/${enabledCount} Key sẵn sàng`
                    : scope === 'user' && (adminSummary?.total ?? 0) > 0
                      ? 'Đang dùng API Quản trị'
                      : 'Chưa thêm Key'}
                </span>
              </div>

              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                {meta.descriptionVi}
              </p>

              {/* Active resolution badge in Section 2 so user clearly knows which key source runs */}
              {scope === 'user' && (
                <div
                  style={{
                    fontSize: 12,
                    padding: '6px 9px',
                    borderRadius: 8,
                    background:
                      effectiveSource === 'user'
                        ? '#ecfdf5'
                        : effectiveSource === 'admin'
                          ? '#eff6ff'
                          : '#fef3c7',
                    color:
                      effectiveSource === 'user'
                        ? '#065f46'
                        : effectiveSource === 'admin'
                          ? '#1e40af'
                          : '#92400e',
                  }}
                >
                  {effectiveSource === 'user' ? (
                    <>
                      Đang ưu tiên <strong>API User bổ sung ({enabledCount} key)</strong>
                      {(adminSummary?.total ?? 0) > 0 &&
                        ' — Tự dự phòng sang API Quản trị nếu hết hạn mức'}
                    </>
                  ) : effectiveSource === 'admin' ? (
                    <>
                      Chưa thêm key riêng → Đang tự động chạy bằng{' '}
                      <strong>API Quản trị mặc định ({adminSummary?.total} key bảo mật)</strong>
                    </>
                  ) : (
                    <>Chưa có API Key (cả quản trị và cá nhân). Hãy thêm key bên dưới.</>
                  )}
                </div>
              )}

              {/* Provider default model selector (shown in Admin section or User section for convenience) */}
              <div className="field">
                <label>Mô hình mặc định</label>
                <select
                  value={currentModel}
                  disabled={savingModelFor === pid}
                  onChange={(e) => void handleChangeProviderModel(pid, e.target.value)}
                >
                  {meta.availableTextModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              {/* Existing Key Pool List (supports unlimited keys per provider with automatic failover) */}
              {providerKeys.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {providerKeys.map((k, idx) => {
                    const testRes = keyTestResults[k.id];
                    return (
                      <div
                        key={k.id}
                        style={{
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 10,
                          padding: '8px 10px',
                          background: k.enabled ? '#f8fafc' : '#f1f5f9',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: 6,
                                background: '#e2e8f0',
                                color: '#334155',
                              }}
                            >
                              #{idx + 1}
                            </span>
                            <strong style={{ fontSize: 12.5 }}>{k.label}</strong>
                            {k.maskedKey && (
                              <code style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                                {k.maskedKey}
                              </code>
                            )}
                          </div>
                          {renderKeyStatusChip(k)}
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                          }}
                        >
                          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                            Đã dùng: <strong>{k.usageCount}</strong> lần
                            {k.lastError ? ` • ${k.lastError.slice(0, 65)}` : ''}
                          </span>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn btn--sm"
                              style={{ padding: '3px 8px', fontSize: 11.5 }}
                              disabled={testingKeyId === k.id}
                              onClick={() => void handleTestKey(k)}
                            >
                              <RefreshCw size={11} />
                              {testingKeyId === k.id ? 'Đang thử...' : 'Kiểm tra'}
                            </button>
                            {k.status !== 'active' && (
                              <button
                                type="button"
                                className="btn btn--sm"
                                style={{ padding: '3px 8px', fontSize: 11.5 }}
                                title="Khôi phục trạng thái sẵn sàng ngay"
                                onClick={() => void handleResetStatus(k)}
                              >
                                <RotateCcw size={11} /> Đặt lại
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn--sm"
                              style={{ padding: '3px 8px', fontSize: 11.5 }}
                              onClick={() => void handleToggleEnabled(k)}
                            >
                              {k.enabled ? 'Tắt' : 'Bật'}
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm btn--danger"
                              style={{ padding: '3px 7px', fontSize: 11.5 }}
                              onClick={() => void handleDeleteKey(k)}
                              title="Xóa API Key"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>

                        {testRes && (
                          <div
                            className={`notice-banner ${testRes.ok ? '' : 'notice-banner--error'}`}
                            style={{ padding: '5px 8px', fontSize: 11.5 }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              {testRes.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                              {testRes.message}
                              {testRes.ok && ` (${testRes.latencyMs}ms)`}
                              {testRes.sample ? ` — "${testRes.sample}"` : ''}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Add another API key form */}
              <div
                style={{
                  borderTop: '1px dashed var(--border-subtle)',
                  paddingTop: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-secondary)' }}>
                    Thêm API Key {scope === 'admin' ? 'quản trị' : 'cá nhân'} ({meta.keyPrefixHint})
                  </label>
                  <a
                    href={meta.keyGuideUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      fontSize: 11.5,
                      color: 'var(--teal-700)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      textDecoration: 'none',
                    }}
                  >
                    Lấy Key <ExternalLink size={11} />
                  </a>
                </div>

                <input
                  value={draft.label}
                  onChange={(e) => patchDraft(scope, pid, { label: e.target.value })}
                  placeholder={`Tên gợi nhớ (VD: ${meta.name} #${providerKeys.length + 1})`}
                  style={{ fontSize: 12.5 }}
                />

                {pid === 'custom' && (
                  <input
                    value={draft.baseUrl}
                    onChange={(e) => patchDraft(scope, pid, { baseUrl: e.target.value })}
                    placeholder="Base URL (VD: http://localhost:11434/v1)"
                    style={{ fontSize: 12.5 }}
                  />
                )}

                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    id={`input-add-${scope}-${pid}`}
                    type="password"
                    value={draft.apiKey}
                    onChange={(e) => patchDraft(scope, pid, { apiKey: e.target.value })}
                    placeholder={`Dán API Key ${meta.name} mới vào đây...`}
                    style={{ flex: 1, fontSize: 12.5 }}
                  />
                  <button
                    id={`btn-add-${scope}-${pid}`}
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={addingBucket === bucketId}
                    onClick={() => void handleAddKey(scope, pid)}
                  >
                    <Plus size={13} />
                    {addingBucket === bucketId ? 'Đang thêm...' : 'Thêm Key'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {banner && (
        <div className={`notice-banner ${banner.type === 'error' ? 'notice-banner--error' : ''}`}>
          <span>{banner.text}</span>
          <button
            type="button"
            className="btn btn--sm"
            style={{ padding: '2px 8px' }}
            onClick={() => setBanner(null)}
          >
            Đóng
          </button>
        </div>
      )}

      {isStandalone && (
        <div
          className="notice-banner"
          style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e3a8a' }}
        >
          <span>
            <strong>Chế độ Độc lập trên thiết bị này:</strong> Danh sách tài khoản và kho API Key
            được lưu trực tiếp trên thiết bị/trình duyệt hiện tại. Để Quản trị nhập Key 1 lần và
            chia sẻ bảo mật cho nhiều điện thoại / máy tính khác nhau cùng lúc, hãy kết nối{' '}
            <strong>Máy chủ Trung tâm Bệnh viện</strong> trong mục Địa chỉ Máy chủ phía trên.
          </span>
        </div>
      )}

      {/* ==================== SECTION 1: ADMIN DEFAULT API POOL ==================== */}
      {(sectionMode === 'both' || sectionMode === 'admin') && (
        <div className="page-card">
          <div className="page-header" style={{ marginBottom: 12 }}>
            <div>
              <h3 className="page-title" style={{ fontSize: 17, display: 'flex', alignItems: 'center', gap: 7 }}>
                <ShieldCheck size={18} color="#0f766e" />
                1. API Quản trị mặc định (Tự động xoay vòng khi hết hạn mức)
              </h3>
              <p className="page-desc">
                {isAdmin ? (
                  <>
                    Chứa danh sách API Key dùng chung do <strong>Quản trị viên</strong> cấu hình sẵn
                    (mã hóa <strong>AES-256-GCM</strong> trên máy chủ). Bạn có thể thêm{' '}
                    <strong>nhiều API Key cho cùng một hãng</strong> (VD: 2–5 Key Gemini) để khi
                    Key đang dùng hết hạn mức (429/Quota), hệ thống tự động chuyển sang Key tiếp
                    theo. Các user đăng nhập sẽ mặc định được dùng nhưng{' '}
                    <strong>hoàn toàn không xem được Key</strong>.
                  </>
                ) : (
                  <>
                    Trạng thái kho API dùng chung do Quản trị viên cài đặt sẵn. Tài khoản của bạn
                    được mặc định dùng khi chưa thêm API User bổ sung;{' '}
                    <strong>mã API Key quản trị được ẩn hoàn toàn để bảo mật</strong>.
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              className="btn btn--sm"
              disabled={loading}
              onClick={() => void loadPool()}
            >
              <RefreshCw size={13} /> Làm mới
            </button>
          </div>

          {isAdmin ? (
            renderEditablePoolGrid('admin', pool?.adminKeys ?? [])
          ) : (
            <div className="provider-grid">
              {PROVIDER_ORDER.map((pid) => {
                const meta = AI_PROVIDER_CATALOG[pid];
                const counts = pool?.adminProviderCounts[pid] ?? { total: 0, active: 0, cooldown: 0 };
                const effective = pool?.effectiveSourceByProvider[pid] ?? 'none';
                const ready = counts.total > 0;
                return (
                  <div
                    key={`readonly-admin-${pid}`}
                    className={`provider-card ${ready ? 'provider-card--configured' : ''}`}
                    style={{ gap: 8 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 15 }}>{meta.name}</strong>
                      <span
                        className={`status-chip ${ready ? '' : 'status-chip--warn'}`}
                        style={{ fontSize: 11.5, padding: '3px 9px' }}
                      >
                        {ready ? (
                          <>
                            <Lock size={11} /> Đã cấp sẵn ({counts.active}/{counts.total} Key)
                          </>
                        ) : (
                          'Chưa cấu hình'
                        )}
                      </span>
                    </div>
                    <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                      {ready
                        ? 'API Key quản trị đã sẵn sàng và được bảo vệ ẩn hoàn toàn. Tự động chuyển key dự phòng khi hết hạn mức.'
                        : 'Quản trị viên chưa thêm API Key cho hãng này. Bạn có thể tự thêm ở Phần 2 bên dưới.'}
                    </p>
                    <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                      Nguồn đang chạy:{' '}
                      <strong>
                        {effective === 'user'
                          ? 'API User bổ sung (của bạn)'
                          : effective === 'admin'
                            ? 'API Quản trị mặc định (bảo mật)'
                            : 'Chưa có API Key'}
                      </strong>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== SECTION 2: USER SUPPLEMENTARY API POOL ==================== */}
      {(sectionMode === 'both' || sectionMode === 'user') && (
        <div className="page-card">
          <div className="page-header" style={{ marginBottom: 12 }}>
            <div>
              <h3 className="page-title" style={{ fontSize: 17, display: 'flex', alignItems: 'center', gap: 7 }}>
                <UserCheck size={18} color="#2563eb" />
                2. API User bổ sung (Tài khoản: {currentUser.displayName} · @{currentUser.username})
              </h3>
              <p className="page-desc">
                <KeyRound size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                Cho phép tài khoản của bạn tự thêm <strong>nhiều API Key riêng</strong> cho từng
                hãng AI để tự động xoay vòng khi hết hạn mức.{' '}
                <strong>
                  Nếu bạn chưa thêm API User bổ sung, hệ thống mặc định chạy bằng API Quản trị ở
                  Phần 1.
                </strong>
              </p>
            </div>
          </div>

          {renderEditablePoolGrid('user', pool?.userKeys ?? [])}
        </div>
      )}
    </div>
  );
};
