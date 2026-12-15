import React, { useEffect, useRef, useState } from 'react';
import { Play, SlidersHorizontal, Volume2, X } from 'lucide-react';
import {
  LANGUAGES,
  MAX_UTTERANCE_MS_MAX,
  MAX_UTTERANCE_MS_MIN,
  NOISE_SENSITIVITY_CONFIG,
  SILENCE_PAUSE_MS_MAX,
  SILENCE_PAUSE_MS_MIN,
  SPEECH_PACE_PRESETS,
  type LanguageCode,
  type NoiseSensitivity,
  type SpeechPacePreset,
  type VadAudioMetrics,
} from '@nch/shared';
import { listSpeechVoices, type SpeechVoiceOption } from '../lib/audioPlayer';

export interface AudioPaceChangePatch {
  speechPacePreset?: SpeechPacePreset;
  silencePauseMs?: number;
  maxUtteranceMs?: number;
  noiseSensitivity?: NoiseSensitivity;
  enableTts?: boolean;
  ttsRate?: number;
  ttsVoice?: string;
}

interface AudioPacePopoverProps {
  speechPacePreset: SpeechPacePreset;
  silencePauseMs: number;
  maxUtteranceMs: number;
  noiseSensitivity: NoiseSensitivity;
  enableTts: boolean;
  ttsRate: number;
  ttsVoice: string;
  targetLang: LanguageCode;
  isLive: boolean;
  audioMetrics: VadAudioMetrics | null;
  onChange: (patch: AudioPaceChangePatch) => void;
  onTestVoice: (sampleText: string) => void;
}

const SAMPLE_TTS_BY_LANG: Record<LanguageCode, string> = {
  vi: 'Xin chào, đây là giọng đọc bản dịch Y khoa tiếng Việt.',
  en: 'Hello, this is the medical translation voice preview.',
  fr: 'Bonjour, voici un aperçu de la voix de traduction médicale.',
  zh: '您好，这是医学同声传译语音测试。',
  ja: 'こんにちは、医療通訳の音声プレビューです。',
};

