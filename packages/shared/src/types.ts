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

export type AIProviderId = 'gemini' | 'openai' | 'claude' | 'grok' | 'custom';

export type EngineMode = 'live_direct' | 'expert_pipeline';

export type SttProviderId = 'gemini' | 'openai' | 'browser';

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
      'Mặc định — Hỗ trợ nghe-dịch trực tiếp Gemini 4 Live Translate và Gemini 3.5 Flash-Lite (có gói miễn phí thử nghiệm) nạp thẳng Bộ từ điển Y khoa.',
    supportsDirectAudio: true,
    supportsStt: true,
    supportsTextTranslation: true,
    defaultLiveModel: 'gemini-4-live-translate',
    defaultSttModel: 'gemini-3.5-flash-lite',
    defaultTextModel: 'gemini-3.5-flash-lite',
    availableTextModels: [
      'gemini-3.5-flash-lite',
      'gemini-3.6-flash',
      'gemini-3.8-flash',
      'gemini-4-hydrogen',
    ],
    keyGuideUrl: 'https://aistudio.google.com/apikey',
    keyPrefixHint: 'AIza...',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI GPT',
    descriptionVi:
      'Hỗ trợ nghe giọng nói thời gian thực (gpt-live-transcribe / gpt-realtime-2.1) và dịch thuật y khoa chính xác bằng GPT.',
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
  claude: {
    id: 'claude',
    name: 'Anthropic Claude',
    descriptionVi:
      'Văn phong dịch Y học tiếng Việt tự nhiên, học thuật nhất. Kết hợp với bộ thu nhận giọng nói (Gemini / OpenAI / Trình duyệt).',
    supportsDirectAudio: false,
    supportsStt: false,
    supportsTextTranslation: true,
    defaultTextModel: 'claude-sonnet-4-5',
    availableTextModels: ['claude-sonnet-4-5', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    keyGuideUrl: 'https://console.anthropic.com/settings/keys',
    keyPrefixHint: 'sk-ant-...',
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
    name: 'Tùy chỉnh (OpenAI-Compatible)',
    descriptionVi:
      'Kết nối máy chủ AI nội bộ bệnh viện (Ollama, vLLM, LM Studio) hoặc cổng OpenAI-compatible bất kỳ.',
    supportsDirectAudio: false,
    supportsStt: false,
    supportsTextTranslation: true,
    defaultTextModel: 'qwen2.5:14b',
    availableTextModels: ['qwen2.5:14b', 'gemma3:12b', 'llama3.3:70b'],
    keyGuideUrl: 'https://ollama.com/',
    keyPrefixHint: 'Tùy chọn',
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
  translationProvider: AIProviderId;
  summaryProvider: AIProviderId;
  enableTts: boolean;
  ttsVoice: string;
  ttsRate: number;
  fontSizePx: number;
  ledTheme: 'dark' | 'light';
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
      translationProvider?: AIProviderId;
      activeCategoryIds: string[];
      enableTts: boolean;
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
