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

// ===================== v1.7.0 TRANSLATION QUALITY MODES & GROQ STT FALLBACK =====================

export type TranslationQualityMode = 'fast' | 'academic' | 'executive' | 'custom_model';

export const STT_SLOW_THRESHOLD_MS_MIN = 1500;
export const STT_SLOW_THRESHOLD_MS_MAX = 10000;
export const STT_SLOW_THRESHOLD_MS_DEFAULT = 3500;
export const MAX_SESSION_HOTWORDS_LENGTH = 1000;

export interface TranslationQualityModeSpec {
  id: TranslationQualityMode;
  labelVi: string;
  shortLabelVi: string;
  badgeModelVi: string;
  descriptionVi: string;
}

export const TRANSLATION_QUALITY_MODES: Record<
  TranslationQualityMode,
  TranslationQualityModeSpec
> = {
  fast: {
    id: 'fast',
    labelVi: 'Nhanh · Hội thảo live (Claude Haiku 5.5)',
    shortLabelVi: 'Nhanh',
    badgeModelVi: 'Haiku 5.5',
    descriptionVi:
      'Ưu tiên tốc độ phản hồi cực nhanh, mượt, ít trễ — khuyên dùng mặc định cho hội thảo và hỏi đáp Q&A.',
  },
  academic: {
    id: 'academic',
    labelVi: 'Học thuật · Văn phong chuẩn (Claude Sonnet 5.5)',
    shortLabelVi: 'Học thuật',
    badgeModelVi: 'Sonnet 5.5',
    descriptionVi:
      'Văn phong Y khoa & song ngữ Anh–Việt tự nhiên, chuẩn xác nhất — dùng cho báo cáo khoa học chuyên sâu.',
  },
  executive: {
    id: 'executive',
    labelVi: 'Trang trọng · Lễ ký kết (GPT 6.3 Astra)',
    shortLabelVi: 'Trang trọng',
    badgeModelVi: 'GPT 6.3 Astra',
    descriptionVi:
      'Văn phong trang trọng, mạch lạc cho phát biểu lãnh đạo, lễ ký kết hợp tác và nội dung phức tạp.',
  },
  custom_model: {
    id: 'custom_model',
    labelVi: 'Theo Model mặc định của API Key',
    shortLabelVi: 'Theo Key',
    badgeModelVi: 'Model gốc',
    descriptionVi:
      'Giữ đúng mã model bạn đã cài trên API Key (VD: gpt-6-luna, deepseek-v4.1-flash-1214, glm-5.3-flash hoặc Ollama nội bộ).',
  },
};

export interface KingOfApiModelHint {
  id: string;
  tier: 'fast' | 'quality' | 'economy' | 'avoid_live';
  noteVi: string;
}

export const KINGOFAPI_MODEL_HINTS: readonly KingOfApiModelHint[] = [
  { id: 'claude-haiku-5-5', tier: 'fast', noteVi: 'Nhanh nhất, ổn định 100% — khuyên dùng mặc định' },
  { id: 'claude-sonnet-5-5', tier: 'quality', noteVi: 'Văn phong Y khoa & Anh-Việt mượt nhất, ổn định 100%' },
  { id: 'gpt-6.3-astra', tier: 'quality', noteVi: 'Văn phong trang trọng cho lễ ký kết/báo cáo lớn, ổn định 100%' },
  { id: 'gpt-6-luna', tier: 'economy', noteVi: 'Rất nhanh và siêu tiết kiệm chi phí' },
  { id: 'gpt-6.2-astra', tier: 'quality', noteVi: 'Chất lượng cao (dòng Astra)' },
  { id: 'gpt-6-astra', tier: 'quality', noteVi: 'Chất lượng cao, chi phí cân bằng' },
  { id: 'deepseek-v4.1-flash-1214', tier: 'fast', noteVi: 'Nhóm fast, ổn định 100%, dự phòng giá rẻ' },
  { id: 'glm-5.3-flash', tier: 'economy', noteVi: 'Nhóm fast, ổn định 100%, giá rất rẻ' },
  { id: 'claude-opus-5-5', tier: 'avoid_live', noteVi: 'Chậm/kém ổn định — không nên dùng dịch trực tiếp' },
];

