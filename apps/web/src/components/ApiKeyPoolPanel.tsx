import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  OFFICIAL_AI_PROVIDERS,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyPoolOverview,
  type ApiKeyScope,
  type AppSettings,
  type ManagedApiKey,
  type UserAccount,
} from '@nch/shared';
import { api, getRuntimeMode } from '../lib/api';
import {
  getNativeShellKind,
  onExtensionBridgeChange,
  type NativeShellKind,
} from '../lib/nativeHttp';

const ADMIN_PROVIDER_ORDER: AIProviderId[] = [
  'custom',
  'groq',
  'gemini',
  'claude',
  'openai',
  'grok',
];
const OFFICIAL_PROVIDER_ORDER: AIProviderId[] = [...OFFICIAL_AI_PROVIDERS];
const RELEASES_URL = 'https://github.com/thanhphong25122016/NCH-AgentTranslate/releases/latest';

const SOURCE_LABELS: Record<AIProviderId, { short: string; tag?: string }> = {
  custom: { short: 'Cổng ngoài (KingOfAPI / OpenRouter...)', tag: 'Giá ưu đãi' },
  groq: { short: 'Groq Whisper (STT Siêu tốc)', tag: '~0.4s/câu' },
  gemini: { short: 'Google Gemini (Chính hãng)' },
  claude: { short: 'Anthropic Claude (Chính hãng)' },
  openai: { short: 'OpenAI GPT (Chính hãng)' },
  grok: { short: 'xAI Grok' },
};

const OFFICIAL_KEY_HINTS: Record<AIProviderId, string> = {
  gemini: 'AIza...',
  openai: 'sk-...',
  claude: 'sk-ant-...',
  grok: 'xai-...',
  groq: 'gsk_...',
  custom: 'sk-... (kèm Base URL)',
};

const API_FORMAT_LABELS: Record<ApiFormat, string> = {
  auto: 'Tự động nhận diện (Khuyên dùng)',
  openai: 'Chuẩn OpenAI (/v1/chat/completions)',
  anthropic: 'Chuẩn Anthropic Claude (/v1/messages)',
  gemini: 'Chuẩn Google Gemini (:generateContent)',
};

interface GatewayPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiFormat: ApiFormat;
  keyLabel: string;
}

const GATEWAY_PRESETS: GatewayPreset[] = [
  {
    id: 'kingofapi-haiku55',
    label: 'KingOfAPI · Claude Haiku 5.5 (Nhanh — Khuyên dùng)',
    baseUrl: 'https://api.kingofapi.store',
    model: 'claude-haiku-5-5',
    apiFormat: 'auto',
    keyLabel: 'KingOfAPI Claude Haiku 5.5',
  },
  {
    id: 'kingofapi-sonnet55',
    label: 'KingOfAPI · Claude Sonnet 5.5 (Học thuật)',
    baseUrl: 'https://api.kingofapi.store',
    model: 'claude-sonnet-5-5',
    apiFormat: 'auto',
    keyLabel: 'KingOfAPI Claude Sonnet 5.5',
  },
  {
    id: 'kingofapi-gpt63astra',
    label: 'KingOfAPI · GPT 6.3 Astra (Trang trọng)',
    baseUrl: 'https://api.kingofapi.store',
    model: 'gpt-6.3-astra',
    apiFormat: 'auto',
    keyLabel: 'KingOfAPI GPT 6.3 Astra',
  },
  {
    id: 'kingofapi-gpt6luna',
    label: 'KingOfAPI · GPT 6 Luna (Siêu tiết kiệm)',
    baseUrl: 'https://api.kingofapi.store',
    model: 'gpt-6-luna',
    apiFormat: 'auto',
    keyLabel: 'KingOfAPI GPT 6 Luna',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-sonnet-4.6',
    apiFormat: 'openai',
    keyLabel: 'OpenRouter API',
  },
  {
    id: 'ollama',
    label: 'Ollama nội bộ',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:14b',
    apiFormat: 'openai',
    keyLabel: 'Ollama Máy chủ Bệnh viện',
  },
];

