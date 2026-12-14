import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyPoolOverview,
  type ApiKeyScope,
  type AppSettings,
  type ManagedApiKey,
  type UserAccount,
} from '@nch/shared';
import { api, getRuntimeMode } from '../lib/api';

const PROVIDER_ORDER: AIProviderId[] = ['gemini', 'claude', 'openai', 'grok', 'custom'];

const API_FORMAT_LABELS: Record<ApiFormat, string> = {
  auto: 'Tự động nhận diện (Khuyên dùng)',
  openai: 'Chuẩn OpenAI (/v1/chat/completions)',
  anthropic: 'Chuẩn Anthropic Claude (/v1/messages)',
  gemini: 'Chuẩn Google Gemini (:generateContent)',
};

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
  model: string;
  apiFormat: ApiFormat;
  showGateway: boolean;
}

const emptyDraft = (pid?: AIProviderId): DraftAddState => ({
  label: '',
  apiKey: '',
  baseUrl: '',
  model: '',
  apiFormat: 'auto',
  showGateway: pid === 'custom',
});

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
  const [modelInputs, setModelInputs] = useState<Partial<Record<AIProviderId, string>>>({});
  const [addingBucket, setAddingBucket] = useState<string | null>(null);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [discoveringBucket, setDiscoveringBucket] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<Record<string, string[]>>({});
  const [discoverMessages, setDiscoverMessages] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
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

  useEffect(() => {
    if (!settings) return;
    const next: Partial<Record<AIProviderId, string>> = {};
    for (const pid of PROVIDER_ORDER) {
      next[pid] = settings.providers[pid]?.model ?? AI_PROVIDER_CATALOG[pid].defaultTextModel;
    }
    setModelInputs(next);
  }, [settings]);

  const getDraft = (scope: ApiKeyScope, pid: AIProviderId): DraftAddState =>
    drafts[`${scope}:${pid}`] ?? emptyDraft(pid);

  const patchDraft = (scope: ApiKeyScope, pid: AIProviderId, patch: Partial<DraftAddState>) => {
    const k = `${scope}:${pid}`;
    setDrafts((prev) => ({
      ...prev,
      [k]: { ...(prev[k] ?? emptyDraft(pid)), ...patch },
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

  const handleApiKeyInputChange = (scope: ApiKeyScope, pid: AIProviderId, value: string) => {
    const trimmed = value.trim();
    const cur = getDraft(scope, pid);
    const patch: Partial<DraftAddState> = { apiKey: value };
    // Auto-expand third-party Base URL section if user pastes a third-party sk-... key into Gemini
    if (
      pid === 'gemini' &&
      trimmed.startsWith('sk-') &&
      !cur.showGateway
    ) {
      patch.showGateway = true;
    }
    patchDraft(scope, pid, patch);
  };

  const handleDiscoverModels = async (scope: ApiKeyScope, pid: AIProviderId) => {
    const bucket = `${scope}:${pid}`;
    const draft = getDraft(scope, pid);
    const effectiveBase =
      draft.baseUrl.trim() || (pid === 'custom' ? settings?.providers.custom.baseUrl || '' : '');

    if (pid === 'custom' && !effectiveBase) {
      setDiscoverMessages((prev) => ({
        ...prev,
        [bucket]: {
          ok: false,
          text: 'Hãy dán Base URL của cổng API (VD: https://.../v1) trước khi bấm Tải Model.',
        },
      }));
      return;
    }

    setDiscoveringBucket(bucket);
    setDiscoverMessages((prev) => {
      const copy = { ...prev };
      delete copy[bucket];
      return copy;
    });
    try {
      const res = await api.discoverModels({
        baseUrl: effectiveBase || undefined,
        apiKey: draft.apiKey.trim() || undefined,
        apiFormat: draft.apiFormat,
        provider: pid,
      });
      if (res.ok && res.models.length > 0) {
        setDiscoveredModels((prev) => ({ ...prev, [bucket]: res.models }));
        setDiscoverMessages((prev) => ({
          ...prev,
          [bucket]: {
            ok: true,
            text: `Tìm thấy ${res.models.length} model từ ${res.endpoint}. Hãy chọn model bên dưới!`,
          },
        }));
      } else if (res.ok) {
        setDiscoverMessages((prev) => ({
          ...prev,
          [bucket]: {
            ok: false,
            text: `Kết nối được ${res.endpoint} nhưng không trả về danh sách model — bạn có thể tự gõ tên model (VD: gemini-4-neon, claude-sonnet-4-6).`,
          },
        }));
      } else {
        setDiscoverMessages((prev) => ({
          ...prev,
          [bucket]: {
            ok: false,
            text: res.error || 'Không tải được danh sách Model từ cổng API.',
          },
        }));
      }
    } catch (err) {
      setDiscoverMessages((prev) => ({
        ...prev,
        [bucket]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Lỗi tải danh sách Model.',
        },
      }));
    } finally {
      setDiscoveringBucket(null);
    }
  };

  const handleAddKey = async (scope: ApiKeyScope, pid: AIProviderId) => {
    const draft = getDraft(scope, pid);
    const cleanKey = draft.apiKey.trim();
    const cleanBaseUrl = draft.baseUrl.trim();
    if (!cleanKey && pid !== 'custom') {
      setBanner({
        type: 'error',
        text: `Vui lòng dán API Key ${AI_PROVIDER_CATALOG[pid].name} trước khi bấm Thêm.`,
      });
      return;
    }
    if (pid === 'gemini' && cleanKey.startsWith('sk-') && !cleanBaseUrl) {
      patchDraft(scope, pid, { showGateway: true });
      setBanner({
        type: 'error',
        text: 'Key bắt đầu bằng "sk-" là Key từ cổng bên thứ 3 (như KingOfAPI), không phải Key gốc AIza... của Google AI Studio. Vui lòng dán thêm Base URL của nhà cung cấp vào ô "Base URL cổng API" bên dưới rồi bấm Thêm Key.',
      });
      return;
    }

    const effectiveModel =
      draft.model.trim() ||
      modelInputs[pid]?.trim() ||
      settings?.providers[pid]?.model ||
      AI_PROVIDER_CATALOG[pid].defaultTextModel;

    const bucket = `${scope}:${pid}`;
    setAddingBucket(bucket);
    setBanner(null);
    try {
      const created = await api.addApiKey({
        scope,
        provider: pid,
        label: draft.label.trim() || undefined,
        apiKey: cleanKey,
        model: effectiveModel,
        baseUrl:
          cleanBaseUrl ||
          (pid === 'custom' ? settings?.providers.custom.baseUrl : undefined),
        apiFormat: cleanBaseUrl || pid === 'custom' ? draft.apiFormat : 'auto',
      });
      patchDraft(scope, pid, emptyDraft(pid));
      setBanner({
        type: 'info',
        text: `Đã thêm "${created.label}" (${created.model || effectiveModel}${
          created.baseUrl ? ` · ${created.baseUrl}` : ''
        }) vào ${
          scope === 'admin' ? 'API Quản trị mặc định' : 'API User bổ sung'
        }. Hãy bấm nút "Kiểm tra" ngay bên cạnh Key vừa thêm để xác nhận kết nối!`,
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
    const clean = model.trim();
    if (!clean) return;
    setSavingModelFor(pid);
    try {
      const updated = await api.updateSettings({
        providerUpdates: { [pid]: { model: clean } },
      });
      onSettingsUpdated?.(updated);
      setBanner({
        type: 'info',
        text: `Đã đổi mô hình mặc định ${AI_PROVIDER_CATALOG[pid].name} sang "${clean}".`,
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
          title={key.lastError || 'Key không hợp lệ hoặc sai Base URL / tên Model'}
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
          const savedModel = settings?.providers[pid]?.model ?? meta.defaultTextModel;
          const inputModel = modelInputs[pid] ?? savedModel;
          const modelChanged = inputModel.trim() !== '' && inputModel.trim() !== savedModel;
          const liveModels = discoveredModels[bucketId] ?? [];
          const combinedModels = Array.from(new Set([...liveModels, ...meta.availableTextModels]));
          const datalistId = `models-${scope}-${pid}`;
          const discoverNote = discoverMessages[bucketId];
          const isThirdPartyKeyHint =
            pid === 'gemini' && draft.apiKey.trim().startsWith('sk-') && !draft.baseUrl.trim();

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

              {/* Editable default model combobox (pick from suggestions OR type any third-party model ID!) */}
              <div className="field">
                <label>Mô hình mặc định (chọn gợi ý hoặc gõ trực tiếp mã Model)</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    list={datalistId}
                    value={inputModel}
                    disabled={savingModelFor === pid}
                    onChange={(e) =>
                      setModelInputs((prev) => ({ ...prev, [pid]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && modelChanged) {
                        e.preventDefault();
                        void handleChangeProviderModel(pid, inputModel);
                      }
                    }}
                    placeholder={`VD: ${meta.defaultTextModel}`}
                    style={{ flex: 1, fontSize: 12.5 }}
                  />
                  {modelChanged && (
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      disabled={savingModelFor === pid}
                      onClick={() => void handleChangeProviderModel(pid, inputModel)}
                    >
                      <Save size={12} /> Lưu
                    </button>
                  )}
                </div>
                <datalist id={datalistId}>
                  {combinedModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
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

                        {/* Show per-key model, custom gateway Base URL, and API format badges */}
                        {(k.model || k.baseUrl || (k.apiFormat && k.apiFormat !== 'auto')) && (
                          <div
                            style={{
                              display: 'flex',
                              gap: 6,
                              flexWrap: 'wrap',
                              fontSize: 11,
                              color: '#475569',
                            }}
                          >
                            {k.model && (
                              <span
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: 5,
                                  background: '#e0f2fe',
                                  color: '#0369a1',
                                }}
                              >
                                Model: <strong>{k.model}</strong>
                              </span>
                            )}
                            {k.baseUrl && (
                              <span
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: 5,
                                  background: '#f3e8ff',
                                  color: '#6b21a8',
                                  maxWidth: '100%',
                                  wordBreak: 'break-all',
                                }}
                              >
                                Cổng: {k.baseUrl}
                              </span>
                            )}
                            {k.apiFormat && k.apiFormat !== 'auto' && (
                              <span
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: 5,
                                  background: '#fef3c7',
                                  color: '#92400e',
                                }}
                              >
                                Chuẩn: {k.apiFormat.toUpperCase()}
                              </span>
                            )}
                          </div>
                        )}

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

                        {k.lastError && !testRes && (
                          <div
                            className="notice-banner notice-banner--error"
                            style={{ padding: '5px 8px', fontSize: 11.5, lineHeight: 1.45 }}
                          >
                            <span>Lỗi gần nhất: {k.lastError}</span>
                          </div>
                        )}

                        {testRes && (
                          <div
                            className={`notice-banner ${testRes.ok ? '' : 'notice-banner--error'}`}
                            style={{ padding: '5px 8px', fontSize: 11.5, lineHeight: 1.45 }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 5 }}>
                              {testRes.ok ? (
                                <CheckCircle2 size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                              ) : (
                                <XCircle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                              )}
                              <span>
                                {testRes.message}
                                {testRes.ok && ` (${testRes.latencyMs}ms)`}
                                {testRes.sample ? ` — "${testRes.sample}"` : ''}
                              </span>
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Add another API key form (supports both Official Keys and Third-Party Gateway Keys!) */}
              <div
                style={{
                  borderTop: '1px dashed var(--border-subtle)',
                  paddingTop: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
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
                  placeholder={`Tên gợi nhớ (VD: ${pid === 'custom' ? 'KingOfAPI Gemini 4 Neon' : `${meta.name} #${providerKeys.length + 1}`})`}
                  style={{ fontSize: 12.5 }}
                />

                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    id={`input-add-${scope}-${pid}`}
                    type="password"
                    value={draft.apiKey}
                    onChange={(e) => handleApiKeyInputChange(scope, pid, e.target.value)}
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

                {/* Auto-hint if user pasted a third-party sk-... key into Google Gemini */}
                {isThirdPartyKeyHint && (
                  <div
                    style={{
                      fontSize: 11.5,
                      padding: '6px 8px',
                      borderRadius: 7,
                      background: '#fffbeb',
                      border: '1px solid #fcd34d',
                      color: '#92400e',
                      lineHeight: 1.45,
                    }}
                  >
                    Phát hiện Key dạng <code>sk-...</code> (từ bên thứ 3 như KingOfAPI, không phải
                    Key gốc <code>AIza...</code> của Google). Hãy dán thêm{' '}
                    <strong>Base URL cổng API</strong> bên dưới để kết nối thành công!
                  </div>
                )}

                {/* Toggleable Third-Party Gateway configuration (always open on 'custom') */}
                {pid !== 'custom' && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    style={{
                      alignSelf: 'flex-start',
                      padding: '3px 8px',
                      fontSize: 11.5,
                      background: draft.showGateway ? '#f3e8ff' : 'transparent',
                      color: draft.showGateway ? '#6b21a8' : 'var(--ink-muted)',
                      borderColor: draft.showGateway ? '#d8b4fe' : 'var(--border-subtle)',
                    }}
                    onClick={() =>
                      patchDraft(scope, pid, { showGateway: !draft.showGateway })
                    }
                  >
                    <Globe size={12} />
                    Dùng cổng API bên thứ 3 (KingOfAPI / OpenRouter / Base URL riêng)
                    {draft.showGateway ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>
                )}

                {(pid === 'custom' || draft.showGateway) && (
                  <div
                    style={{
                      padding: '9px 10px',
                      borderRadius: 9,
                      background: '#faf5ff',
                      border: '1px solid #e9d5ff',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <input
                        id={`input-baseurl-${scope}-${pid}`}
                        value={draft.baseUrl}
                        onChange={(e) => patchDraft(scope, pid, { baseUrl: e.target.value })}
                        placeholder={
                          pid === 'custom'
                            ? 'Base URL (VD: https://api.kingofapi.store/v1 hoặc https://.../v1)'
                            : 'Base URL cổng bên thứ 3 (để trống nếu dùng Key chính hãng)'
                        }
                        style={{ flex: 1, minWidth: 180, fontSize: 12 }}
                      />
                      <button
                        type="button"
                        className="btn btn--sm"
                        style={{ padding: '4px 9px', fontSize: 11.5 }}
                        disabled={discoveringBucket === bucketId}
                        onClick={() => void handleDiscoverModels(scope, pid)}
                        title="Tự động đọc danh sách mã Model từ cổng API (/models)"
                      >
                        <Download size={12} />
                        {discoveringBucket === bucketId ? 'Đang tải...' : 'Tải Model'}
                      </button>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <select
                        value={draft.apiFormat}
                        onChange={(e) =>
                          patchDraft(scope, pid, { apiFormat: e.target.value as ApiFormat })
                        }
                        style={{ fontSize: 12 }}
                        title="Định dạng giao tiếp API của nhà cung cấp"
                      >
                        {(Object.keys(API_FORMAT_LABELS) as ApiFormat[]).map((fmt) => (
                          <option key={fmt} value={fmt}>
                            {API_FORMAT_LABELS[fmt]}
                          </option>
                        ))}
                      </select>

                      <input
                        list={datalistId}
                        value={draft.model}
                        onChange={(e) => patchDraft(scope, pid, { model: e.target.value })}
                        placeholder={`Mã Model riêng (VD: ${meta.defaultTextModel})`}
                        style={{ fontSize: 12 }}
                      />
                    </div>

                    {discoverNote && (
                      <div
                        style={{
                          fontSize: 11.5,
                          padding: '5px 8px',
                          borderRadius: 6,
                          background: discoverNote.ok ? '#ecfdf5' : '#fef2f2',
                          color: discoverNote.ok ? '#065f46' : '#b91c1c',
                          lineHeight: 1.4,
                        }}
                      >
                        {discoverNote.text}
                      </div>
                    )}

                    {liveModels.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label style={{ fontSize: 11, color: '#6b21a8', fontWeight: 600 }}>
                          Chọn nhanh Model từ cổng API ({liveModels.length} model):
                        </label>
                        <select
                          value={draft.model}
                          onChange={(e) => patchDraft(scope, pid, { model: e.target.value })}
                          style={{ fontSize: 12 }}
                        >
                          <option value="">-- Chọn mã Model tìm được --</option>
                          {liveModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}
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

      {/* Helpful third-party API Gateway guide banner */}
      <div
        className="notice-banner"
        style={{ background: '#f5f3ff', borderColor: '#ddd6fe', color: '#4c1d95' }}
      >
        <span>
          <Globe size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          <strong>Hỗ trợ API Key bên thứ 3 (KingOfAPI, OpenRouter, One-API, New-API...):</strong>{' '}
          Bạn có thể dùng thẻ <strong>Cổng API bên thứ 3</strong> hoặc bấm{' '}
          <em>"Dùng cổng API bên thứ 3"</em> ngay trong thẻ <strong>Google Gemini</strong> /{' '}
          <strong>Anthropic Claude</strong>, dán <strong>Base URL</strong> +{' '}
          <strong>API Key</strong> rồi bấm <strong>Tải Model</strong> để chọn đúng mã{' '}
          <code>gemini-4-neon</code>, <code>claude-sonnet-4-6</code>... Hệ thống tự nhận diện
          chuẩn OpenAI / Claude / Gemini!
        </span>
      </div>

      {isStandalone && (
        <div
          className="notice-banner"
          style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e3a8a' }}
        >
          <span>
            <strong>Chế độ Độc lập trên thiết bị này:</strong> Danh sách tài khoản và kho API Key
            được lưu trực tiếp trên thiết bị/trình duyệt hiện tại. Nếu một cổng API bên thứ 3 chặn
            truy cập trực tiếp từ trình duyệt Web (lỗi CORS), hãy chạy kèm{' '}
            <strong>Máy chủ Trung tâm Bệnh viện</strong> (Windows/Node Server) để gọi API ổn định
            100% và chia sẻ bảo mật cho nhiều thiết bị cùng lúc.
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
                    <strong>nhiều API Key cho cùng một hãng</strong> (VD: 2–5 Key Gemini / Claude /
                    KingOfAPI) để khi Key đang dùng hết hạn mức (429/Quota), hệ thống tự động chuyển
                    sang Key tiếp theo. Các user đăng nhập sẽ mặc định được dùng nhưng{' '}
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
                hãng AI (chính hãng hoặc cổng API bên thứ 3) để tự động xoay vòng khi hết hạn mức.{' '}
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
