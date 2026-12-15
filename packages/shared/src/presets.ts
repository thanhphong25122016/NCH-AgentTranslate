export type SpeechPacePreset = 'fast' | 'balanced' | 'slow' | 'custom';

export type NoiseSensitivity = 'quiet' | 'normal' | 'noisy';

export const SILENCE_PAUSE_MS_MIN = 400;
export const SILENCE_PAUSE_MS_MAX = 2500;
export const MAX_UTTERANCE_MS_MIN = 6000;
export const MAX_UTTERANCE_MS_MAX = 25000;
export const MIN_SPEECH_MS_MIN = 200;
export const MIN_SPEECH_MS_MAX = 1500;
export const TTS_RATE_MIN = 0.7;
export const TTS_RATE_MAX = 1.5;

export interface SpeechPacePresetSpec {
  id: Exclude<SpeechPacePreset, 'custom'>;
  labelVi: string;
  shortLabelVi: string;
  descriptionVi: string;
  silencePauseMs: number;
  maxUtteranceMs: number;
  minSpeechMs: number;
}

export const SPEECH_PACE_PRESETS: Record<
  Exclude<SpeechPacePreset, 'custom'>,
  SpeechPacePresetSpec
> = {
  fast: {
    id: 'fast',
    labelVi: 'Nhanh (Hỏi đáp Q&A)',
    shortLabelVi: 'Nhanh',
    descriptionVi: 'Ngắt dịch nhanh sau 0.65 giây im lặng, tối đa 8 giây/câu — tối ưu cho hỏi đáp Q&A.',
    silencePauseMs: 650,
    maxUtteranceMs: 8000,
    minSpeechMs: 300,
  },
  balanced: {
    id: 'balanced',
    labelVi: 'Cân bằng (Hội thảo chuẩn)',
    shortLabelVi: 'Cân bằng',
    descriptionVi: 'Mặc định — ngắt câu sau 1.05 giây im lặng, tối đa 13 giây/câu cho báo cáo khoa học.',
    silencePauseMs: 1050,
    maxUtteranceMs: 13000,
    minSpeechMs: 420,
  },
  slow: {
    id: 'slow',
    labelVi: 'Báo cáo dài (Giọng chậm)',
    shortLabelVi: 'Báo cáo dài',
    descriptionVi: 'Chờ 1.65 giây ngắt câu, tối đa 20 giây/câu — dành cho diễn giả nói chậm hoặc nhiều ngập ngừng.',
    silencePauseMs: 1650,
    maxUtteranceMs: 20000,
    minSpeechMs: 450,
  },
};

export interface NoiseSensitivitySpec {
  id: NoiseSensitivity;
  labelVi: string;
  shortLabelVi: string;
  descriptionVi: string;
  minOnsetRms: number;
  maxOnsetRms: number;
  noiseMultiplier: number;
  minPeakRms: number;
  serverRmsThreshold: number;
  serverMinFlushRms: number;
}

export const NOISE_SENSITIVITY_CONFIG: Record<NoiseSensitivity, NoiseSensitivitySpec> = {
  quiet: {
    id: 'quiet',
    labelVi: 'Phòng kín / Micro sát miệng',
    shortLabelVi: 'Phòng kín',
    descriptionVi: 'Độ nhạy cao — bắt tốt giọng nói nhỏ trong phòng kín ít tạp âm.',
    minOnsetRms: 0.011,
    maxOnsetRms: 0.036,
    noiseMultiplier: 2.0,
    minPeakRms: 0.013,
    serverRmsThreshold: 0.011,
    serverMinFlushRms: 0.01,
  },
  normal: {
    id: 'normal',
    labelVi: 'Hội trường chuẩn (Mặc định)',
    shortLabelVi: 'Chuẩn',
    descriptionVi: 'Cân bằng giữa độ nhạy giọng diễn giả và lọc tiếng quạt / điều hòa.',
    minOnsetRms: 0.018,
    maxOnsetRms: 0.055,
    noiseMultiplier: 2.5,
    minPeakRms: 0.02,
    serverRmsThreshold: 0.018,
    serverMinFlushRms: 0.016,
  },
  noisy: {
    id: 'noisy',
    labelVi: 'Hội trường ồn / Loa vang',
    shortLabelVi: 'Hội trường ồn',
    descriptionVi: 'Ngưỡng lọc cao hơn để tránh kích nhầm tiếng vỗ tay, loa vang hoặc xì xào.',
    minOnsetRms: 0.03,
    maxOnsetRms: 0.085,
    noiseMultiplier: 3.4,
    minPeakRms: 0.032,
    serverRmsThreshold: 0.03,
    serverMinFlushRms: 0.025,
  },
};

