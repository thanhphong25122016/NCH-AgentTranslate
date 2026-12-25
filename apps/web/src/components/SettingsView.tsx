import React, { useEffect, useState } from 'react';
import { Save, Server } from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  MAX_UTTERANCE_MS_MAX,
  MAX_UTTERANCE_MS_MIN,
  NOISE_SENSITIVITY_CONFIG,
  OFFICIAL_AI_PROVIDERS,
  SILENCE_PAUSE_MS_MAX,
  SILENCE_PAUSE_MS_MIN,
  SPEECH_PACE_PRESETS,
  STT_SLOW_THRESHOLD_MS_DEFAULT,
  TRANSLATION_QUALITY_MODES,
  type AIProviderId,
  type AppSettings,
  type EngineMode,
  type NoiseSensitivity,
  type SpeechPacePreset,
  type SttProviderId,
  type TranslationQualityMode,
  type UserAccount,
} from '@nch/shared';
import { api, getStoredServerUrl, setStoredServerUrl } from '../lib/api';
import { listSpeechVoices, type SpeechVoiceOption } from '../lib/audioPlayer';
import { ApiKeyPoolPanel } from './ApiKeyPoolPanel';

interface SettingsViewProps {
  settings: AppSettings;
  currentUser: UserAccount | null;
  onOpenLogin: () => void;
  onUpdated: (next: AppSettings) => void;
}

