import {
  AI_PROVIDER_CATALOG,
  clampSpeechTimingConfig,
  clampSttSlowThresholdMs,
  DEFAULT_DISPLAY_PREFERENCES,
  isValidTranslationQualityMode,
  normalizeGatewayBaseUrl,
  sanitizeSessionHotwords,
  SEED_GLOSSARY_TERMS,
  STT_SLOW_THRESHOLD_MS_DEFAULT,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyScope,
  type AppSettings,
  type GlossaryTerm,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type NoiseSensitivity,
  type SpeechPacePreset,
  type SttProviderId,
  type TranslationQualityMode,
  type UserAccount,
  type UserRole,
} from '@nch/shared';

export const EXTENSION_VERSION = '1.8.0';
export const NCH_EXT_BRIDGE_CHANNEL = 'nch-ext-bridge';
export const DEFAULT_WEB_APP_URL = 'https://thanhphong25122016.github.io/NCH-AgentTranslate/';
export const DEFAULT_WEB_APP_ORIGIN = 'https://thanhphong25122016.github.io';
export const DEFAULT_WEB_APP_PATH_PREFIX = '/NCH-AgentTranslate';

export const OFFICIAL_PROXY_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'generativelanguage.googleapis.com',
  'api.groq.com',
  'api.openai.com',
  'api.anthropic.com',
  'api.x.ai',
  'api.kingofapi.store',
]);

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
]);

export const OVERLAY_FONT_MIN = 14;
export const OVERLAY_FONT_MAX = 40;

export interface SyncedRuntimeKeyEntry {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  liveModel?: string;
  sttModel?: string;
  baseUrl?: string;
  apiFormat?: ApiFormat;
  keyId?: string;
  keyScope?: ApiKeyScope;
  keyLabel?: string;
}

export interface OverlayPreferences {
  enabled: boolean;
  bilingual: boolean;
  fontSizePx: number;
  opacity: number;
  offsetX: number;
  offsetY: number;
  selectionButtonEnabled: boolean;
  collapsed: boolean;
  passthroughTabAudio: boolean;
}

export const DEFAULT_OVERLAY_PREFS: OverlayPreferences = {
  enabled: true,
  bilingual: true,
  fontSizePx: 20,
  opacity: 0.9,
  offsetX: 0,
  offsetY: 0,
  selectionButtonEnabled: true,
  collapsed: false,
  passthroughTabAudio: true,
};

export interface ExtensionSyncedState {
  syncedAt: number;
  webOrigin: string;
  webUrl: string;
  customServerUrl: string;
  runtimeMode: 'standalone' | 'server';
  authToken: string;
  user: UserAccount | null;
  needsAdminSetup: boolean;
  settings: AppSettings;
  glossaryTerms: GlossaryTerm[];
  /** Stored only in isolated chrome.storage.local; NEVER sent to page scripts or non-admin UI. */
  standaloneKeys: Partial<Record<AIProviderId, SyncedRuntimeKeyEntry[]>>;
}

/**
 * RBAC-safe projection exposed to Popup & Side Panel UI:
 * - Never includes raw API keys (`standaloneKeys`).
 * - Redacts admin-only third-party gateway `baseUrl` / custom model info for non-admin users.
 */
export interface ExtensionUiSyncedState {
  syncedAt: number;
  webUrl: string;
  customServerUrl: string;
  runtimeMode: 'standalone' | 'server';
  authenticated: boolean;
  user: UserAccount | null;
  needsAdminSetup: boolean;
  settings: AppSettings;
  glossaryCount: number;
  hasGroqKey: boolean;
  configuredProviders: AIProviderId[];
  usingAdminDefaultPool: boolean;
}

export interface ExtensionSettingsPatch {
  sttProvider?: SttProviderId;
  groqSttEnabled?: boolean;
  groqSttAutoFallback?: boolean;
  sttSlowThresholdMs?: number;
  translationQualityMode?: TranslationQualityMode;
  singlePassGeminiAudio?: boolean;
  sessionHotwords?: string;
  speechPacePreset?: SpeechPacePreset;
  silencePauseMs?: number;
  maxUtteranceMs?: number;
  noiseSensitivity?: NoiseSensitivity;
  enableTts?: boolean;
  ttsRate?: number;
}