export interface ClampedSpeechTimingConfig {
  speechPacePreset: SpeechPacePreset;
  silencePauseMs: number;
  maxUtteranceMs: number;
  minSpeechMs: number;
  noiseSensitivity: NoiseSensitivity;
  ttsRate: number;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function isValidSpeechPacePreset(value: unknown): value is SpeechPacePreset {
  return value === 'fast' || value === 'balanced' || value === 'slow' || value === 'custom';
}

export function isValidNoiseSensitivity(value: unknown): value is NoiseSensitivity {
  return value === 'quiet' || value === 'normal' || value === 'noisy';
}

export function getNoiseSensitivityThresholds(sensitivity?: NoiseSensitivity): NoiseSensitivitySpec {
  if (sensitivity && isValidNoiseSensitivity(sensitivity)) {
    return NOISE_SENSITIVITY_CONFIG[sensitivity];
  }
  return NOISE_SENSITIVITY_CONFIG.normal;
}

export function resolveSpeechPresetValues(preset: SpeechPacePreset): {
  silencePauseMs: number;
  maxUtteranceMs: number;
  minSpeechMs: number;
} {
  if (preset === 'fast' || preset === 'balanced' || preset === 'slow') {
    const spec = SPEECH_PACE_PRESETS[preset];
    return {
      silencePauseMs: spec.silencePauseMs,
      maxUtteranceMs: spec.maxUtteranceMs,
      minSpeechMs: spec.minSpeechMs,
    };
  }
  const fallback = SPEECH_PACE_PRESETS.balanced;
  return {
    silencePauseMs: fallback.silencePauseMs,
    maxUtteranceMs: fallback.maxUtteranceMs,
    minSpeechMs: fallback.minSpeechMs,
  };
}

/**
 * Validates and clamps speech pace, VAD pause timing, noise sensitivity, and TTS rate
 * into safe operational ranges so corrupted or out-of-range settings never break audio capture.
 */
export function clampSpeechTimingConfig(input?: {
  speechPacePreset?: unknown;
  silencePauseMs?: unknown;
  maxUtteranceMs?: unknown;
  minSpeechMs?: unknown;
  noiseSensitivity?: unknown;
  ttsRate?: unknown;
}): ClampedSpeechTimingConfig {
  const preset: SpeechPacePreset = isValidSpeechPacePreset(input?.speechPacePreset)
    ? input.speechPacePreset
    : 'balanced';
  const presetDefaults = resolveSpeechPresetValues(preset);

  const silencePauseMs = Math.round(
    clampNumber(
      input?.silencePauseMs,
      SILENCE_PAUSE_MS_MIN,
      SILENCE_PAUSE_MS_MAX,
      presetDefaults.silencePauseMs
    )
  );
  const maxUtteranceMs = Math.round(
    clampNumber(
      input?.maxUtteranceMs,
      MAX_UTTERANCE_MS_MIN,
      MAX_UTTERANCE_MS_MAX,
      presetDefaults.maxUtteranceMs
    )
  );
  const minSpeechMs = Math.round(
    clampNumber(
      input?.minSpeechMs,
      MIN_SPEECH_MS_MIN,
      MIN_SPEECH_MS_MAX,
      presetDefaults.minSpeechMs
    )
  );
  const noiseSensitivity: NoiseSensitivity = isValidNoiseSensitivity(input?.noiseSensitivity)
    ? input.noiseSensitivity
    : 'normal';
  const ttsRate =
    Math.round(clampNumber(input?.ttsRate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0) * 100) / 100;

  return {
    speechPacePreset: preset,
    silencePauseMs,
    maxUtteranceMs,
    minSpeechMs,
    noiseSensitivity,
    ttsRate,
  };
}