const ADMIN_PROVIDER_ORDER: AIProviderId[] = ['gemini', 'openai', 'groq', 'claude', 'grok', 'custom'];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  currentUser,
  onOpenLogin,
  onUpdated,
}) => {
  const isAdmin = currentUser?.role === 'admin';
  const visibleProviders: AIProviderId[] = isAdmin
    ? ADMIN_PROVIDER_ORDER
    : [...OFFICIAL_AI_PROVIDERS];

  const [serverUrl, setServerUrl] = useState(getStoredServerUrl());
  const [engineMode, setEngineMode] = useState<EngineMode>(settings.engineMode);
  const [liveProvider, setLiveProvider] = useState<'gemini' | 'openai'>(settings.liveProvider);
  const [sttProvider, setSttProvider] = useState<SttProviderId>(settings.sttProvider);
  const [groqSttEnabled, setGroqSttEnabled] = useState<boolean>(settings.groqSttEnabled ?? false);
  const [groqSttAutoFallback, setGroqSttAutoFallback] = useState<boolean>(
    settings.groqSttAutoFallback ?? true
  );
  const [sttSlowThresholdMs, setSttSlowThresholdMs] = useState<number>(
    settings.sttSlowThresholdMs ?? STT_SLOW_THRESHOLD_MS_DEFAULT
  );
  const [translationProvider, setTranslationProvider] = useState<AIProviderId>(
    settings.translationProvider
  );
  const [translationQualityMode, setTranslationQualityMode] = useState<TranslationQualityMode>(
    settings.translationQualityMode ?? 'fast'
  );
  const [singlePassGeminiAudio, setSinglePassGeminiAudio] = useState<boolean>(
    settings.singlePassGeminiAudio ?? true
  );
  const [sessionHotwords, setSessionHotwords] = useState<string>(settings.sessionHotwords ?? '');
  const [summaryProvider, setSummaryProvider] = useState<AIProviderId>(settings.summaryProvider);
  const [speechPacePreset, setSpeechPacePreset] = useState<SpeechPacePreset>(
    settings.speechPacePreset ?? 'balanced'
  );
  const [silencePauseMs, setSilencePauseMs] = useState(settings.silencePauseMs ?? 1050);
  const [maxUtteranceMs, setMaxUtteranceMs] = useState(settings.maxUtteranceMs ?? 13000);
  const [noiseSensitivity, setNoiseSensitivity] = useState<NoiseSensitivity>(
    settings.noiseSensitivity ?? 'normal'
  );
  const [enableTts, setEnableTts] = useState(settings.enableTts);
  const [ttsRate, setTtsRate] = useState(settings.ttsRate ?? 1.0);
  const [ttsVoice, setTtsVoice] = useState(settings.ttsVoice || 'default');
  const [voices, setVoices] = useState<SpeechVoiceOption[]>(() => listSpeechVoices());
  const [fontSizePx, setFontSizePx] = useState(settings.fontSizePx);
  const [ledTheme, setLedTheme] = useState<'dark' | 'light'>(settings.ledTheme);
  const [saveHistoryLocally, setSaveHistoryLocally] = useState(settings.saveHistoryLocally);

  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    const refreshVoices = () => setVoices(listSpeechVoices());
    refreshVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
      return () => {
        window.speechSynthesis.removeEventListener?.('voiceschanged', refreshVoices);
      };
    }
    return undefined;
  }, []);

  useEffect(() => {
    setEngineMode(settings.engineMode);
    setLiveProvider(settings.liveProvider);
    setSttProvider(settings.sttProvider);
    setGroqSttEnabled(settings.groqSttEnabled ?? false);
    setGroqSttAutoFallback(settings.groqSttAutoFallback ?? true);
    setSttSlowThresholdMs(settings.sttSlowThresholdMs ?? STT_SLOW_THRESHOLD_MS_DEFAULT);
    setTranslationProvider(settings.translationProvider);
    setTranslationQualityMode(settings.translationQualityMode ?? 'fast');
    setSinglePassGeminiAudio(settings.singlePassGeminiAudio ?? true);
    setSessionHotwords(settings.sessionHotwords ?? '');
    setSummaryProvider(settings.summaryProvider);
    setSpeechPacePreset(settings.speechPacePreset ?? 'balanced');
    setSilencePauseMs(settings.silencePauseMs ?? 1050);
    setMaxUtteranceMs(settings.maxUtteranceMs ?? 13000);
    setNoiseSensitivity(settings.noiseSensitivity ?? 'normal');
    setEnableTts(settings.enableTts);
    setTtsRate(settings.ttsRate ?? 1.0);
    setTtsVoice(settings.ttsVoice || 'default');
    setFontSizePx(settings.fontSizePx);
    setLedTheme(settings.ledTheme);
    setSaveHistoryLocally(settings.saveHistoryLocally);
  }, [settings]);

  const handleSelectPacePreset = (next: SpeechPacePreset) => {
    setSpeechPacePreset(next);
    if (next !== 'custom') {
      setSilencePauseMs(SPEECH_PACE_PRESETS[next].silencePauseMs);
      setMaxUtteranceMs(SPEECH_PACE_PRESETS[next].maxUtteranceMs);
    }
  };

  const handleSaveGeneral = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const prevServer = getStoredServerUrl();
      setStoredServerUrl(serverUrl);
      if (prevServer !== serverUrl.trim().replace(/\/+$/, '')) {
        setStatusMsg(
          'Đã lưu địa chỉ Máy chủ Bệnh viện. Hãy tải lại ứng dụng để kết nối tới máy chủ mới.'
        );
      }

      if (!currentUser) {
        if (prevServer === serverUrl.trim().replace(/\/+$/, '')) {
          setStatusMsg(
            'Đã lưu địa chỉ Máy chủ. Hãy đăng nhập tài khoản để lưu cấu hình động cơ AI & quản lý API Key.'
          );
        }
        return;
      }

      const updated = await api.updateSettings({
        engineMode,
        liveProvider,
        sttProvider,
        groqSttEnabled,
        groqSttAutoFallback,
        sttSlowThresholdMs,
        translationProvider,
        translationQualityMode,
        singlePassGeminiAudio,
        sessionHotwords,
        summaryProvider,
        speechPacePreset,
        silencePauseMs,
        maxUtteranceMs,
        noiseSensitivity,
        enableTts,
        ttsRate,
        ttsVoice,
        fontSizePx,
        ledTheme,
        saveHistoryLocally,
      });

      onUpdated(updated);
      setStatusMsg('Đã lưu cấu hình Động cơ AI, Groq Whisper, Nhịp nghe & Giao diện thành công.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Lỗi lưu cấu hình');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-card">
        <div className="page-header">
          <div>
            <h2 className="page-title">Cấu hình Động cơ AI & Máy chủ Trung tâm</h2>
            <p className="page-desc">
              Chọn chế độ phiên dịch, bộ nghe Groq Whisper (có tự chuyển dự phòng khi chậm/quá tải),
              chế độ chất lượng dịch (Haiku 5.5 / Sonnet 5.5 / GPT 6.3 Astra), từ khóa hội thảo và
              quản lý kho 2 tầng API Key.
            </p>
          </div>
          <button
            id="btn-save-settings"
            type="button"
            className="btn btn--primary"
            disabled={saving}
            onClick={() => void handleSaveGeneral()}
          >
            <Save size={15} />
            {saving ? 'Đang lưu...' : 'Lưu cài đặt chung'}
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
              disabled={!currentUser}
              onChange={(e) => setEngineMode(e.target.value as EngineMode)}
            >
              <option value="live_direct">
                {isAdmin
                  ? 'Live Siêu tốc (Gemini 4 Live / Dịch gộp 1 lượt — tự ghép Hybrid khi có KingOfAPI/Groq)'
                  : 'Live Siêu tốc (Gemini 4 Live / Dịch gộp 1 lượt / OpenAI Realtime)'}
              </option>
              <option value="expert_pipeline">
                {isAdmin
                  ? 'Chuyên gia Y khoa · Lai 2 tầng (Groq/Gemini/OpenAI Nghe + KingOfAPI Claude/GPT Astra Dịch)'
                  : 'Chuyên gia Y khoa · Lai 2 tầng (Groq/Gemini/OpenAI Nghe + Claude/GPT/Gemini Dịch)'}
              </option>
            </select>
          </div>

          <div className="field">
            <label>Chế độ chất lượng dịch mặc định (đổi nhanh ngay trên màn hình Cabin)</label>
            <select
              id="select-quality-mode"
              value={translationQualityMode}
              disabled={!currentUser}
              onChange={(e) => setTranslationQualityMode(e.target.value as TranslationQualityMode)}
            >
              {(
                ['fast', 'academic', 'executive', 'custom_model'] as TranslationQualityMode[]
              ).map((m) => (
                <option key={m} value={m}>
                  {TRANSLATION_QUALITY_MODES[m].labelVi}
                </option>
              ))}
            </select>
          </div>

          {engineMode === 'live_direct' ? (
            <div className="field">
              <label>Hãng AI luồng âm thanh trực tiếp</label>
              <select
                value={liveProvider}
                disabled={!currentUser}
                onChange={(e) => setLiveProvider(e.target.value as 'gemini' | 'openai')}
              >
                <option value="gemini">Google Gemini (gemini-4-live-translate / Dịch gộp 1 lượt)</option>
                <option value="openai">OpenAI Realtime (gpt-realtime-2.1-mini)</option>
              </select>
            </div>
          ) : (
            <>
              <div className="field">
                <label>Bộ nghe giọng nói chính (Speech-to-Text)</label>
                <select
                  value={sttProvider}
                  disabled={!currentUser}
                  onChange={(e) => {
                    const next = e.target.value as SttProviderId;
                    setSttProvider(next);
                    if (next === 'groq' && !groqSttEnabled) setGroqSttEnabled(true);
                  }}
                >
                  <option value="groq">
                    Groq Whisper Large v3 Turbo (~0.4s/câu — Nghe siêu tốc, tiếng Việt &amp; Anh chuẩn)
                  </option>
                  <option value="gemini">Google Gemini Audio (Nhận tiếng Việt chuẩn, dùng Key Gemini)</option>
                  <option value="openai">OpenAI Transcribe (gpt-4o-mini-transcribe)</option>
                  <option value="browser">
                    {isAdmin
                      ? 'Nhận diện trình duyệt (Miễn phí, ghép nhanh với KingOfAPI / Claude / GPT)'
                      : 'Nhận diện trình duyệt (Miễn phí, ghép nhanh với Claude / Gemini / GPT / Grok)'}
                  </option>
                </select>
              </div>
              <div className="field">
                <label>AI dịch thuật Y khoa</label>
                <select
                  value={translationProvider}
                  disabled={!currentUser}
                  onChange={(e) => setTranslationProvider(e.target.value as AIProviderId)}
                >
                  {!isAdmin && translationProvider === 'custom' && (
                    <option value="custom">Mặc định hệ thống (Quản trị viên cấu hình)</option>
                  )}
                  {visibleProviders.map((id) => (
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
              disabled={!currentUser}
              onChange={(e) => setSummaryProvider(e.target.value as AIProviderId)}
            >
              {!isAdmin && summaryProvider === 'custom' && (
                <option value="custom">Mặc định hệ thống (Quản trị viên cấu hình)</option>
              )}
              {visibleProviders.map((id) => (
                <option key={id} value={id}>
                  {AI_PROVIDER_CATALOG[id].name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* v1.7.0 Groq Whisper Auto-Fallback, Single-Pass & Session Hotwords */}
        <div
          className="form-grid"
          style={{ paddingTop: 12, paddingBottom: 12, borderTop: '1px solid var(--border-subtle)' }}
        >
          <div className="field" style={{ justifyContent: 'center', gap: 6 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={groqSttEnabled}
                disabled={!currentUser}
                onChange={(e) => setGroqSttEnabled(e.target.checked)}
              />
              <span>
                Bật sử dụng <strong>Groq Whisper</strong> (<code>whisper-large-v3-turbo</code>)
              </span>
            </label>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                cursor: groqSttEnabled ? 'pointer' : 'not-allowed',
                opacity: groqSttEnabled ? 1 : 0.55,
              }}
            >
              <input
                type="checkbox"
                checked={groqSttAutoFallback}
                disabled={!currentUser || !groqSttEnabled}
                onChange={(e) => setGroqSttAutoFallback(e.target.checked)}
              />
              <span>
                Tự động chuyển sang Groq Whisper khi Gemini/OpenAI quá tải hoặc phản hồi chậm
              </span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={singlePassGeminiAudio}
                disabled={!currentUser}
                onChange={(e) => setSinglePassGeminiAudio(e.target.checked)}
              />
              <span>Gộp 1 lượt Gemini Audio → Song ngữ (cắt ~40–50% độ trễ khi dùng Gemini)</span>
            </label>
          </div>

          <div className="field">
            <label>Ngưỡng coi là STT phản hồi chậm ({(sttSlowThresholdMs / 1000).toFixed(1)} giây)</label>
            <input
              type="range"
              min={1500}
              max={10000}
              step={500}
              value={sttSlowThresholdMs}
              disabled={!currentUser || !groqSttEnabled || !groqSttAutoFallback}
              onChange={(e) => setSttSlowThresholdMs(Number(e.target.value))}
            />
            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              Nếu Gemini/OpenAI không trả lời sau mốc này, Groq Whisper lập tức chạy song song để
              lấy kết quả nhanh nhất.
            </span>
          </div>

          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>Tên riêng &amp; Ngữ cảnh buổi hội thảo mặc định (Hotwords)</label>
            <textarea
              rows={2}
              value={sessionHotwords}
              disabled={!currentUser}
              onChange={(e) => setSessionHotwords(e.target.value)}
              placeholder="VD: VPBank, Bệnh viện Nhi Trung ương (Vietnam National Children's Hospital), GS.TS Trần Minh Điển, KPMG Consulting, Bệnh án điện tử..."
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid var(--border-subtle)',
                fontFamily: 'inherit',
                fontSize: 13,
              }}
            />
          </div>
        </div>

        {/* Audio VAD, Noise Sensitivity & TTS section */}
        <div
          className="form-grid"
          style={{ paddingTop: 12, paddingBottom: 12, borderTop: '1px solid var(--border-subtle)' }}
        >
          <div className="field">
            <label>Chế độ nhịp nghe & ngắt nghỉ lời (VAD)</label>
            <select
              value={speechPacePreset}
              disabled={!currentUser}
              onChange={(e) => handleSelectPacePreset(e.target.value as SpeechPacePreset)}
            >
              <option value="fast">{SPEECH_PACE_PRESETS.fast.labelVi} — 0.65s / tối đa 8s</option>
              <option value="balanced">
                {SPEECH_PACE_PRESETS.balanced.labelVi} — 1.05s / tối đa 13s
              </option>
              <option value="slow">{SPEECH_PACE_PRESETS.slow.labelVi} — 1.65s / tối đa 20s</option>
              <option value="custom">Tùy chỉnh chi tiết</option>
            </select>
          </div>

          <div className="field">
            <label>Thời gian chờ ngắt câu ({(silencePauseMs / 1000).toFixed(2)} giây)</label>
            <input
              type="range"
              min={SILENCE_PAUSE_MS_MIN}
              max={SILENCE_PAUSE_MS_MAX}
              step={50}
              value={silencePauseMs}
              disabled={!currentUser}
              onChange={(e) => {
                setSpeechPacePreset('custom');
                setSilencePauseMs(Number(e.target.value));
              }}
            />
          </div>

          <div className="field">
            <label>Độ dài tối đa mỗi đoạn dịch ({Math.round(maxUtteranceMs / 1000)} giây)</label>
            <input
              type="range"
              min={MAX_UTTERANCE_MS_MIN}
              max={MAX_UTTERANCE_MS_MAX}
              step={1000}
              value={maxUtteranceMs}
              disabled={!currentUser}
              onChange={(e) => {
                setSpeechPacePreset('custom');
                setMaxUtteranceMs(Number(e.target.value));
              }}
            />
          </div>

          <div className="field">
            <label>Độ nhạy Micro / Lọc ồn hội trường</label>
            <select
              value={noiseSensitivity}
              disabled={!currentUser}
              onChange={(e) => setNoiseSensitivity(e.target.value as NoiseSensitivity)}
            >
              {(['quiet', 'normal', 'noisy'] as NoiseSensitivity[]).map((lvl) => (
                <option key={lvl} value={lvl}>
                  {NOISE_SENSITIVITY_CONFIG[lvl].labelVi}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Tốc độ đọc giọng nói TTS ({ttsRate.toFixed(2)}x)</label>
            <input
              type="range"
              min={0.8}
              max={1.4}
              step={0.05}
              value={Math.max(0.8, Math.min(1.4, ttsRate))}
              disabled={!currentUser}
              onChange={(e) => setTtsRate(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label>Giọng đọc TTS ưu tiên</label>
            <select
              value={ttsVoice}
              disabled={!currentUser}
              onChange={(e) => setTtsVoice(e.target.value)}
            >
              <option value="default">Mặc định tự chọn theo ngôn ngữ đích</option>
              {voices.map((v) => (
                <option key={`${v.name}-${v.lang}`} value={v.name}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="form-grid" style={{ paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
          <div className="field">
            <label>
              <Server size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
              Địa chỉ Máy chủ Bệnh viện (để đồng bộ tài khoản & chia sẻ bảo mật API Quản trị cho nhiều thiết bị)
            </label>
            <input
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="VD: https://translate.benhviennhi.org.vn (để trống nếu dùng độc lập)"
            />
          </div>
          <div className="field">
            <label>Cỡ chữ bản dịch Tiếng Việt ({fontSizePx}px)</label>
            <input
              type="range"
              min={16}
              max={48}
              value={fontSizePx}
              disabled={!currentUser}
              onChange={(e) => setFontSizePx(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label>Nền mặc định Màn hình chiếu LED</label>
            <select
              value={ledTheme}
              disabled={!currentUser}
              onChange={(e) => setLedTheme(e.target.value as 'dark' | 'light')}
            >
              <option value="dark">Nền tối tương phản cao (Chống chói hội trường)</option>
              <option value="light">Nền sáng Y khoa</option>
            </select>
          </div>
          <div className="field" style={{ justifyContent: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={saveHistoryLocally}
                disabled={!currentUser}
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

      {/* 2-Section Multi-Key API Pool Management (with strict guest lock & admin privacy) */}
      <ApiKeyPoolPanel
        currentUser={currentUser}
        settings={settings}
        onOpenLogin={onOpenLogin}
        onSettingsUpdated={onUpdated}
      />
    </div>
  );
};