export interface SubtitleItem {
  id: string;
  seq: number;
  timestampMs: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  sourceText: string;
  translatedText: string;
  matchedTerms: MatchedGlossaryTerm[];
  latencyMs?: number;
  providerBadge?: string;
}

export interface CaptureSessionState {
  active: boolean;
  tabId: number | null;
  tabTitle: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  statusText: string;
  activeModelBadge: string;
  rms: number;
  threshold: number;
  speaking: boolean;
  segments: SubtitleItem[];
  partial: { sourceText: string; translatedText: string } | null;
  error: string | null;
}

export interface QuickTranslateResult {
  ok: boolean;
  sourceText: string;
  translatedText?: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  matchedTerms?: MatchedGlossaryTerm[];
  latencyMs?: number;
  providerBadge?: string;
  error?: string;
}

export interface ProxyFetchPayload {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface ProxyFetchResult {
  ok: boolean;
  status: number;
  body?: string;
  error?: string;
}

export function createDefaultAppSettings(): AppSettings {
  const providers = {} as AppSettings['providers'];
  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    const meta = AI_PROVIDER_CATALOG[id];
    providers[id] = {
      provider: id,
      hasServerKey: false,
      effectiveSource: 'none',
      model: meta.defaultTextModel,
      liveModel: meta.defaultLiveModel,
      sttModel: meta.defaultSttModel,
    };
  }
  return {
    engineMode: 'live_direct',
    liveProvider: 'gemini',
    sttProvider: 'gemini',
    groqSttEnabled: false,
    groqSttAutoFallback: true,
    sttSlowThresholdMs: STT_SLOW_THRESHOLD_MS_DEFAULT,
    translationProvider: 'gemini',
    translationQualityMode: 'fast',
    singlePassGeminiAudio: true,
    sessionHotwords: '',
    summaryProvider: 'gemini',
    enableTts: false,
    ttsVoice: 'default',
    ttsRate: 1.0,
    speechPacePreset: 'balanced',
    silencePauseMs: 1050,
    maxUtteranceMs: 13000,
    noiseSensitivity: 'normal',
    fontSizePx: 26,
    ledTheme: 'dark',
    displayPrefs: { ...DEFAULT_DISPLAY_PREFERENCES },
    customDisplayPresets: [],
    saveHistoryLocally: true,
    allowClientKeyOverride: true,
    providers,
  };
}

export function createDefaultSyncedState(): ExtensionSyncedState {
  const now = new Date().toISOString();
  const seedTerms: GlossaryTerm[] = SEED_GLOSSARY_TERMS.map((t, i) => ({
    id: `seed-${i + 1}`,
    categoryId: t.categoryId,
    language: t.language,
    sourceTerm: t.sourceTerm,
    vietnameseTerm: t.vietnameseTerm,
    abbreviation: t.abbreviation,
    notes: t.notes,
    createdAt: now,
    updatedAt: now,
  }));
  return {
    syncedAt: 0,
    webOrigin: DEFAULT_WEB_APP_ORIGIN,
    webUrl: DEFAULT_WEB_APP_URL,
    customServerUrl: '',
    runtimeMode: 'standalone',
    authToken: '',
    user: null,
    needsAdminSetup: false,
    settings: createDefaultAppSettings(),
    glossaryTerms: seedTerms,
    standaloneKeys: {},
  };
}

export function createDefaultCaptureState(): CaptureSessionState {
  return {
    active: false,
    tabId: null,
    tabTitle: '',
    sourceLang: 'en',
    targetLang: 'vi',
    statusText: 'Sẵn sàng dịch âm thanh Tab trình duyệt',
    activeModelBadge: '',
    rms: 0,
    threshold: 0.012,
    speaking: false,
    segments: [],
    partial: null,
    error: null,
  };
}

export function normalizeServerUrl(raw?: string | null): string {
  const clean = (raw ?? '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  try {
    const normalized = normalizeGatewayBaseUrl(clean);
    const u = new URL(normalized);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.origin + (u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '');
  } catch {
    return '';
  }
}

