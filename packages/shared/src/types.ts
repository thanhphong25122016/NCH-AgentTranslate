import type { DisplayPreferences, DisplayPreset } from './displayPresets.js';
import type {
  NoiseSensitivity,
  SpeechPacePreset,
  TranslationQualityMode,
} from './presets.js';

export type LanguageCode = 'en' | 'fr' | 'zh' | 'ja' | 'vi';

export type ForeignLanguageCode = Exclude<LanguageCode, 'vi'>;

export interface LanguageMeta {
  code: LanguageCode;
  nameVi: string;
  nativeName: string;
  shortCode: string;
  bcp47: string;
  geminiCode: string;
}

export const LANGUAGES: Record<LanguageCode, LanguageMeta> = {
  vi: {
    code: 'vi',
    nameVi: 'Tiếng Việt',
    nativeName: 'Tiếng Việt',
    shortCode: 'VI',
    bcp47: 'vi-VN',
    geminiCode: 'vi',
  },
  en: {
    code: 'en',
    nameVi: 'Tiếng Anh',
    nativeName: 'English',
    shortCode: 'EN',
    bcp47: 'en-US',
    geminiCode: 'en',
  },
  fr: {
    code: 'fr',
    nameVi: 'Tiếng Pháp',
    nativeName: 'Français',
    shortCode: 'FR',
    bcp47: 'fr-FR',
    geminiCode: 'fr',
  },
  zh: {
    code: 'zh',
    nameVi: 'Tiếng Trung',
    nativeName: '中文',
    shortCode: 'ZH',
    bcp47: 'zh-CN',
    geminiCode: 'zh',
  },
  ja: {
    code: 'ja',
    nameVi: 'Tiếng Nhật',
    nativeName: '日本語',
    shortCode: 'JA',
    bcp47: 'ja-JP',
    geminiCode: 'ja',
  },
};

export const FOREIGN_LANGUAGES: ForeignLanguageCode[] = ['en', 'fr', 'zh', 'ja'];

export type AIProviderId = 'gemini' | 'openai' | 'claude' | 'grok' | 'groq' | 'custom';

export type EngineMode = 'live_direct' | 'expert_pipeline';

export type SttProviderId = 'gemini' | 'openai' | 'groq' | 'browser';

export type AudioSourceMode = 'microphone' | 'system_audio';

export type SessionMode = 'cabin' | 'two_way';

export interface ProviderModelCatalog {
  id: AIProviderId;
  name: string;
  descriptionVi: string;
  supportsDirectAudio: boolean;
  supportsStt: boolean;
  supportsTextTranslation: boolean;
  defaultLiveModel?: string;
  defaultSttModel?: string;
  defaultTextModel: string;
  availableTextModels: string[];
  keyGuideUrl: string;
  keyPrefixHint: string;
}

