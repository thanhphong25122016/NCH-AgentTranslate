import React, { useEffect, useRef, useState } from 'react';
import { Check, Cpu, Sparkles, Tag, Zap } from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  resolveModelForQualityMode,
  TRANSLATION_QUALITY_MODES,
  type AIProviderId,
  type SttProviderId,
  type TranslationQualityMode,
} from '@nch/shared';

export interface TranslationModePatch {
  sttProvider?: SttProviderId;
  groqSttEnabled?: boolean;
  groqSttAutoFallback?: boolean;
  sttSlowThresholdMs?: number;
  translationQualityMode?: TranslationQualityMode;
  singlePassGeminiAudio?: boolean;
  sessionHotwords?: string;
}

interface TranslationModePopoverProps {
  translationProvider: AIProviderId;
  configuredModel: string;
  configuredBaseUrl?: string;
  translationQualityMode: TranslationQualityMode;
  sttProvider: SttProviderId;
  groqSttEnabled: boolean;
  groqSttAutoFallback: boolean;
  sttSlowThresholdMs: number;
  singlePassGeminiAudio: boolean;
  sessionHotwords: string;
  hasGroqKey: boolean;
  isLive: boolean;
  onChange: (patch: TranslationModePatch) => void;
}

const QUALITY_MODE_ORDER: TranslationQualityMode[] = [
  'fast',
  'academic',
  'executive',
  'custom_model',
];

const SLOW_THRESHOLD_OPTIONS = [
  { ms: 2500, label: '2.5s' },
  { ms: 3500, label: '3.5s' },
  { ms: 5000, label: '5.0s' },
  { ms: 7000, label: '7.0s' },
];