export function buildOriginPermissionPattern(rawUrl: string): string | null {
  const normalized = normalizeServerUrl(rawUrl);
  if (!normalized) return null;
  try {
    const u = new URL(normalized);
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

/**
 * Verifies whether a Chrome tab URL is an authorized NCH-AgentTranslate Web App origin.
 * Strictly scopes GitHub Pages to `/NCH-AgentTranslate` so unrelated sites on github.io cannot
 * invoke the zero-CORS proxy or push/pull sync snapshots.
 */
export function isAuthorizedWebTabUrl(tabUrl?: string | null, customServerUrl?: string): boolean {
  if (!tabUrl) return false;
  try {
    const u = new URL(tabUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;

    if (
      u.origin === DEFAULT_WEB_APP_ORIGIN &&
      (u.pathname === DEFAULT_WEB_APP_PATH_PREFIX ||
        u.pathname.startsWith(`${DEFAULT_WEB_APP_PATH_PREFIX}/`))
    ) {
      return true;
    }

    const custom = normalizeServerUrl(customServerUrl);
    if (custom) {
      const cu = new URL(custom);
      if (u.origin === cu.origin) return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Strict SSRF-safe allowlist for the MV3 zero-CORS HTTP proxy.
 * Only permits:
 * - Official AI provider hosts (`OFFICIAL_PROXY_ALLOWED_HOSTS`) over HTTPS
 * - User-configured internal NCH server origin
 * - Admin-configured third-party gateway origins (e.g., KingOfAPI / OpenRouter / hospital Ollama)
 * Blocks non-HTTP(S) schemes (`file:`, `chrome:`, `javascript:`), cloud metadata IPs, and arbitrary origins.
 */
export function isAllowedProxyUrl(
  targetUrl: string,
  options?: {
    customServerUrl?: string;
    adminGatewayUrls?: string[];
    allowAdminGateways?: boolean;
  }
): { allowed: boolean; reason?: string } {
  const raw = (targetUrl ?? '').trim();
  if (!raw) return { allowed: false, reason: 'URL trống.' };

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { allowed: false, reason: 'URL không hợp lệ.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      allowed: false,
      reason: `Giao thức ${parsed.protocol} bị chặn vì lý do bảo mật.`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(host)) {
    return { allowed: false, reason: 'Địa chỉ metadata nội bộ bị chặn.' };
  }

  // 1. Official AI provider hosts (HTTPS only)
  if (parsed.protocol === 'https:' && OFFICIAL_PROXY_ALLOWED_HOSTS.has(host)) {
    return { allowed: true };
  }

  // 2. Configured internal NCH server origin
  const server = normalizeServerUrl(options?.customServerUrl);
  if (server) {
    try {
      const su = new URL(server);
      if (parsed.origin === su.origin) return { allowed: true };
    } catch {
      // ignore invalid custom server
    }
  }

  // 3. Admin-configured third-party gateways (strictly when allowed by RBAC / configured in admin pool)
  if (options?.allowAdminGateways !== false && Array.isArray(options?.adminGatewayUrls)) {
    for (const gw of options.adminGatewayUrls) {
      const norm = normalizeServerUrl(gw);
      if (!norm) continue;
      try {
        const gu = new URL(norm);
        if (parsed.origin === gu.origin) return { allowed: true };
      } catch {
        // ignore invalid gateway URL
      }
    }
  }

  return {
    allowed: false,
    reason: `Tên miền "${parsed.host}" không nằm trong danh sách cổng AI hoặc máy chủ được phép của NCH-AgentTranslate.`,
  };
}

export function sanitizeOverlayPreferences(raw?: Partial<OverlayPreferences> | null): OverlayPreferences {
  const input = raw ?? {};
  const clamp = (v: unknown, min: number, max: number, def: number) => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : def;
    return Math.min(max, Math.max(min, n));
  };
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_OVERLAY_PREFS.enabled,
    bilingual:
      typeof input.bilingual === 'boolean' ? input.bilingual : DEFAULT_OVERLAY_PREFS.bilingual,
    fontSizePx: Math.round(
      clamp(input.fontSizePx, OVERLAY_FONT_MIN, OVERLAY_FONT_MAX, DEFAULT_OVERLAY_PREFS.fontSizePx)
    ),
    opacity: Number(clamp(input.opacity, 0.55, 0.98, DEFAULT_OVERLAY_PREFS.opacity).toFixed(2)),
    offsetX: Math.round(clamp(input.offsetX, -1200, 1200, DEFAULT_OVERLAY_PREFS.offsetX)),
    offsetY: Math.round(clamp(input.offsetY, -800, 800, DEFAULT_OVERLAY_PREFS.offsetY)),
    selectionButtonEnabled:
      typeof input.selectionButtonEnabled === 'boolean'
        ? input.selectionButtonEnabled
        : DEFAULT_OVERLAY_PREFS.selectionButtonEnabled,
    collapsed:
      typeof input.collapsed === 'boolean' ? input.collapsed : DEFAULT_OVERLAY_PREFS.collapsed,
    passthroughTabAudio:
      typeof input.passthroughTabAudio === 'boolean'
        ? input.passthroughTabAudio
        : DEFAULT_OVERLAY_PREFS.passthroughTabAudio,
  };
}

/**
 * Sanitizes live settings patches coming from Extension Side Panel / Popup.
 * Strictly whitelists runtime/audio tuning fields; never permits third-party gateway / key mutations.
 */
export function sanitizeExtensionSettingsPatch(
  raw: Record<string, unknown>,
  _role?: UserRole | null
): ExtensionSettingsPatch {
  const out: ExtensionSettingsPatch = {};

  if (
    raw.sttProvider === 'gemini' ||
    raw.sttProvider === 'openai' ||
    raw.sttProvider === 'groq' ||
    raw.sttProvider === 'browser'
  ) {
    out.sttProvider = raw.sttProvider;
  }
  if (typeof raw.groqSttEnabled === 'boolean') out.groqSttEnabled = raw.groqSttEnabled;
  if (typeof raw.groqSttAutoFallback === 'boolean') {
    out.groqSttAutoFallback = raw.groqSttAutoFallback;
  }
  if (raw.sttSlowThresholdMs !== undefined) {
    out.sttSlowThresholdMs = clampSttSlowThresholdMs(raw.sttSlowThresholdMs);
  }
  if (isValidTranslationQualityMode(raw.translationQualityMode)) {
    out.translationQualityMode = raw.translationQualityMode;
  }
  if (typeof raw.singlePassGeminiAudio === 'boolean') {
    out.singlePassGeminiAudio = raw.singlePassGeminiAudio;
  }
  if (typeof raw.sessionHotwords === 'string') {
    out.sessionHotwords = sanitizeSessionHotwords(raw.sessionHotwords);
  }

  const hasTiming =
    raw.speechPacePreset !== undefined ||
    raw.silencePauseMs !== undefined ||
    raw.maxUtteranceMs !== undefined ||
    raw.noiseSensitivity !== undefined ||
    raw.ttsRate !== undefined;

  if (hasTiming) {
    const clamped = clampSpeechTimingConfig({
      speechPacePreset: raw.speechPacePreset as SpeechPacePreset | undefined,
      silencePauseMs: raw.silencePauseMs as number | undefined,
      maxUtteranceMs: raw.maxUtteranceMs as number | undefined,
      noiseSensitivity: raw.noiseSensitivity as NoiseSensitivity | undefined,
      ttsRate: raw.ttsRate as number | undefined,
    });
    if (raw.speechPacePreset !== undefined) out.speechPacePreset = clamped.speechPacePreset;
    if (raw.silencePauseMs !== undefined) out.silencePauseMs = clamped.silencePauseMs;
    if (raw.maxUtteranceMs !== undefined) out.maxUtteranceMs = clamped.maxUtteranceMs;
    if (raw.noiseSensitivity !== undefined) out.noiseSensitivity = clamped.noiseSensitivity;
    if (raw.ttsRate !== undefined) out.ttsRate = clamped.ttsRate;
  }

  if (typeof raw.enableTts === 'boolean') out.enableTts = raw.enableTts;

  return out;
}

/**
 * Produces an RBAC-safe view of synced state for the Popup & Side Panel UI:
 * - Never leaks raw API keys (`standaloneKeys` are excluded).
 * - For non-admin users (`editor`, `viewer`, guest), redacts third-party `baseUrl` and custom gateway details
 *   while still indicating that the Admin default API pool is ready in the background.
 */
export function buildUiSyncedState(state: ExtensionSyncedState): ExtensionUiSyncedState {
  const isAdmin = state.user?.role === 'admin';
  const providersClone = {} as AppSettings['providers'];
  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    const src = state.settings.providers?.[id];
    const meta = AI_PROVIDER_CATALOG[id];
    const isConfigured = Boolean(src?.hasServerKey || (src?.effectiveSource && src.effectiveSource !== 'none'));
    if (!isAdmin && id === 'custom') {
      providersClone[id] = {
        provider: id,
        hasServerKey: isConfigured,
        effectiveSource: src?.effectiveSource ?? (isConfigured ? 'admin' : 'none'),
        model: meta.defaultTextModel,
      };
    } else {
      providersClone[id] = {
        provider: id,
        hasServerKey: isConfigured,
        effectiveSource: src?.effectiveSource ?? (isConfigured ? 'admin' : 'none'),
        adminKeyCount: src?.adminKeyCount,
        userKeyCount: src?.userKeyCount,
        model: src?.model || meta.defaultTextModel,
        liveModel: src?.liveModel ?? meta.defaultLiveModel,
        sttModel: src?.sttModel ?? meta.defaultSttModel,
        ...(isAdmin && src?.baseUrl ? { baseUrl: src.baseUrl } : {}),
        ...(isAdmin && src?.maskedKey ? { maskedKey: src.maskedKey } : {}),
      };
    }
  }

  const configuredProviders: AIProviderId[] = [];
  let usingAdminDefaultPool = false;

  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    const keys = state.standaloneKeys?.[id] ?? [];
    const pStatus = state.settings.providers?.[id];
    const hasConfigured =
      keys.length > 0 ||
      Boolean(pStatus?.hasServerKey || (pStatus?.effectiveSource && pStatus.effectiveSource !== 'none'));
    if (hasConfigured) {
      if (isAdmin || id !== 'custom') {
        configuredProviders.push(id);
      }
      if (keys.some((k) => k.keyScope === 'admin') || pStatus?.effectiveSource === 'admin') {
        usingAdminDefaultPool = true;
      }
    }
  }

  const groqStatus = state.settings.providers?.groq;
  const hasGroqKey =
    (state.standaloneKeys?.groq?.length ?? 0) > 0 ||
    Boolean(groqStatus?.hasServerKey || (groqStatus?.effectiveSource && groqStatus.effectiveSource !== 'none'));

  return {
    syncedAt: state.syncedAt,
    webUrl: state.webUrl || DEFAULT_WEB_APP_URL,
    customServerUrl: state.customServerUrl || '',
    runtimeMode: state.runtimeMode,
    authenticated: Boolean(state.user && state.authToken),
    user: state.user,
    needsAdminSetup: state.needsAdminSetup,
    settings: {
      ...state.settings,
      providers: providersClone,
    },
    glossaryCount: state.glossaryTerms.length,
    hasGroqKey,
    configuredProviders,
    usingAdminDefaultPool,
  };
}

/**
 * Encodes 16-bit mono PCM base64 chunks into a standard RIFF WAV buffer + computes RMS loudness.
 */
export function encodePcm16Base64ToWav(
  pcmBase64Chunks: string[],
  sampleRate: number
): { wavBase64: string; wavBytes: Uint8Array; rms: number } {
  const decodedParts: Uint8Array[] = [];
  let totalPcmBytes = 0;

  for (const b64 of pcmBase64Chunks) {
    if (!b64) continue;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    decodedParts.push(bytes);
    totalPcmBytes += bytes.length;
  }

  const pcm = new Uint8Array(totalPcmBytes);
  let offset = 0;
  for (const part of decodedParts) {
    pcm.set(part, offset);
    offset += part.length;
  }

  const sampleCount = Math.floor(pcm.length / 2);
  let sumSq = 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    const sample = view.getInt16(i * 2, true) / 32768;
    sumSq += sample * sample;
  }
  const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;

  const wavBytes = new Uint8Array(44 + pcm.length);
  const header = new DataView(wavBytes.buffer);
  const writeAscii = (pos: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      header.setUint8(pos + i, text.charCodeAt(i));
    }
  };
  writeAscii(0, 'RIFF');
  header.setUint32(4, 36 + pcm.length, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true); // mono
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  writeAscii(36, 'data');
  header.setUint32(40, pcm.length, true);
  wavBytes.set(pcm, 44);

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < wavBytes.length; i += chunkSize) {
    binary += String.fromCharCode(...wavBytes.subarray(i, i + chunkSize));
  }
  return { wavBase64: btoa(binary), wavBytes, rms };
}