export const AI_PROVIDER_CATALOG: Record<AIProviderId, ProviderModelCatalog> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    descriptionVi:
      'Mặc định — Hỗ trợ Gemini 3.5 Flash-Lite (miễn phí, hỗ trợ nghe gộp 1 lượt siêu nhanh), Gemini 4 Neon/Carbon và Gemini 4 Live Translate.',
    supportsDirectAudio: true,
    supportsStt: true,
    supportsTextTranslation: true,
    defaultLiveModel: 'gemini-4-live-translate',
    defaultSttModel: 'gemini-3.5-flash-lite',
    defaultTextModel: 'gemini-3.5-flash-lite',
    availableTextModels: [
      'gemini-3.5-flash-lite',
      'gemini-4-neon',
      'gemini-4-hydrogen',
      'gemini-4-carbon',
      'gemini-3.6-flash',
      'gemini-3.8-flash',
    ],
    keyGuideUrl: 'https://aistudio.google.com/apikey',
    keyPrefixHint: 'AIza... hoặc sk-...',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI GPT',
    descriptionVi:
      'Hỗ trợ nghe giọng nói chính xác (gpt-4o-mini-transcribe / gpt-realtime-2.1) và dịch thuật y khoa bằng GPT-4.1.',
    supportsDirectAudio: true,
    supportsStt: true,
    supportsTextTranslation: true,
    defaultLiveModel: 'gpt-realtime-2.1-mini',
    defaultSttModel: 'gpt-4o-mini-transcribe',
    defaultTextModel: 'gpt-4.1-mini',
    availableTextModels: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'gpt-4o'],
    keyGuideUrl: 'https://platform.openai.com/api-keys',
    keyPrefixHint: 'sk-...',
  },
  groq: {
    id: 'groq',
    name: 'Groq Whisper (STT Siêu tốc)',
    descriptionVi:
      'Bộ nghe giọng nói Whisper Large v3 Turbo siêu tốc (~0.4 giây/câu), nghe tiếng Việt & Anh chuẩn — dùng làm bộ nghe chính hoặc tự động dự phòng khi Gemini/OpenAI quá tải/chậm.',
    supportsDirectAudio: false,
    supportsStt: true,
    supportsTextTranslation: true,
    defaultSttModel: 'whisper-large-v3-turbo',
    defaultTextModel: 'llama-3.3-70b-versatile',
    availableTextModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    keyGuideUrl: 'https://console.groq.com/keys',
    keyPrefixHint: 'gsk_...',
  },
  claude: {
    id: 'claude',
    name: 'Anthropic Claude',
    descriptionVi:
      'Văn phong dịch Y học Anh–Việt tự nhiên, học thuật nhất (Claude Haiku 5.5 nhanh / Sonnet 5.5 chuẩn). Hỗ trợ API gốc Anthropic.',
    supportsDirectAudio: false,
    supportsStt: false,
    supportsTextTranslation: true,
    defaultTextModel: 'claude-haiku-5-5',
    availableTextModels: [
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'claude-sonnet-4-6',
      'claude-opus-5-5',
      'claude-opus-4-6',
    ],
    keyGuideUrl: 'https://console.anthropic.com/settings/keys',
    keyPrefixHint: 'sk-ant-... hoặc sk-...',
  },
  grok: {
    id: 'grok',
    name: 'xAI Grok',
    descriptionVi:
      'Tốc độ phản hồi nhanh, hỗ trợ dịch thuật chuyên ngành và tóm tắt biên bản hội thảo (kết hợp bộ nghe giọng nói).',
    supportsDirectAudio: false,
    supportsStt: false,
    supportsTextTranslation: true,
    defaultTextModel: 'grok-3-mini',
    availableTextModels: ['grok-3-mini', 'grok-3', 'grok-2-latest'],
    keyGuideUrl: 'https://console.x.ai/',
    keyPrefixHint: 'xai-...',
  },
  custom: {
    id: 'custom',
    name: 'Cổng API bên thứ 3 (KingOfAPI · OpenRouter · Nội bộ)',
    descriptionVi:
      'Tối ưu cho KingOfAPI (ưu tiên Claude Haiku 5.5 siêu nhanh, đổi 1 chạm sang Claude Sonnet 5.5 / GPT 6.3 Astra), OpenRouter hoặc Ollama/vLLM nội bộ.',
    supportsDirectAudio: false,
    supportsStt: false,
    supportsTextTranslation: true,
    defaultTextModel: 'claude-haiku-5-5',
    availableTextModels: [
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'gpt-6.3-astra',
      'gpt-6-luna',
      'gpt-6.2-astra',
      'gpt-6-astra',
      'deepseek-v4.1-flash-1214',
      'glm-5.3-flash',
      'claude-sonnet-4-6',
      'gpt-4.1-mini',
      'qwen2.5:14b',
    ],
    keyGuideUrl: 'https://kingofapi.store/models',
    keyPrefixHint: 'sk-... (kèm Base URL)',
  },
};

const DEPRECATED_GEMINI_MODEL_MIGRATIONS: Record<string, string> = {
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-2.5-pro': 'gemini-3.8-flash',
  'gemini-2.0-flash': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-1.5-flash': 'gemini-3.5-flash-lite',
  'gemini-1.5-pro': 'gemini-3.8-flash',
  'gemini-3.5-flash': 'gemini-3.6-flash',
  'gemini-4-argon': 'gemini-4-carbon',
};