export const TranslationModePopover: React.FC<TranslationModePopoverProps> = ({
  translationProvider,
  configuredModel,
  configuredBaseUrl,
  translationQualityMode,
  sttProvider,
  groqSttEnabled,
  groqSttAutoFallback,
  sttSlowThresholdMs,
  singlePassGeminiAudio,
  sessionHotwords,
  hasGroqKey,
  isLive,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [draftHotwords, setDraftHotwords] = useState(sessionHotwords);
  const [hotwordsSavedFlash, setHotwordsSavedFlash] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraftHotwords(sessionHotwords);
  }, [sessionHotwords]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const effectiveModel = resolveModelForQualityMode({
    provider: translationProvider,
    configuredModel,
    baseUrl: configuredBaseUrl,
    qualityMode: translationQualityMode,
  });

  const activeSpec = TRANSLATION_QUALITY_MODES[translationQualityMode];
  const hotwordCount = sessionHotwords
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;

  const handleSaveHotwords = () => {
    onChange({ sessionHotwords: draftHotwords });
    setHotwordsSavedFlash(true);
    window.setTimeout(() => setHotwordsSavedFlash(false), 1800);
  };

  const buttonBadge =
    translationQualityMode === 'fast'
      ? `Nhanh · ${effectiveModel}`
      : translationQualityMode === 'academic'
        ? `Học thuật · ${effectiveModel}`
        : translationQualityMode === 'executive'
          ? `Trang trọng · ${effectiveModel}`
          : `Model · ${effectiveModel || 'Mặc định'}`;

  return (
    <div className="popover-anchor" ref={wrapRef}>
      <button
        id="btn-translation-mode-popover"
        type="button"
        className={`btn btn--secondary btn--sm ${open ? 'btn--active-pill' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Đổi nhanh chế độ dịch (Haiku / Sonnet / GPT Astra), bật tắt Groq Whisper & nhập từ khóa hội thảo"
      >
        {translationQualityMode === 'fast' ? <Zap size={14} /> : <Sparkles size={14} />}
        <span>{buttonBadge}</span>
        {groqSttEnabled && (
          <span className="pill-mini-tag pill-mini-tag--groq" title="Groq Whisper đang bật">
            Groq
          </span>
        )}
        {hotwordCount > 0 && (
          <span className="pill-mini-tag" title={`${hotwordCount} từ khóa / tên riêng hội thảo`}>
            <Tag size={10} /> {hotwordCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="audio-pace-popover translation-mode-popover"
          role="dialog"
          aria-label="Chế độ dịch, Groq Whisper & Từ khóa hội thảo"
        >
          <div className="popover-header">
            <div>
              <strong>Chế độ dịch &amp; Tốc độ AI</strong>
              <div className="popover-sub">
                {isLive
                  ? 'Áp dụng tức thì cho câu tiếp theo — không cần dừng phiên'
                  : `Bộ dịch hiện tại: ${AI_PROVIDER_CATALOG[translationProvider].name}`}
              </div>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setOpen(false)}
            >
              Đóng
            </button>
          </div>

          {/* 1. Translation Quality Mode Switcher */}
          <div className="popover-section">
            <div className="popover-label">
              <Cpu size={13} /> Chế độ chất lượng dịch (1 chạm)
            </div>
            <div className="quality-mode-grid">
              {QUALITY_MODE_ORDER.map((modeId) => {
                const spec = TRANSLATION_QUALITY_MODES[modeId];
                const resolvedForMode = resolveModelForQualityMode({
                  provider: translationProvider,
                  configuredModel,
                  baseUrl: configuredBaseUrl,
                  qualityMode: modeId,
                });
                const active = translationQualityMode === modeId;
                return (
                  <button
                    key={modeId}
                    type="button"
                    className={`quality-mode-card ${active ? 'quality-mode-card--active' : ''}`}
                    onClick={() => onChange({ translationQualityMode: modeId })}
                    title={spec.descriptionVi}
                  >
                    <div className="quality-mode-card__top">
                      <strong>{spec.shortLabelVi}</strong>
                      <code>{resolvedForMode || 'Theo Key'}</code>
                    </div>
                    <span className="quality-mode-card__desc">{spec.descriptionVi}</span>
                  </button>
                );
              })}
            </div>
            <div className="popover-hint">{activeSpec.descriptionVi}</div>
          </div>

          {/* 2. STT & Groq Whisper Controls */}
          <div className="popover-section">
            <div className="popover-label">
              <Zap size={13} /> Bộ nghe giọng nói (STT) &amp; Groq Whisper
            </div>

            <div className="seg-group seg-group--4" style={{ marginBottom: 8 }}>
              {(
                [
                  { id: 'groq', label: 'Groq Whisper' },
                  { id: 'gemini', label: 'Gemini' },
                  { id: 'openai', label: 'OpenAI' },
                  { id: 'browser', label: 'Trình duyệt' },
                ] as Array<{ id: SttProviderId; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`seg-btn ${sttProvider === opt.id ? 'seg-btn--active' : ''}`}
                  onClick={() => {
                    if (opt.id === 'groq' && !groqSttEnabled) {
                      onChange({ sttProvider: 'groq', groqSttEnabled: true });
                    } else {
                      onChange({ sttProvider: opt.id });
                    }
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="popover-toggle-list">
              <label className="popover-checkbox">
                <input
                  type="checkbox"
                  checked={groqSttEnabled}
                  onChange={(e) => onChange({ groqSttEnabled: e.target.checked })}
                />
                <span>
                  Bật <strong>Groq Whisper</strong> (<code>whisper-large-v3-turbo</code> · ~0.4s/câu)
                  {!hasGroqKey && (
                    <em style={{ color: '#b45309', marginLeft: 4 }}>(chưa nhập Key Groq)</em>
                  )}
                </span>
              </label>

              <label
                className={`popover-checkbox ${!groqSttEnabled ? 'popover-checkbox--disabled' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={groqSttAutoFallback}
                  disabled={!groqSttEnabled}
                  onChange={(e) => onChange({ groqSttAutoFallback: e.target.checked })}
                />
                <span>
                  Tự chuyển sang Groq khi Gemini/OpenAI quá tải hoặc chậm hơn{' '}
                  <strong>{(sttSlowThresholdMs / 1000).toFixed(1)}s</strong>
                </span>
              </label>

              {groqSttEnabled && groqSttAutoFallback && (
                <div className="popover-inline-pills">
                  <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>Ngưỡng chậm:</span>
                  {SLOW_THRESHOLD_OPTIONS.map((opt) => (
                    <button
                      key={opt.ms}
                      type="button"
                      className={`mini-chip ${sttSlowThresholdMs === opt.ms ? 'mini-chip--active' : ''}`}
                      onClick={() => onChange({ sttSlowThresholdMs: opt.ms })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}

              <label className="popover-checkbox">
                <input
                  type="checkbox"
                  checked={singlePassGeminiAudio}
                  onChange={(e) => onChange({ singlePassGeminiAudio: e.target.checked })}
                />
                <span>
                  Dịch gộp <strong>1 lượt Gemini Audio</strong> (giảm ~40–50% độ trễ khi dùng Gemini)
                </span>
              </label>
            </div>
          </div>

          {/* 3. Session Hotwords & Proper Nouns */}
          <div className="popover-section">
            <div className="popover-label">
              <Tag size={13} /> Tên riêng &amp; Từ khóa buổi hội thảo (Hotwords)
            </div>
            <textarea
              className="hotwords-textarea"
              rows={3}
              value={draftHotwords}
              onChange={(e) => setDraftHotwords(e.target.value)}
              placeholder="VD: VPBank, Bệnh viện Nhi Trung ương (Vietnam National Children's Hospital), GS.TS Trần Minh Điển, KPMG Consulting, Bệnh án điện tử..."
            />
            <div className="hotwords-actions">
              <span className="popover-hint" style={{ margin: 0, flex: 1 }}>
                Gợi ý chính tả cho cả bước nghe &amp; dịch — không tự bịa thêm câu.
              </span>
              {draftHotwords.trim() && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    setDraftHotwords('');
                    onChange({ sessionHotwords: '' });
                  }}
                >
                  Xóa
                </button>
              )}
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={handleSaveHotwords}
              >
                {hotwordsSavedFlash ? (
                  <>
                    <Check size={13} /> Đã áp dụng
                  </>
                ) : (
                  'Áp dụng ngay'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