export function isValidTranslationQualityMode(value: unknown): value is TranslationQualityMode {
  return (
    value === 'fast' ||
    value === 'academic' ||
    value === 'executive' ||
    value === 'custom_model'
  );
}

export function clampSttSlowThresholdMs(value: unknown): number {
  return Math.round(
    clampNumber(
      value,
      STT_SLOW_THRESHOLD_MS_MIN,
      STT_SLOW_THRESHOLD_MS_MAX,
      STT_SLOW_THRESHOLD_MS_DEFAULT
    )
  );
}

/**
 * Sanitizes conference session hotwords/proper-noun hints (e.g. hospital, speakers, partners)
 * so they remain clean, compact, and safe to include in STT/translation prompts.
 */
export function sanitizeSessionHotwords(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_SESSION_HOTWORDS_LENGTH);
}

const KNOWN_KINGOFAPI_MODELS = new Set([
  'claude-haiku-5-5',
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'gpt-6-astra',
  'gpt-6.2-astra',
  'gpt-6.3-astra',
  'gpt-6-luna',
  'gpt-6.1-sol',
  'gpt-6.2-sol',
  'deepseek-v4.1-flash-1017',
  'deepseek-v4.1-flash-1214',
  'glm-5.3-flash',
]);

/**
 * Resolves the effective translation model ID for a given provider + quality mode.
 * Preserves local/custom relay models (e.g., Ollama qwen2.5) while allowing 1-tap switching
 * between claude-haiku-5-5 (fast), claude-sonnet-5-5 (academic), and gpt-6.3-astra (executive)
 * on KingOfAPI and compatible multi-model gateways.
 */
export function resolveModelForQualityMode(params: {
  provider: string;
  configuredModel: string;
  baseUrl?: string;
  qualityMode?: TranslationQualityMode;
}): string {
  const configured = (params.configuredModel || '').trim();
  const mode: TranslationQualityMode = isValidTranslationQualityMode(params.qualityMode)
    ? params.qualityMode
    : 'fast';

  if (mode === 'custom_model') {
    return configured || 'claude-haiku-5-5';
  }

  const baseLower = (params.baseUrl || '').trim().toLowerCase();
  const isKingOfApi =
    baseLower.includes('kingofapi') ||
    KNOWN_KINGOFAPI_MODELS.has(configured.toLowerCase());

  if (params.provider === 'custom') {
    if (!isKingOfApi && baseLower && !baseLower.includes('kingofapi')) {
      // Do not break Ollama / local vLLM / non-KingOfAPI custom endpoints
      return configured;
    }
    if (mode === 'fast') return 'claude-haiku-5-5';
    if (mode === 'academic') return 'claude-sonnet-5-5';
    return 'gpt-6.3-astra';
  }

  if (params.provider === 'claude') {
    if (mode === 'fast') return 'claude-haiku-5-5';
    return 'claude-sonnet-5-5';
  }

  if (params.provider === 'openai') {
    if (isKingOfApi) {
      if (mode === 'fast') return 'gpt-6-luna';
      if (mode === 'academic') return 'gpt-6-astra';
      return 'gpt-6.3-astra';
    }
    if (mode === 'fast') return 'gpt-4.1-mini';
    return 'gpt-4.1';
  }

  if (params.provider === 'gemini') {
    if (mode === 'fast') return 'gemini-3.5-flash-lite';
    if (mode === 'academic') return 'gemini-4-neon';
    return 'gemini-4-carbon';
  }

  if (params.provider === 'grok') {
    if (mode === 'fast') return 'grok-3-mini';
    return 'grok-3';
  }

  if (params.provider === 'groq') {
    if (mode === 'fast') return 'llama-3.1-8b-instant';
    return 'llama-3.3-70b-versatile';
  }

  return configured;
}

