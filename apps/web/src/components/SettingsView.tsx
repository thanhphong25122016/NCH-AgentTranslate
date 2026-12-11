import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  type AIProviderId,
  type AppSettings,
  type EngineMode,
  type SttProviderId,
  type UserAccount,
} from '@nch/shared';
import {
  api,
  getClientApiKeys,
  getRuntimeMode,
  getStoredServerUrl,
  saveClientApiKey,
  setStoredServerUrl,
} from '../lib/api';

interface SettingsViewProps {
  settings: AppSettings;
  currentUser: UserAccount | null;
  onOpenLogin: () => void;
  onUpdated: (next: AppSettings) => void;
}

const PROVIDER_ORDER: AIProviderId[] = ['gemini', 'openai', 'claude', 'grok', 'custom'];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  currentUser,
  onOpenLogin,
  onUpdated,
}) => {
  const isStandalone = getRuntimeMode() === 'standalone';
  const isAdmin = currentUser?.role === 'admin';
  const [serverUrl, setServerUrl] = useState(getStoredServerUrl());
  const [engineMode, setEngineMode] = useState<EngineMode>(settings.engineMode);
  const [liveProvider, setLiveProvider] = useState<'gemini' | 'openai'>(settings.liveProvider);
  const [sttProvider, setSttProvider] = useState<SttProviderId>(settings.sttProvider);
  const [translationProvider, setTranslationProvider] = useState<AIProviderId>(
    settings.translationProvider
  );
  const [summaryProvider, setSummaryProvider] = useState<AIProviderId>(settings.summaryProvider);
  const [fontSizePx, setFontSizePx] = useState(settings.fontSizePx);
  const [ledTheme, setLedTheme] = useState<'dark' | 'light'>(settings.ledTheme);
  const [saveHistoryLocally, setSaveHistoryLocally] = useState(settings.saveHistoryLocally);

  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<AIProviderId, string>>>({});
  const [clientKeys, setClientKeys] = useState<Partial<Record<AIProviderId, string>>>(() =>
    getClientApiKeys()
  );
  const [saveModeByProvider, setSaveModeByProvider] = useState<
    Record<AIProviderId, 'server' | 'local'>
  >({
    gemini: !isStandalone && isAdmin ? 'server' : 'local',
    openai: !isStandalone && isAdmin ? 'server' : 'local',
    claude: !isStandalone && isAdmin ? 'server' : 'local',
    grok: !isStandalone && isAdmin ? 'server' : 'local',
    custom: !isStandalone && isAdmin ? 'server' : 'local',
  });
  const [modelDrafts, setModelDrafts] = useState<Record<AIProviderId, string>>(() => ({
    gemini: settings.providers.gemini.model,
    openai: settings.providers.openai.model,
    claude: settings.providers.claude.model,
    grok: settings.providers.grok.model,
    custom: settings.providers.custom.model,
  }));

  useEffect(() => {
    setModelDrafts({
      gemini: settings.providers.gemini.model,
      openai: settings.providers.openai.model,
      claude: settings.providers.claude.model,
      grok: settings.providers.grok.model,
      custom: settings.providers.custom.model,
    });
  }, [settings]);

  const [baseUrlDraft, setBaseUrlDraft] = useState(
    settings.providers.custom.baseUrl || 'http://localhost:11434/v1'
  );

  const [testResults, setTestResults] = useState<
    Partial<Record<AIProviderId, { ok: boolean; message: string; latencyMs: number; sample?: string }>>
  >({});
  const [testingProvider, setTestingProvider] = useState<AIProviderId | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const handleSaveAll = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      setStoredServerUrl(serverUrl);
      const providerUpdates: Record<string, Record<string, unknown>> = {};

      for (const pid of PROVIDER_ORDER) {
        const draftKey = keyDrafts[pid]?.trim();
        const update: Record<string, unknown> = {
          model: modelDrafts[pid],
        };
        if (pid === 'custom') {
          update.baseUrl = baseUrlDraft.trim();
        }
        if (draftKey) {
          if (saveModeByProvider[pid] === 'local') {
            saveClientApiKey(pid, draftKey);
          } else {
            update.apiKey = draftKey;
          }
        }
        providerUpdates[pid] = update;
      }

      const updated = await api.updateSettings({
        engineMode,
        liveProvider,
        sttProvider,
        translationProvider,
        summaryProvider,
        fontSizePx,
        ledTheme,
        saveHistoryLocally,
        providerUpdates,
      });

      setKeyDrafts({});
      setClientKeys(getClientApiKeys());
      onUpdated(updated);
      setStatusMsg(
        isStandalone
          ? 'Đã lưu cấu hình & API Key trên trình duyệt này. Có thể bắt đầu phiên dịch ngay!'
          : 'Đã lưu cấu hình hệ thống & mã hóa API Key an toàn.'
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Lỗi lưu cấu hình');
    } finally {
      setSaving(false);
    }
  };

  const handleTestProvider = async (pid: AIProviderId) => {
    setTestingProvider(pid);
    try {
      const draftKey = keyDrafts[pid]?.trim();
      const res = await api.testProvider({
        provider: pid,
        apiKey: draftKey || clientKeys[pid],
        model: modelDrafts[pid],
        baseUrl: pid === 'custom' ? baseUrlDraft.trim() : undefined,
      });
      const extraHint =
        res.ok && draftKey ? ' (Nhớ bấm "Lưu tất cả cài đặt" ở góc trên phải để lưu Key)' : '';
      setTestResults((prev) => ({
        ...prev,
        [pid]: {
          ok: res.ok,
          message: `${res.message}${extraHint}`,
          latencyMs: res.latencyMs,
          sample: res.sampleReply,
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [pid]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Lỗi kiểm tra kết nối',
          latencyMs: 0,
        },
      }));
    } finally {
      setTestingProvider(null);
    }
  };

  const handleClearServerKey = async (pid: AIProviderId) => {
    const updated = await api.updateSettings({
      providerUpdates: { [pid]: { apiKey: null } },
    });
    saveClientApiKey(pid, '');
    setClientKeys(getClientApiKeys());
    onUpdated(updated);
    setStatusMsg(`Đã xóa API Key của ${AI_PROVIDER_CATALOG[pid].name}.`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-card">
        <div className="page-header">
          <div>
            <h2 className="page-title">Cấu hình Động cơ AI & Máy chủ Trung tâm</h2>
            <p className="page-desc">
              Lựa chọn chế độ phiên dịch, kết nối API Key cho Google Gemini, OpenAI GPT, Anthropic Claude, xAI Grok hoặc máy chủ AI nội bộ.
            </p>
          </div>
          <button
            id="btn-save-settings"
            type="button"
            className="btn btn--primary"
            disabled={saving}
            onClick={() => void handleSaveAll()}
          >
            <Save size={15} />
            {saving ? 'Đang lưu...' : 'Lưu tất cả cài đặt'}
          </button>
        </div>

        {statusMsg && (
          <div className="notice-banner" style={{ marginBottom: 14 }}>
            <span>{statusMsg}</span>
          </div>
        )}

        <div className="form-grid" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>Chế độ động cơ phiên dịch</label>
            <select
              id="select-engine-mode"
              value={engineMode}
              onChange={(e) => setEngineMode(e.target.value as EngineMode)}
            >
              <option value="live_direct">
                Live Siêu tốc (Gemini 4 Live Translate / OpenAI Realtime)
              </option>
              <option value="expert_pipeline">
                Chuyên gia Y khoa (Tách bước Nghe + Dịch bằng Claude / GPT / Gemini / Grok)
              </option>
            </select>
          </div>

          {engineMode === 'live_direct' ? (
            <div className="field">
              <label>Hãng AI luồng âm thanh trực tiếp</label>
              <select
                value={liveProvider}
                onChange={(e) => setLiveProvider(e.target.value as 'gemini' | 'openai')}
              >
                <option value="gemini">Google Gemini (gemini-4-live-translate — Khuyên dùng)</option>
                <option value="openai">OpenAI Realtime (gpt-realtime-2.1-mini)</option>
              </select>
            </div>
          ) : (
            <>
              <div className="field">
                <label>Bộ nghe giọng nói (Speech-to-Text)</label>
                <select
                  value={sttProvider}
                  onChange={(e) => setSttProvider(e.target.value as SttProviderId)}
                >
                  <option value="gemini">Google Gemini Audio (Khuyên dùng, có Free Tier)</option>
                  <option value="openai">OpenAI Transcribe (gpt-4o-mini-transcribe)</option>
                  <option value="browser">Nhận diện trình duyệt (Miễn phí, ghép được với Claude/Grok)</option>
                </select>
              </div>
              <div className="field">
                <label>AI dịch thuật Y khoa</label>
                <select
                  value={translationProvider}
                  onChange={(e) => setTranslationProvider(e.target.value as AIProviderId)}
                >
                  {PROVIDER_ORDER.map((id) => (
                    <option key={id} value={id}>
                      {AI_PROVIDER_CATALOG[id].name}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          <div className="field">
            <label>AI tạo Tóm tắt Biên bản hội thảo</label>
            <select
              value={summaryProvider}
              onChange={(e) => setSummaryProvider(e.target.value as AIProviderId)}
            >
              {PROVIDER_ORDER.map((id) => (
                <option key={id} value={id}>
                  {AI_PROVIDER_CATALOG[id].name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="form-grid" style={{ paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
          <div className="field">
            <label>
              <Server size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
              Địa chỉ Máy chủ Bệnh viện (để trống nếu đang mở trực tiếp từ Web máy chủ)
            </label>
            <input
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="VD: https://translate.benhviennhi.org.vn (dùng cho app Windows / APK)"
            />
          </div>
          <div className="field">
            <label>Cỡ chữ bản dịch Tiếng Việt ({fontSizePx}px)</label>
            <input
              type="range"
              min={18}
              max={42}
              value={fontSizePx}
              onChange={(e) => setFontSizePx(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label>Nền mặc định Màn hình chiếu LED</label>
            <select value={ledTheme} onChange={(e) => setLedTheme(e.target.value as 'dark' | 'light')}>
              <option value="dark">Nền tối tương phản cao (Chống chói hội trường)</option>
              <option value="light">Nền sáng Y khoa</option>
            </select>
          </div>
          <div className="field" style={{ justifyContent: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={saveHistoryLocally}
                onChange={(e) => setSaveHistoryLocally(e.target.checked)}
              />
              <span>Lưu biên bản phiên dịch vào cơ sở dữ liệu máy chủ</span>
            </label>
            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              Tắt tùy chọn này nếu cần chế độ ẩn danh tuyệt đối cho ca hội chẩn mật.
            </span>
          </div>
        </div>
      </div>

      <div className="page-card">
        <div className="page-header" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="page-title" style={{ fontSize: 17 }}>
              <KeyRound size={17} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              Quản lý API Key Đa hãng AI (Gemini · GPT · Claude · Grok · Nội bộ)
            </h3>
            <p className="page-desc">
              Lưu ý: Do quy định của các hãng AI, ứng dụng kết nối qua <strong>API Key</strong> thay vì đăng nhập tài khoản web cá nhân. Key lưu trên máy chủ được mã hóa <strong>AES-256-GCM</strong> và không bao giờ lộ ra trình duyệt.
            </p>
          </div>
          {!isAdmin && (
            <button type="button" className="btn btn--sm" onClick={onOpenLogin}>
              <ShieldCheck size={14} /> Đăng nhập Quản trị để sửa Key máy chủ
            </button>
          )}
        </div>

        <div className="provider-grid">
          {PROVIDER_ORDER.map((pid) => {
            const meta = AI_PROVIDER_CATALOG[pid];
            const status = settings.providers[pid];
            const hasLocal = Boolean(clientKeys[pid]);
            const configured = status.hasServerKey || hasLocal || pid === 'custom';
            const test = testResults[pid];

            return (
              <div
                key={pid}
                className={`provider-card ${configured ? 'provider-card--configured' : ''}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong style={{ fontSize: 15 }}>{meta.name}</strong>
                  <span
                    className={`status-chip ${configured ? '' : 'status-chip--warn'}`}
                    style={{ fontSize: 11.5, padding: '3px 9px' }}
                  >
                    {status.hasServerKey ? (
                      <>
                        <ShieldCheck size={12} /> Key máy chủ ({status.maskedKey})
                      </>
                    ) : hasLocal ? (
                      'Key cá nhân (Trình duyệt)'
                    ) : pid === 'custom' ? (
                      'Tùy chọn nội bộ'
                    ) : (
                      'Chưa nhập Key'
                    )}
                  </span>
                </div>

                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                  {meta.descriptionVi}
                </p>

                <div className="field">
                  <label>Mô hình mặc định</label>
                  <select
                    value={modelDrafts[pid]}
                    onChange={(e) =>
                      setModelDrafts((prev) => ({ ...prev, [pid]: e.target.value }))
                    }
                  >
                    {meta.availableTextModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>

                {pid === 'custom' && (
                  <div className="field">
                    <label>Địa chỉ Base URL (OpenAI-compatible)</label>
                    <input
                      value={baseUrlDraft}
                      onChange={(e) => setBaseUrlDraft(e.target.value)}
                      placeholder="http://localhost:11434/v1"
                    />
                  </div>
                )}

                <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label>API Key ({meta.keyPrefixHint})</label>
                    <a
                      href={meta.keyGuideUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ fontSize: 12, color: 'var(--teal-700)', display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}
                    >
                      Lấy Key <ExternalLink size={11} />
                    </a>
                  </div>
                  <input
                    id={`input-apikey-${pid}`}
                    type="password"
                    value={keyDrafts[pid] ?? ''}
                    onChange={(e) =>
                      setKeyDrafts((prev) => ({ ...prev, [pid]: e.target.value }))
                    }
                    placeholder={
                      status.hasServerKey
                        ? 'Đã lưu mã hóa trên máy chủ (nhập để thay thế)'
                        : `Dán API Key ${meta.name} vào đây...`
                    }
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {isStandalone ? (
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      Lưu cục bộ trên trình duyệt này
                    </span>
                  ) : (
                    <select
                      value={saveModeByProvider[pid]}
                      onChange={(e) =>
                        setSaveModeByProvider((prev) => ({
                          ...prev,
                          [pid]: e.target.value as 'server' | 'local',
                        }))
                      }
                      style={{ fontSize: 12, padding: '5px 8px', borderRadius: 8, border: '1px solid var(--border-strong)' }}
                    >
                      <option value="server">Lưu mã hóa trên Máy chủ (dùng chung)</option>
                      <option value="local">Chỉ lưu trên máy cá nhân này</option>
                    </select>
                  )}

                  <div style={{ display: 'flex', gap: 6 }}>
                    {(status.hasServerKey || hasLocal) && (
                      <button
                        type="button"
                        className="btn btn--sm btn--danger"
                        onClick={() => void handleClearServerKey(pid)}
                      >
                        Xóa Key
                      </button>
                    )}
                    <button
                      id={`btn-test-${pid}`}
                      type="button"
                      className="btn btn--sm"
                      disabled={testingProvider === pid}
                      onClick={() => void handleTestProvider(pid)}
                    >
                      <RefreshCw size={13} />
                      {testingProvider === pid ? 'Đang thử...' : 'Kiểm tra'}
                    </button>
                  </div>
                </div>

                {test && (
                  <div
                    className={`notice-banner ${test.ok ? '' : 'notice-banner--error'}`}
                    style={{ padding: '7px 10px', fontSize: 12 }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {test.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                      {test.message}
                      {test.ok && ` (${test.latencyMs}ms)`}
                      {test.sample ? ` — "${test.sample}"` : ''}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