interface ApiKeyPoolPanelProps {
  currentUser: UserAccount | null;
  settings: AppSettings | null;
  onOpenLogin: () => void;
  onSettingsUpdated?: (next: AppSettings) => void;
  /** Optional filter to render 'both' (default), 'admin', or 'user' */
  sectionMode?: 'both' | 'admin' | 'user';
}

interface WizardFormState {
  provider: AIProviderId;
  label: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  apiFormat: ApiFormat;
  showSecret: boolean;
  showAdvanced: boolean;
}

const createDefaultWizard = (
  settings: AppSettings | null,
  allowThirdParty: boolean
): WizardFormState =>
  allowThirdParty
    ? {
        provider: 'custom',
        label: '',
        apiKey: '',
        baseUrl: 'https://api.kingofapi.store',
        model: settings?.providers.custom.model || 'claude-haiku-5-5',
        apiFormat: 'auto',
        showSecret: false,
        showAdvanced: false,
      }
    : {
        provider: 'gemini',
        label: '',
        apiKey: '',
        baseUrl: '',
        model: settings?.providers.gemini.model || AI_PROVIDER_CATALOG.gemini.defaultTextModel,
        apiFormat: 'auto',
        showSecret: false,
        showAdvanced: false,
      };

export const ApiKeyPoolPanel: React.FC<ApiKeyPoolPanelProps> = ({
  currentUser,
  settings,
  onOpenLogin,
  onSettingsUpdated,
  sectionMode = 'both',
}) => {
  const isStandalone = getRuntimeMode() === 'standalone';
  const [shellKind, setShellKind] = useState<NativeShellKind>(() => getNativeShellKind());
  const isNativeApp = shellKind !== 'web';
  const isStaticWebBrowser = isStandalone && !isNativeApp;
  const isAdmin = currentUser?.role === 'admin';

  useEffect(() => {
    return onExtensionBridgeChange(() => {
      setShellKind(getNativeShellKind());
    });
  }, []);

  const [pool, setPool] = useState<ApiKeyPoolOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  const [wizards, setWizards] = useState<Record<ApiKeyScope, WizardFormState>>(() => ({
    admin: createDefaultWizard(settings, true),
    user: createDefaultWizard(settings, currentUser?.role === 'admin'),
  }));
  const [submittingScope, setSubmittingScope] = useState<ApiKeyScope | null>(null);
  const [discoveringScope, setDiscoveringScope] = useState<ApiKeyScope | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<Record<ApiKeyScope, string[]>>({
    admin: [],
    user: [],
  });
  const [discoverNotices, setDiscoverNotices] = useState<
    Partial<Record<ApiKeyScope, { ok: boolean; text: string }>>
  >({});
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [keyTestResults, setKeyTestResults] = useState<
    Record<string, { ok: boolean; message: string; latencyMs: number; sample?: string }>
  >({});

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

  // Reset user wizard cleanly if switching to a non-admin role so third-party fields are never retained
  useEffect(() => {
    if (!isAdmin) {
      setWizards((prev) => ({
        ...prev,
        user: createDefaultWizard(settings, false),
      }));
      setDiscoveredModels({ admin: [], user: [] });
      setDiscoverNotices({});
    }
  }, [isAdmin]);

  const patchWizard = (scope: ApiKeyScope, patch: Partial<WizardFormState>) => {
    setWizards((prev) => ({
      ...prev,
      [scope]: { ...prev[scope], ...patch },
    }));
  };

  const selectWizardProvider = (scope: ApiKeyScope, pid: AIProviderId) => {
    if (!isAdmin && pid === 'custom') return;
    const meta = AI_PROVIDER_CATALOG[pid];
    const defaultModel = settings?.providers[pid]?.model || meta.defaultTextModel;
    patchWizard(scope, {
      provider: pid,
      model: defaultModel,
      baseUrl:
        isAdmin && pid === 'custom' ? wizards[scope].baseUrl || 'https://api.kingofapi.store' : '',
      apiFormat: 'auto',
    });
    setDiscoverNotices((prev) => ({ ...prev, [scope]: undefined }));
    setDiscoveredModels((prev) => ({ ...prev, [scope]: [] }));
  };

  const applyPreset = (scope: ApiKeyScope, preset: GatewayPreset) => {
    if (!isAdmin) return;
    patchWizard(scope, {
      provider: 'custom',
      baseUrl: preset.baseUrl,
      model: preset.model,
      apiFormat: preset.apiFormat,
      label: preset.keyLabel,
    });
    setDiscoverNotices((prev) => ({
      ...prev,
      [scope]: {
        ok: true,
        text: `Đã điền mẫu "${preset.label}". Bạn chỉ cần dán API Key và bấm "Thêm & Kiểm tra ngay"!`,
      },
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

  const handleDiscoverModels = async (scope: ApiKeyScope) => {
    if (!isAdmin) return;
    const w = wizards[scope];
    const cleanBase = w.baseUrl.trim();
    if (w.provider === 'custom' && !cleanBase) {
      setDiscoverNotices((prev) => ({
        ...prev,
        [scope]: {
          ok: false,
          text: 'Hãy nhập Base URL (VD: https://api.kingofapi.store) trước khi tải Model.',
        },
      }));
      return;
    }

    setDiscoveringScope(scope);
    setDiscoverNotices((prev) => ({ ...prev, [scope]: undefined }));
    try {
      const res = await api.discoverModels({
        baseUrl: cleanBase || undefined,
        apiKey: w.apiKey.trim() || undefined,
        apiFormat: w.apiFormat,
        provider: w.provider,
      });
      if (res.ok && res.models.length > 0) {
        setDiscoveredModels((prev) => ({ ...prev, [scope]: res.models }));
        setDiscoverNotices((prev) => ({
          ...prev,
          [scope]: {
            ok: true,
            text: `Đã tải ${res.models.length} model từ ${res.endpoint}. Chọn 1 model ở danh sách bên dưới!`,
          },
        }));
      } else if (res.ok) {
        setDiscoverNotices((prev) => ({
          ...prev,
          [scope]: {
            ok: false,
            text: `Kết nối được ${res.endpoint} nhưng cổng không liệt kê danh sách model — hãy gõ trực tiếp tên model (VD: gemini-4-neon hoặc claude-sonnet-4-6).`,
          },
        }));
      } else {
        setDiscoverNotices((prev) => ({
          ...prev,
          [scope]: {
            ok: false,
            text: res.error || 'Không tải được danh sách Model từ cổng API.',
          },
        }));
      }
    } catch (err) {
      setDiscoverNotices((prev) => ({
        ...prev,
        [scope]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Lỗi tải danh sách Model.',
        },
      }));
    } finally {
      setDiscoveringScope(null);
    }
  };

  const handleAddAndTest = async (scope: ApiKeyScope) => {
    const w = wizards[scope];
    if (!isAdmin && w.provider === 'custom') {
      setBanner({
        type: 'error',
        text: 'Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình cổng API bên thứ 3.',
      });
      return;
    }
    const cleanKey = w.apiKey.trim();
    const cleanBase = isAdmin ? w.baseUrl.trim() : '';
    const cleanModel = w.model.trim() || AI_PROVIDER_CATALOG[w.provider].defaultTextModel;

    if (!cleanKey && w.provider !== 'custom') {
      setBanner({
        type: 'error',
        text: `Vui lòng dán API Key ${AI_PROVIDER_CATALOG[w.provider].name} trước khi bấm Thêm.`,
      });
      return;
    }
    if (isAdmin && w.provider === 'custom' && !cleanBase) {
      setBanner({
        type: 'error',
        text: 'Vui lòng nhập Base URL cổng API (VD: https://api.kingofapi.store).',
      });
      return;
    }

    setSubmittingScope(scope);
    setBanner(null);
    try {
      const created = await api.addApiKey({
        scope,
        provider: w.provider,
        label: w.label.trim() || `${SOURCE_LABELS[w.provider].short.split(' (')[0]} (${cleanModel})`,
        apiKey: cleanKey,
        model: cleanModel,
        ...(isAdmin
          ? {
              baseUrl: w.provider === 'custom' ? cleanBase : cleanBase || undefined,
              apiFormat: w.provider === 'custom' || cleanBase ? w.apiFormat : 'auto',
            }
          : {}),
      });

      // Clear key field immediately so user can easily add a 2nd backup key if desired
      patchWizard(scope, { apiKey: '', label: '' });

      // Automatically run a live connection test on the newly added key!
      setTestingKeyId(created.id);
      try {
        const testRes = await api.testApiKeyById(created.id);
        setKeyTestResults((prev) => ({
          ...prev,
          [created.id]: {
            ok: testRes.ok,
            message: testRes.message,
            latencyMs: testRes.latencyMs,
            sample: testRes.sampleReply,
          },
        }));
        setBanner({
          type: testRes.ok ? 'info' : 'error',
          text: testRes.ok
            ? `Đã thêm & kết nối thành công "${created.label}" (${testRes.latencyMs}ms${
                testRes.sampleReply ? ` · Dịch thử: "${testRes.sampleReply}"` : ''
              })!`
            : `Đã lưu "${created.label}" nhưng kiểm tra kết nối gặp lỗi: ${testRes.message}`,
        });
      } finally {
        setTestingKeyId(null);
      }

      await refreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thêm được API Key.',
      });
    } finally {
      setSubmittingScope(null);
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
      setBanner({ type: 'info', text: `Đã khôi phục trạng thái sẵn sàng cho "${key.label}".` });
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
        >
          Lỗi kết nối
        </span>
      );
    }
    return (
      <span className="status-chip" style={{ fontSize: 11, padding: '2px 8px' }}>
        Sẵn sàng
      </span>
    );
  };

  const renderSimpleWizardAndList = (scope: ApiKeyScope, keys: ManagedApiKey[]) => {
    const allowThirdParty = isAdmin;
    const visibleProviders = allowThirdParty ? ADMIN_PROVIDER_ORDER : OFFICIAL_PROVIDER_ORDER;
    const w = wizards[scope];
    const effectiveProvider: AIProviderId =
      !allowThirdParty && w.provider === 'custom' ? 'gemini' : w.provider;
    const meta = AI_PROVIDER_CATALOG[effectiveProvider];
    const liveModels = allowThirdParty ? (discoveredModels[scope] ?? []) : [];
    const suggestedModels = Array.from(new Set([...liveModels, ...meta.availableTextModels]));
    const datalistId = `wizard-models-${scope}-${effectiveProvider}`;
    const discoverNote = allowThirdParty ? discoverNotices[scope] : undefined;
    const isGeminiWithSkKey =
      allowThirdParty && effectiveProvider === 'gemini' && w.apiKey.trim().startsWith('sk-');
    const keyHint = allowThirdParty ? meta.keyPrefixHint : OFFICIAL_KEY_HINTS[effectiveProvider];

    return (
      <div>
        {/* ==================== SIMPLE 3-STEP ADD KEY WIZARD ==================== */}
        <div className="apikey-wizard">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 14.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Plus size={16} color="#0f766e" />
              Thêm API Key mới ({scope === 'admin' ? 'Kho Quản trị mặc định' : 'Kho Cá nhân bổ sung'})
            </strong>
            <a
              href={meta.keyGuideUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                fontSize: 12,
                color: 'var(--teal-700)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                textDecoration: 'none',
              }}
            >
              Hướng dẫn lấy Key {meta.name} <ExternalLink size={12} />
            </a>
          </div>

          {/* Step 1: Choose Source */}
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-muted)', marginBottom: 6 }}>
              Bước 1: Chọn hãng AI {allowThirdParty ? 'hoặc cổng API' : 'chính thức'}
            </div>
            <div className="apikey-source-tabs">
              {visibleProviders.map((pid) => {
                const active = effectiveProvider === pid;
                const info = SOURCE_LABELS[pid];
                return (
                  <button
                    key={`${scope}-tab-${pid}`}
                    type="button"
                    className={`apikey-source-tab ${active ? 'apikey-source-tab--active' : ''} ${
                      pid === 'custom' ? 'apikey-source-tab--gateway' : ''
                    }`}
                    onClick={() => selectWizardProvider(scope, pid)}
                  >
                    {pid === 'custom' && <Globe size={14} />}
                    <span>{info.short}</span>
                    {info.tag && (
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: '1px 6px',
                          borderRadius: 999,
                          background: active ? 'rgba(255,255,255,0.22)' : '#f3e8ff',
                          color: active ? '#ffffff' : '#6b21a8',
                        }}
                      >
                        {info.tag}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick 1-click presets when Third-Party Gateway is selected (ADMIN ONLY) */}
          {allowThirdParty && effectiveProvider === 'custom' && (
            <>
              <div className="apikey-preset-row">
                <span style={{ fontSize: 12, fontWeight: 600, color: '#6b21a8' }}>
                  <Sparkles size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  Mẫu điền nhanh 1 chạm:
                </span>
                {GATEWAY_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="apikey-preset-chip"
                    onClick={() => applyPreset(scope, preset)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {isStaticWebBrowser && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: '#fff7ed',
                    border: '1px solid #fdba74',
                    color: '#9a3412',
                    fontSize: 12.5,
                    lineHeight: 1.55,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ flex: 1, minWidth: 240 }}>
                    <strong>Lưu ý quan trọng khi chạy trên Trình duyệt Web (github.io):</strong>{' '}
                    Các cổng ngoài như <code>kingofapi.store</code> thường chặn kết nối trực tiếp từ
                    trình duyệt (lỗi CORS <code>Failed to fetch</code>). Để dùng{' '}
                    <strong>KingOfAPI không bị chặn CORS</strong>, bạn chỉ cần cài{' '}
                    <strong>Chrome Extension NCH-AgentTranslate v1.8.0</strong> (dùng ngay trên Web)
                    hoặc mở <strong>App Windows (.exe) / macOS (.dmg) / Android (.apk) v1.8.0</strong>!
                  </div>
                  <a
                    href={RELEASES_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn--primary btn--sm"
                    style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}
                  >
                    <Download size={13} /> Tải Extension / App v1.8.0
                  </a>
                </div>
              )}
            </>
          )}

          {/* Step 2: Clean Spacious Fields */}
          <div className="apikey-form-grid">
            {allowThirdParty && effectiveProvider === 'custom' && (
              <div className="field">
                <label>Base URL cổng API (copy từ mục Quickstart của nhà cung cấp)</label>
                <input
                  id={`input-baseurl-${scope}`}
                  value={w.baseUrl}
                  onChange={(e) => patchWizard(scope, { baseUrl: e.target.value })}
                  placeholder="VD: https://api.kingofapi.store"
                />
              </div>
            )}

            <div className="field">
              <label>
                Dán API Key ({keyHint})
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id={`input-add-${scope}-${effectiveProvider}`}
                  type={w.showSecret ? 'text' : 'password'}
                  value={w.apiKey}
                  onChange={(e) => patchWizard(scope, { apiKey: e.target.value })}
                  placeholder={`Dán mã API Key vào đây...`}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => patchWizard(scope, { showSecret: !w.showSecret })}
                  title={w.showSecret ? 'Ẩn API Key' : 'Hiện API Key để kiểm tra'}
                >
                  {w.showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>

            <div className="field">
              <label>Tên Model muốn dùng (chọn gợi ý hoặc gõ trực tiếp)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  list={datalistId}
                  value={w.model}
                  onChange={(e) => patchWizard(scope, { model: e.target.value })}
                  placeholder={`VD: ${meta.defaultTextModel}`}
                  style={{ flex: 1 }}
                />
                {allowThirdParty && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={discoveringScope === scope}
                    onClick={() => void handleDiscoverModels(scope)}
                    title="Tự tải danh sách mã Model thật từ cổng API"
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    <Download size={13} />
                    {discoveringScope === scope ? 'Đang tải...' : 'Tải Model'}
                  </button>
                )}
              </div>
              <datalist id={datalistId}>
                {suggestedModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          </div>

          {/* Helpful 1-click redirect if Admin pasted a third-party sk-... key into Google Gemini */}
          {isGeminiWithSkKey && (
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 9,
                background: '#fffbeb',
                border: '1px solid #fcd34d',
                color: '#92400e',
                fontSize: 12.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <span>
                Phát hiện mã <code>sk-...</code> là Key từ bên thứ 3 (như KingOfAPI), không phải Key
                gốc <code>AIza...</code> của Google AI Studio.
              </span>
              <button
                type="button"
                className="btn btn--sm"
                style={{ background: '#6d28d9', color: '#fff', borderColor: '#6d28d9' }}
                onClick={() =>
                  patchWizard(scope, {
                    provider: 'custom',
                    baseUrl: 'https://api.kingofapi.store',
                    model: 'gemini-4-neon',
                    label: 'KingOfAPI Gemini 4 Neon',
                  })
                }
              >
                Chuyển sang KingOfAPI (giữ nguyên Key)
              </button>
            </div>
          )}

          {/* Discovered models dropdown + status (ADMIN ONLY) */}
          {discoverNote && (
            <div
              className={`notice-banner ${discoverNote.ok ? '' : 'notice-banner--error'}`}
              style={{ padding: '7px 10px', fontSize: 12.5, margin: 0 }}
            >
              <span>{discoverNote.text}</span>
            </div>
          )}

          {liveModels.length > 0 && (
            <div className="field">
              <label style={{ color: '#6b21a8' }}>
                Chọn nhanh trong {liveModels.length} Model tìm thấy từ cổng API:
              </label>
              <select
                value={w.model}
                onChange={(e) => patchWizard(scope, { model: e.target.value })}
              >
                <option value="">-- Chọn Model --</option>
                {liveModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Optional Advanced settings (collapsed by default to keep UI super clean!) */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              className="btn btn--sm"
              style={{ background: 'transparent', color: 'var(--ink-muted)' }}
              onClick={() => patchWizard(scope, { showAdvanced: !w.showAdvanced })}
            >
              {allowThirdParty
                ? 'Tùy chọn nâng cao (Tên gợi nhớ · Định dạng API)'
                : 'Tùy chọn nâng cao (Tên gợi nhớ)'}
              {w.showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            <button
              id={`btn-add-${scope}-${effectiveProvider}`}
              type="button"
              className="btn btn--primary"
              disabled={submittingScope === scope}
              onClick={() => void handleAddAndTest(scope)}
            >
              <Plus size={15} />
              {submittingScope === scope ? 'Đang thêm & kiểm tra...' : 'Thêm Key & Kiểm tra kết nối ngay'}
            </button>
          </div>

          {w.showAdvanced && (
            <div className="apikey-form-grid" style={{ paddingTop: 8, borderTop: '1px dashed var(--border-subtle)' }}>
              <div className="field">
                <label>Tên gợi nhớ (tùy chọn)</label>
                <input
                  value={w.label}
                  onChange={(e) => patchWizard(scope, { label: e.target.value })}
                  placeholder={
                    allowThirdParty ? 'VD: KingOfAPI Gemini Neon #1' : 'VD: Gemini cá nhân #1'
                  }
                />
              </div>
              {allowThirdParty && (
                <div className="field">
                  <label>Định dạng giao tiếp API</label>
                  <select
                    value={w.apiFormat}
                    onChange={(e) => patchWizard(scope, { apiFormat: e.target.value as ApiFormat })}
                  >
                    {(Object.keys(API_FORMAT_LABELS) as ApiFormat[]).map((fmt) => (
                      <option key={fmt} value={fmt}>
                        {API_FORMAT_LABELS[fmt]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {allowThirdParty && effectiveProvider !== 'custom' && (
                <div className="field">
                  <label>Base URL riêng (để trống nếu dùng máy chủ chính hãng)</label>
                  <input
                    value={w.baseUrl}
                    onChange={(e) => patchWizard(scope, { baseUrl: e.target.value })}
                    placeholder="VD: https://api.kingofapi.store"
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* ==================== SAVED KEYS LIST ==================== */}
        {keys.length === 0 ? (
          <div
            style={{
              padding: '14px 16px',
              borderRadius: 10,
              border: '1px dashed var(--border-subtle)',
              color: 'var(--ink-muted)',
              fontSize: 13,
              textAlign: 'center',
            }}
          >
            {scope === 'user'
              ? 'Chưa thêm API User bổ sung — tài khoản đang tự động sử dụng API Quản trị mặc định (nếu Quản trị viên đã cấu hình ở Phần 1).'
              : 'Chưa có API Key nào trong kho Quản trị mặc định. Hãy thêm Key đầu tiên ở khung phía trên.'}
          </div>
        ) : (
          <div className="apikey-saved-list">
            {keys.map((k, idx) => {
              const testRes = keyTestResults[k.id];
              const pMeta = AI_PROVIDER_CATALOG[k.provider];
              return (
                <div key={k.id} className="apikey-saved-item">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: '2px 7px',
                          borderRadius: 6,
                          background: '#e2e8f0',
                          color: '#334155',
                        }}
                      >
                        #{idx + 1}
                      </span>
                      <strong style={{ fontSize: 14 }}>{k.label}</strong>
                      <span
                        style={{
                          fontSize: 11.5,
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: k.provider === 'custom' ? '#f3e8ff' : '#e0f2fe',
                          color: k.provider === 'custom' ? '#6b21a8' : '#0369a1',
                          fontWeight: 600,
                        }}
                      >
                        {pMeta.name}
                      </span>
                      {k.maskedKey && (
                        <code style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{k.maskedKey}</code>
                      )}
                    </div>
                    {renderKeyStatusChip(k)}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12, color: '#475569' }}>
                      {k.model && (
                        <span>
                          Model: <strong>{k.model}</strong>
                        </span>
                      )}
                      {allowThirdParty && k.baseUrl && (
                        <span style={{ wordBreak: 'break-all' }}>
                          · Cổng: <code>{k.baseUrl}</code>
                        </span>
                      )}
                      <span>
                        · Đã dùng: <strong>{k.usageCount}</strong> lần
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn--sm"
                        disabled={testingKeyId === k.id}
                        onClick={() => void handleTestKey(k)}
                      >
                        <RefreshCw size={12} />
                        {testingKeyId === k.id ? 'Đang kiểm tra...' : 'Kiểm tra'}
                      </button>
                      {k.status !== 'active' && (
                        <button
                          type="button"
                          className="btn btn--sm"
                          onClick={() => void handleResetStatus(k)}
                        >
                          <RotateCcw size={12} /> Đặt lại
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => void handleToggleEnabled(k)}
                      >
                        {k.enabled ? 'Tắt' : 'Bật'}
                      </button>
                      <button
                        type="button"
                        className="btn btn--sm btn--danger"
                        onClick={() => void handleDeleteKey(k)}
                        title="Xóa API Key"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  {k.lastError && !testRes && (
                    <div
                      className="notice-banner notice-banner--error"
                      style={{ padding: '6px 10px', fontSize: 12, margin: 0 }}
                    >
                      <span>Lỗi gần nhất: {k.lastError}</span>
                    </div>
                  )}

                  {testRes && (
                    <div
                      className={`notice-banner ${testRes.ok ? '' : 'notice-banner--error'}`}
                      style={{ padding: '6px 10px', fontSize: 12, margin: 0 }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 6 }}>
                        {testRes.ok ? (
                          <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                        ) : (
                          <XCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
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
      </div>
    );
  };

  const hasHiddenAdminSystemPool =
    !isAdmin && (pool?.adminProviderCounts.custom?.total ?? 0) > 0;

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

      {/* Runtime connectivity status banner */}
      {isNativeApp ? (
        <div
          className="notice-banner"
          style={{ background: '#ecfdf5', borderColor: '#6ee7b7', color: '#065f46' }}
        >
          <span>
            <CheckCircle2 size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            <strong>
              {shellKind === 'extension'
                ? 'Chrome Extension NCH-AgentTranslate (Không CORS):'
                : `Ứng dụng Cài đặt ${shellKind === 'desktop' ? 'Windows / macOS' : 'Android / iOS'} (Native HTTP):`}
            </strong>{' '}
            {isAdmin ? (
              <>
                Đã bật kết nối trực tiếp không bị trình duyệt chặn CORS — hỗ trợ hoàn hảo{' '}
                <strong>KingOfAPI (Haiku 5.5, Sonnet 5.5, GPT 6.3 Astra)</strong>, Groq Whisper,
                OpenRouter, Gemini, OpenAI, Claude, Grok!
              </>
            ) : (
              <>
                Kết nối trực tiếp ổn định tới các nhà cung cấp AI chính thức (Google Gemini, Groq,
                OpenAI, Anthropic Claude, xAI Grok) hoặc Máy chủ Bệnh viện.
              </>
            )}
          </span>
        </div>
      ) : isStandalone ? (
        <div
          className="notice-banner"
          style={{ background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e3a8a' }}
        >
          <span>
            {isAdmin ? (
              <>
                <strong>Chế độ Web trên Trình duyệt:</strong> Phù hợp dùng ngay với{' '}
                <strong>Google Gemini / Groq chính hãng</strong>. Nếu bạn dùng{' '}
                <strong>API bên thứ 3 (KingOfAPI...)</strong> bị trình duyệt chặn CORS, hãy cài{' '}
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: '#1d4ed8', fontWeight: 700 }}
                >
                  Chrome Extension hoặc App Windows/macOS/Android v1.8.0
                </a>{' '}
                hoặc nhập địa chỉ Máy chủ nội bộ ở phía trên.
              </>
            ) : (
              <>
                <strong>Chế độ Web trên Trình duyệt:</strong> Hỗ trợ kết nối trực tiếp với các hãng AI
                chính thức (Google Gemini, Groq, OpenAI, Anthropic Claude, xAI Grok) hoặc kết nối Máy
                chủ Bệnh viện ở phía trên.
              </>
            )}
          </span>
        </div>
      ) : null}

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
                    Chứa các API Key dùng chung do <strong>Quản trị viên</strong> thêm sẵn (mã hóa{' '}
                    <strong>AES-256-GCM</strong> trên máy chủ). Bạn có thể thêm{' '}
                    <strong>nhiều API Key dự phòng</strong> để tự động chuyển sang Key kế tiếp khi
                    hết hạn mức. Các user đăng nhập sẽ mặc định được dùng nhưng{' '}
                    <strong>không xem được Key</strong>.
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
            renderSimpleWizardAndList('admin', pool?.adminKeys ?? [])
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {hasHiddenAdminSystemPool && (
                <div
                  className="notice-banner"
                  style={{ background: '#ecfdf5', borderColor: '#6ee7b7', color: '#065f46', margin: 0 }}
                >
                  <span>
                    <Lock size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                    <strong>API Quản trị mặc định đã sẵn sàng:</strong> Quản trị viên đã cấu hình nguồn
                    AI dùng chung cho toàn hệ thống — bạn có thể bắt đầu phiên dịch ngay mà không cần
                    thêm Key cá nhân.
                  </span>
                </div>
              )}
              <div className="provider-grid">
                {OFFICIAL_PROVIDER_ORDER.map((pid) => {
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
                        <strong style={{ fontSize: 14.5 }}>{meta.name}</strong>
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
                      <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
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
                {isAdmin ? (
                  <>
                    Tự thêm <strong>nhiều API Key cá nhân</strong> (KingOfAPI, Gemini, Claude, GPT...) để
                    tự động xoay vòng khi hết hạn mức.{' '}
                    <strong>Nếu chưa thêm ở đây, hệ thống mặc định chạy bằng API Quản trị ở Phần 1.</strong>
                  </>
                ) : (
                  <>
                    Tự thêm <strong>nhiều API Key cá nhân chính thức</strong> (Google Gemini, OpenAI,
                    Anthropic Claude, xAI Grok) để tự động xoay vòng khi hết hạn mức.{' '}
                    <strong>Nếu chưa thêm ở đây, hệ thống mặc định chạy bằng API Quản trị ở Phần 1.</strong>
                  </>
                )}
              </p>
            </div>
          </div>

          {renderSimpleWizardAndList('user', pool?.userKeys ?? [])}
        </div>
      )}
    </div>
  );
};