const DEPRECATED_CLAUDE_MODEL_MIGRATIONS: Record<string, string> = {
  'claude-sonnet-4-5': 'claude-sonnet-4-6',
  'claude-3-7-sonnet-latest': 'claude-sonnet-4-6',
  'claude-3-5-haiku-latest': 'claude-haiku-5-5',
};

/**
 * Automatically migrates retired Gemini text/multimodal model IDs (e.g., gemini-2.5-flash)
 * persisted in SQLite or browser localStorage to currently active Gemini API models.
 */
export function normalizeGeminiModel(model?: string): string {
  const clean = (model ?? '').trim().replace(/^models\//, '');
  if (!clean) return AI_PROVIDER_CATALOG.gemini.defaultTextModel;
  return DEPRECATED_GEMINI_MODEL_MIGRATIONS[clean] ?? clean;
}

export function normalizeClaudeModel(model?: string): string {
  const clean = (model ?? '').trim();
  if (!clean) return AI_PROVIDER_CATALOG.claude.defaultTextModel;
  return DEPRECATED_CLAUDE_MODEL_MIGRATIONS[clean] ?? clean;
}

/** Gemini 4 text/multimodal models (Neon, Hydrogen, Carbon) omit sampling params like temperature. */
export function isGemini4TextModel(model?: string): boolean {
  const clean = (model ?? '').trim().toLowerCase().replace(/^models\//, '');
  return clean.startsWith('gemini-4-') && !clean.includes('live');
}

export type ApiFormat = 'auto' | 'openai' | 'anthropic' | 'gemini';
export type ResolvedApiFormat = 'openai' | 'anthropic' | 'gemini';

/**
 * Determines which wire protocol to use for an API Key (supports both official APIs and
 * third-party relays/aggregators like KingOfAPI, OpenRouter, One-API, New-API, LiteLLM).
 */
export function resolveEffectiveApiFormat(params: {
  provider: AIProviderId;
  apiKey?: string;
  baseUrl?: string;
  apiFormat?: ApiFormat;
}): ResolvedApiFormat {
  if (params.apiFormat && params.apiFormat !== 'auto') {
    return params.apiFormat;
  }
  const base = (params.baseUrl ?? '').trim().toLowerCase();
  const key = (params.apiKey ?? '').trim();

  if (!base) {
    if (params.provider === 'gemini') return 'gemini';
    if (params.provider === 'claude') return 'anthropic';
    return 'openai';
  }

  if (base.includes('/chat/completions')) return 'openai';
  if (base.includes('/messages') || base.includes('/anthropic')) return 'anthropic';
  if (base.includes('/v1beta') || base.includes('generativelanguage.googleapis.com')) {
    return 'gemini';
  }

  // Third-party relay with custom Base URL:
  // Keys starting with "sk-" (standard One-API/OpenRouter/KingOfAPI keys) usually use OpenAI /v1/chat/completions
  // for Gemini/GPT/DeepSeek/GLM/Claude models, while Anthropic-only keys use /v1/messages.
  if (params.provider === 'gemini') {
    if (key.startsWith('AIza')) return 'gemini';
    return 'openai';
  }
  if (params.provider === 'claude') {
    if (base.endsWith('/v1') && !key.startsWith('sk-ant-')) return 'openai';
    return 'anthropic';
  }
  return 'openai';
}

export function normalizeGatewayBaseUrl(baseUrl?: string): string {
  const clean = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(clean)) {
    return `http://${clean}`;
  }
  return `https://${clean}`;
}

export function buildOpenAIChatUrl(baseUrl?: string, provider: AIProviderId = 'custom'): string {
  const defaultBase =
    provider === 'openai'
      ? 'https://api.openai.com/v1'
      : provider === 'grok'
        ? 'https://api.x.ai/v1'
        : provider === 'groq'
          ? 'https://api.groq.com/openai/v1'
          : 'http://localhost:11434/v1';
  const clean = normalizeGatewayBaseUrl(baseUrl) || defaultBase;
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v\d+(beta)?$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export function buildAnthropicMessagesUrl(baseUrl?: string): string {
  const clean = normalizeGatewayBaseUrl(baseUrl) || 'https://api.anthropic.com';
  if (/\/messages$/i.test(clean)) return clean;
  if (/\/v1$/i.test(clean)) return `${clean}/messages`;
  return `${clean}/v1/messages`;
}

export function buildGeminiGenerateEndpoint(
  model: string,
  apiKey: string,
  baseUrl?: string
): { url: string; headers: Record<string, string>; isCustomProxy: boolean } {
  const cleanModel = model.trim().replace(/^models\//, '');
  const cleanBase = normalizeGatewayBaseUrl(baseUrl);
  const isCustomProxy =
    Boolean(cleanBase) && !cleanBase.toLowerCase().includes('generativelanguage.googleapis.com');

  let prefix = 'https://generativelanguage.googleapis.com/v1beta';
  if (cleanBase) {
    if (/\/v1beta$/i.test(cleanBase) || /\/v1$/i.test(cleanBase)) {
      prefix = cleanBase;
    } else if (/\/models$/i.test(cleanBase)) {
      prefix = cleanBase.replace(/\/models$/i, '');
    } else {
      prefix = `${cleanBase}/v1beta`;
    }
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey && isCustomProxy) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const url = `${prefix}/models/${encodeURIComponent(cleanModel)}:generateContent${
    apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''
  }`;
  return { url, headers, isCustomProxy };
}

export function buildModelsDiscoveryUrl(baseUrl: string, apiFormat?: ApiFormat): string {
  const clean = normalizeGatewayBaseUrl(baseUrl);
  if (!clean) return '';
  if (apiFormat === 'gemini' || clean.toLowerCase().includes('generativelanguage.googleapis.com')) {
    const prefix = /\/v1beta$/i.test(clean) ? clean : `${clean}/v1beta`;
    return `${prefix}/models`;
  }
  const stripped = clean
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/messages$/i, '');
  if (/\/v\d+(beta)?$/i.test(stripped)) return `${stripped}/models`;
  return `${stripped}/v1/models`;
}

export type ApiKeyScope = 'admin' | 'user';
export type ApiKeyHealthStatus = 'active' | 'cooldown' | 'error';

export interface ManagedApiKey {
  id: string;
  scope: ApiKeyScope;
  ownerUserId?: string;
  provider: AIProviderId;
  label: string;
  /** Masked preview (e.g. AIzaS••••••9999). NEVER returned for admin keys to non-admin users. */
  maskedKey: string;
  model?: string;
  baseUrl?: string;
  apiFormat?: ApiFormat;
  enabled: boolean;
  priority: number;
  status: ApiKeyHealthStatus;
  cooldownUntil?: string;
  lastError?: string;
  lastUsedAt?: string;
  usageCount: number;
  createdAt: string;
}

export interface ProviderPoolCount {
  total: number;
  active: number;
  cooldown: number;
}

export interface ApiKeyPoolOverview {
  /** Only populated when the logged-in user has role === 'admin'. Empty for non-admin users. */
  adminKeys: ManagedApiKey[];
  /** Non-sensitive availability counts of Admin Default keys (zero key material exposed). */
  adminProviderCounts: Record<AIProviderId, ProviderPoolCount>;
  /** Personal supplementary API keys belonging exclusively to the logged-in user. */
  userKeys: ManagedApiKey[];
  /** Resolved source priority per provider for the logged-in user ('user' -> 'admin' -> 'none'). */
  effectiveSourceByProvider: Record<AIProviderId, 'user' | 'admin' | 'none'>;
}

const QUOTA_ERROR_PATTERNS = [
  /\b429\b/i,
  /resource[_\s-]*exhausted/i,
  /quota/i,
  /rate[_\s-]*limit/i,
  /too\s+many\s+requests/i,
  /insufficient[_\s-]*quota/i,
  /billing/i,
  /limit\s+reached/i,
  /overloaded/i,
  /\b503\b/i,
  /credit\s+balance\s+is\s+too\s+low/i,
];

const INVALID_KEY_ERROR_PATTERNS = [
  /\b401\b/i,
  /\b403\b/i,
  /api[_\s-]*key[_\s-]*invalid/i,
  /api\s+key\s+not\s+valid/i,
  /invalid[_\s-]*api[_\s-]*key/i,
  /incorrect\s+api\s+key/i,
  /authentication[_\s-]*error/i,
  /permission[_\s-]*denied/i,
  /unauthorized/i,
  /key\s+expired/i,
  /revoked/i,
];

export function isQuotaOrRateLimitError(message: string): boolean {
  return QUOTA_ERROR_PATTERNS.some((re) => re.test(message));
}

export function isInvalidKeyError(message: string): boolean {
  return INVALID_KEY_ERROR_PATTERNS.some((re) => re.test(message));
}

/**
 * Classifies an AI provider API error for automatic multi-key pool failover:
 * - 'cooldown': quota / rate-limit / 429 error -> temporarily cool down key and rotate to next key.
 * - 'error': invalid / revoked / 401 / 403 key -> mark key errored and rotate to next key.
 * - null: non-key error (e.g., bad request payload or transient client abort).
 */
export function classifyFailoverError(message: string): 'cooldown' | 'error' | null {
  if (isQuotaOrRateLimitError(message)) return 'cooldown';
  if (isInvalidKeyError(message)) return 'error';
  return null;
}

export type UserRole = 'admin' | 'editor' | 'viewer';

export interface UserAccount {
  id: string;
  username: string;
  displayName: string;
  department?: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt?: string;
}

export interface AuthSessionResponse {
  token: string;
  user: UserAccount;
  expiresAt: string;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  user: UserAccount | null;
  needsAdminSetup: boolean;
  defaultAdminActive: boolean;
}

export interface GlossaryCategory {
  id: string;
  name: string;
  description: string;
  specialty: string;
  enabled: boolean;
  termCount?: number;
  createdAt: string;
}

export interface GlossaryTerm {
  id: string;
  categoryId: string;
  language: ForeignLanguageCode;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation?: string;
  notes?: string;
  contributedById?: string;
  contributedByName?: string;
  createdAt: string;
  updatedAt: string;
}

export type ContributionStatus = 'pending' | 'approved' | 'rejected';

export interface GlossaryContribution {
  id: string;
  categoryId: string;
  categoryName?: string;
  language: ForeignLanguageCode;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation?: string;
  notes?: string;
  submittedByUserId?: string;
  submittedByName: string;
  status: ContributionStatus;
  reviewedByName?: string;
  reviewNote?: string;
  createdAt: string;
  reviewedAt?: string;
}

export interface MatchedGlossaryTerm {
  termId: string;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation?: string;
  notes?: string;
  language: ForeignLanguageCode;
}

export interface TranscriptSegment {
  id: string;
  sessionId: string;
  sequence: number;
  timestampMs: number;
  speakerLabel?: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  sourceText: string;
  translatedText: string;
  isFinal: boolean;
  providerUsed: AIProviderId;
  latencyMs?: number;
  matchedTerms: MatchedGlossaryTerm[];
}

export interface ConferenceSession {
  id: string;
  title: string;
  mode: SessionMode;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  provider: AIProviderId;
  engineMode: EngineMode;
  activeCategoryIds: string[];
  roomCode?: string;
  summaryMarkdown?: string;
  createdAt: string;
  endedAt?: string;
  segmentCount?: number;
}

export interface ProviderConfigStatus {
  provider: AIProviderId;
  hasServerKey: boolean;
  maskedKey?: string;
  adminKeyCount?: number;
  userKeyCount?: number;
  effectiveSource?: 'user' | 'admin' | 'none';
  model: string;
  liveModel?: string;
  sttModel?: string;
  baseUrl?: string;
}

export interface AppSettings {
  engineMode: EngineMode;
  liveProvider: 'gemini' | 'openai';
  sttProvider: SttProviderId;
  groqSttEnabled: boolean;
  groqSttAutoFallback: boolean;
  sttSlowThresholdMs: number;
  translationProvider: AIProviderId;
  translationQualityMode: TranslationQualityMode;
  singlePassGeminiAudio: boolean;
  sessionHotwords: string;
  summaryProvider: AIProviderId;
  enableTts: boolean;
  ttsVoice: string;
  ttsRate: number;
  speechPacePreset: SpeechPacePreset;
  silencePauseMs: number;
  maxUtteranceMs: number;
  noiseSensitivity: NoiseSensitivity;
  fontSizePx: number;
  ledTheme: 'dark' | 'light';
  displayPrefs: DisplayPreferences;
  customDisplayPresets?: DisplayPreset[];
  saveHistoryLocally: boolean;
  allowClientKeyOverride: boolean;
  providers: Record<AIProviderId, ProviderConfigStatus>;
}

export interface LiveRoomInfo {
  roomCode: string;
  sessionId: string;
  title: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  viewerCount: number;
  active: boolean;
  shareUrl: string;
}

export type WsClientMessage =
  | {
      type: 'session.start';
      authToken?: string;
      sessionId?: string;
      title?: string;
      mode: SessionMode;
      sourceLang: LanguageCode;
      targetLang: LanguageCode;
      engineMode: EngineMode;
      liveProvider?: 'gemini' | 'openai';
      sttProvider?: SttProviderId;
      groqSttEnabled?: boolean;
      groqSttAutoFallback?: boolean;
      sttSlowThresholdMs?: number;
      translationProvider?: AIProviderId;
      translationQualityMode?: TranslationQualityMode;
      singlePassGeminiAudio?: boolean;
      sessionHotwords?: string;
      activeCategoryIds: string[];
      enableTts: boolean;
      silencePauseMs?: number;
      maxUtteranceMs?: number;
      noiseSensitivity?: NoiseSensitivity;
      clientApiKeys?: Partial<Record<AIProviderId, string>>;
      clientBaseUrl?: string;
      clientModel?: string;
    }
  | {
      type: 'session.update_direction';
      sourceLang: LanguageCode;
      targetLang: LanguageCode;
    }
  | {
      type: 'session.update_audio_config';
      silencePauseMs?: number;
      maxUtteranceMs?: number;
      noiseSensitivity?: NoiseSensitivity;
    }
  | {
      type: 'session.update_runtime_config';
      sttProvider?: SttProviderId;
      groqSttEnabled?: boolean;
      groqSttAutoFallback?: boolean;
      sttSlowThresholdMs?: number;
      translationProvider?: AIProviderId;
      translationQualityMode?: TranslationQualityMode;
      singlePassGeminiAudio?: boolean;
      sessionHotwords?: string;
    }
  | {
      type: 'audio.chunk';
      /** Base64 encoded 16-bit PCM mono 16kHz audio */
      pcm16Base64: string;
      sampleRate: number;
    }
  | {
      type: 'audio.commit';
      speakerLabel?: string;
    }
  | {
      type: 'text.translate';
      text: string;
      sourceLang?: LanguageCode;
      targetLang?: LanguageCode;
      speakerLabel?: string;
      isFinal?: boolean;
    }
  | {
      type: 'session.stop';
    }
  | {
      type: 'room.join';
      roomCode: string;
    };

export type WsServerMessage =
  | {
      type: 'session.ready';
      sessionId: string;
      roomCode: string;
      mode: EngineMode;
      provider: AIProviderId;
      liveConnected: boolean;
      fallbackReason?: string;
      glossaryCount: number;
    }
  | {
      type: 'transcript.partial';
      sessionId: string;
      sourceText: string;
      translatedText: string;
      sourceLang: LanguageCode;
      targetLang: LanguageCode;
    }
  | {
      type: 'transcript.segment';
      segment: TranscriptSegment;
    }
  | {
      type: 'audio.output';
      /** Base64 encoded 16-bit PCM mono 24kHz audio */
      pcm24Base64: string;
      sampleRate: number;
    }
  | {
      type: 'room.state';
      room: LiveRoomInfo;
      recentSegments: TranscriptSegment[];
    }
  | {
      type: 'room.viewers';
      roomCode: string;
      viewerCount: number;
    }
  | {
      type: 'status';
      level: 'info' | 'warning' | 'error';
      message: string;
      latencyMs?: number;
    }
  | {
      type: 'session.stopped';
      sessionId: string;
    };