export const AudioPacePopover: React.FC<AudioPacePopoverProps> = ({
  speechPacePreset,
  silencePauseMs,
  maxUtteranceMs,
  noiseSensitivity,
  enableTts,
  ttsRate,
  ttsVoice,
  targetLang,
  isLive,
  audioMetrics,
  onChange,
  onTestVoice,
}) => {
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<SpeechVoiceOption[]>(() => listSpeechVoices(targetLang));
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const refresh = () => setVoices(listSpeechVoices(targetLang));
    refresh();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', refresh);
      return () => {
        window.speechSynthesis.removeEventListener?.('voiceschanged', refresh);
      };
    }
    return undefined;
  }, [targetLang]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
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

  const presetLabel =
    speechPacePreset === 'custom'
      ? 'Tùy chỉnh'
      : SPEECH_PACE_PRESETS[speechPacePreset].shortLabelVi;

  const rmsScaleMax = 0.12;
  const activeSpec = NOISE_SENSITIVITY_CONFIG[noiseSensitivity];
  const currentRms = audioMetrics?.rms ?? 0;
  const currentThreshold = audioMetrics?.threshold ?? activeSpec.minOnsetRms;
  const rmsPct = Math.min(100, Math.round((currentRms / rmsScaleMax) * 100));
  const thresholdPct = Math.min(95, Math.max(5, Math.round((currentThreshold / rmsScaleMax) * 100)));

  const handleSelectPreset = (preset: SpeechPacePreset) => {
    if (preset === 'custom') {
      onChange({ speechPacePreset: 'custom' });
      return;
    }
    const spec = SPEECH_PACE_PRESETS[preset];
    onChange({
      speechPacePreset: preset,
      silencePauseMs: spec.silencePauseMs,
      maxUtteranceMs: spec.maxUtteranceMs,
    });
  };

  return (
    <div ref={containerRef} className="popover-anchor">
      <button
        id="btn-audio-pace-popover"
        type="button"
        className={`btn btn--sm ${open ? 'btn--active-toggle' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Chỉnh nhanh nhịp nghe, ngắt câu, lọc ồn và giọng đọc ngay trong khi phiên dịch"
      >
        <SlidersHorizontal size={14} />
        <span>
          Nhịp nghe: <strong>{presetLabel}</strong> ({(silencePauseMs / 1000).toFixed(2)}s)
        </span>
      </button>

      {open && (
        <div className="floating-popover floating-popover--audio" role="dialog" aria-label="Điều chỉnh nhịp nghe & giọng đọc">
          <div className="popover-header">
            <div>
              <strong>Nhịp nghe, Lọc ồn & Giọng đọc</strong>
              <div className="popover-subtitle">
                {isLive
                  ? 'Thay đổi áp dụng ngay cho câu tiếp theo (không cần dừng phiên).'
                  : 'Tự động lưu cho tất cả phiên dịch trên thiết bị này.'}
              </div>
            </div>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => setOpen(false)}
            >
              <X size={14} />
            </button>
          </div>

          {/* 1. Speech Pace Presets */}
          <div className="popover-section">
            <div className="popover-label">Chế độ nhịp nói diễn giả (1 chạm)</div>
            <div className="segmented-grid segmented-grid--2">
              {(['fast', 'balanced', 'slow'] as const).map((id) => {
                const spec = SPEECH_PACE_PRESETS[id];
                const active = speechPacePreset === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={`seg-btn ${active ? 'seg-btn--active' : ''}`}
                    onClick={() => handleSelectPreset(id)}
                  >
                    <span className="seg-btn-title">{spec.shortLabelVi}</span>
                    <span className="seg-btn-sub">
                      Ngắt {(spec.silencePauseMs / 1000).toFixed(2)}s · Tối đa{' '}
                      {Math.round(spec.maxUtteranceMs / 1000)}s
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className={`seg-btn ${speechPacePreset === 'custom' ? 'seg-btn--active' : ''}`}
                onClick={() => handleSelectPreset('custom')}
              >
                <span className="seg-btn-title">Tùy chỉnh</span>
                <span className="seg-btn-sub">Kéo thanh trượt bên dưới</span>
              </button>
            </div>
          </div>

          {/* 2. Fine-tuning sliders */}
          <div className="popover-section">
            <div className="slider-row">
              <div className="slider-label-row">
                <span>Thời gian chờ ngắt câu</span>
                <strong>{(silencePauseMs / 1000).toFixed(2)} giây ({silencePauseMs} ms)</strong>
              </div>
              <input
                id="slider-silence-pause"
                type="range"
                min={SILENCE_PAUSE_MS_MIN}
                max={SILENCE_PAUSE_MS_MAX}
                step={50}
                value={silencePauseMs}
                onChange={(e) =>
                  onChange({
                    speechPacePreset: 'custom',
                    silencePauseMs: Number(e.target.value),
                  })
                }
              />
              <div className="slider-scale-hints">
                <span>0.4s (Rất nhanh)</span>
                <span>1.05s (Chuẩn)</span>
                <span>2.5s (Chờ lâu)</span>
              </div>
            </div>

            <div className="slider-row">
              <div className="slider-label-row">
                <span>Độ dài tối đa mỗi đoạn dịch</span>
                <strong>{Math.round(maxUtteranceMs / 1000)} giây</strong>
              </div>
              <input
                id="slider-max-utterance"
                type="range"
                min={MAX_UTTERANCE_MS_MIN}
                max={MAX_UTTERANCE_MS_MAX}
                step={1000}
                value={maxUtteranceMs}
                onChange={(e) =>
                  onChange({
                    speechPacePreset: 'custom',
                    maxUtteranceMs: Number(e.target.value),
                  })
                }
              />
              <div className="slider-scale-hints">
                <span>6s (Hỏi đáp)</span>
                <span>13s (Chuẩn)</span>
                <span>25s (Bài giảng dài)</span>
              </div>
            </div>
          </div>

          {/* 3. Noise sensitivity + live RMS threshold meter */}
          <div className="popover-section">
            <div className="popover-label">Độ nhạy Micro & Lọc ồn nền hội trường</div>
            <div className="segmented-grid segmented-grid--3">
              {(['quiet', 'normal', 'noisy'] as NoiseSensitivity[]).map((lvl) => {
                const cfg = NOISE_SENSITIVITY_CONFIG[lvl];
                return (
                  <button
                    key={lvl}
                    type="button"
                    className={`seg-btn ${noiseSensitivity === lvl ? 'seg-btn--active' : ''}`}
                    onClick={() => onChange({ noiseSensitivity: lvl })}
                    title={cfg.descriptionVi}
                  >
                    <span className="seg-btn-title">{cfg.shortLabelVi}</span>
                  </button>
                );
              })}
            </div>
            <div className="popover-hint">{activeSpec.descriptionVi}</div>

            <div className="rms-meter-box">
              <div className="slider-label-row" style={{ fontSize: 11.5 }}>
                <span>
                  {isLive
                    ? audioMetrics?.speaking
                      ? 'Đang thu giọng nói (vượt ngưỡng lọc ồn)'
                      : 'Tín hiệu Micro hiện tại'
                    : 'Đồng hồ tín hiệu & vạch ngưỡng lọc ồn'}
                </span>
                <span style={{ fontFamily: 'var(--font-mono)' }}>
                  {isLive ? `${Math.round(currentRms * 1000)}` : '—'} / ngưỡng{' '}
                  {Math.round(currentThreshold * 1000)}
                </span>
              </div>
              <div className="rms-meter-track">
                <div
                  className={`rms-meter-fill ${audioMetrics?.speaking ? 'rms-meter-fill--speaking' : ''}`}
                  style={{ width: `${isLive ? rmsPct : 0}%` }}
                />
                <div
                  className="rms-meter-threshold"
                  style={{ left: `${thresholdPct}%` }}
                  title="Vạch ngưỡng bắt giọng nói — tiếng ồn dưới vạch này sẽ được lọc bỏ"
                />
              </div>
            </div>
          </div>

          {/* 4. TTS Speed & Voice */}
          <div className="popover-section">
            <div className="slider-label-row">
              <span className="popover-label" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Volume2 size={13} /> Đọc giọng nói (TTS · {LANGUAGES[targetLang].nameVi})
              </span>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={enableTts}
                  onChange={(e) => onChange({ enableTts: e.target.checked })}
                />
                {enableTts ? 'Đang bật' : 'Đang tắt'}
              </label>
            </div>

            <div className="slider-row">
              <div className="slider-label-row">
                <span>Tốc độ đọc giọng nói</span>
                <strong>{ttsRate.toFixed(2)}x</strong>
              </div>
              <input
                id="slider-tts-rate"
                type="range"
                min={0.8}
                max={1.4}
                step={0.05}
                value={Math.max(0.8, Math.min(1.4, ttsRate))}
                onChange={(e) => onChange({ ttsRate: Number(e.target.value) })}
              />
              <div className="slider-scale-hints">
                <span>0.8x (Chậm)</span>
                <span>1.0x (Chuẩn)</span>
                <span>1.4x (Nhanh)</span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select
                id="select-tts-voice"
                className="popover-select"
                value={ttsVoice}
                onChange={(e) => onChange({ ttsVoice: e.target.value })}
              >
                <option value="default">Giọng mặc định theo ngôn ngữ đích ({LANGUAGES[targetLang].shortCode})</option>
                {voices.map((v) => (
                  <option key={`${v.name}-${v.lang}`} value={v.name}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn--sm"
                title="Nghe thử giọng đọc hiện tại"
                onClick={() => onTestVoice(SAMPLE_TTS_BY_LANG[targetLang])}
              >
                <Play size={13} /> Thử
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
