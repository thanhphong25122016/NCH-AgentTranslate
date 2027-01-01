import {
  AI_PROVIDER_CATALOG,
  buildAnthropicMessagesUrl,
  buildGeminiGenerateEndpoint,
  buildMedicalSystemInstruction,
  buildModelsDiscoveryUrl,
  buildOpenAIChatUrl,
  buildSinglePassAudioBilingualPrompt,
  buildVerbatimTranscriptionPrompt,
  buildWhisperPrompt,
  cellValueToString,
  clampSpeechTimingConfig,
  clampSttSlowThresholdMs,
  classifyFailoverError,
  DEFAULT_DISPLAY_PREFERENCES,
  GLOSSARY_EXCEL_HEADERS,
  GLOSSARY_TEMPLATE_ROWS,
  hasThirdPartyGatewayConfig,
  isGemini4TextModel,
  isValidTranslationQualityMode,
  LANGUAGES,
  matchGlossaryTerms,
  MAX_GLOSSARY_COLS,
  MAX_GLOSSARY_ROWS,
  neutralizeSpreadsheetFormula,
  normalizeClaudeModel,
  normalizeDisplayPreferences,
  normalizeGeminiModel,
  parseCsvMatrix,
  parseGlossaryMatrix,
  parseSinglePassBilingualResponse,
  resolveEffectiveApiFormat,
  resolveModelForQualityMode,
  sanitizeCustomDisplayPresets,
  sanitizeSessionHotwords,
  sanitizeVerbatimTranscript,
  SEED_GLOSSARY_CATEGORIES,
  SEED_GLOSSARY_TERMS,
  STT_SLOW_THRESHOLD_MS_DEFAULT,
  validateGlossaryFileEnvelope,
  validatePasswordPolicy,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyHealthStatus,
  type ApiKeyPoolOverview,
  type ApiKeyScope,
  type AppSettings,
  type AuthSessionResponse,
  type AuthStatusResponse,
  type ConferenceSession,
  type ContributionStatus,
  type DisplayPreferences,
  type DisplayPreset,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type GlossaryContribution,
  type GlossaryTerm,
  type LanguageCode,
  type ManagedApiKey,
  type MatchedGlossaryTerm,
  type NoiseSensitivity,
  type ProviderConfigStatus,
  type ProviderPoolCount,
  type RecentContextSegment,
  type ResolvedApiFormat,
  type SessionMode,
  type SpeechPacePreset,
  type SttProviderId,
  type TranscriptSegment,
  type TranslationQualityMode,
  type UserAccount,
  type UserRole,
} from '@nch/shared';
import { isNativeNoCorsShell, smartFetch, type SmartFetchResponse } from './nativeHttp';

const STORAGE_PREFIX = 'nch_standalone_v1_';

interface StoredLocalUser extends UserAccount {
  passwordHash: string;
}

interface StoredLocalSession {
  token: string;
  userId: string;
  expiresAt: string;
}

interface StoredLocalApiKey {
  id: string;
  scope: ApiKeyScope;
  ownerUserId?: string;
  provider: AIProviderId;
  label: string;
  /** Stored obfuscated in localStorage; NEVER displayed to non-admin users for admin scope */
  secret: string;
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

interface StandaloneProviderSecret {
  apiKey?: string;
  model: string;
  liveModel?: string;
  sttModel?: string;
  baseUrl?: string;
}

interface StandaloneSettingsDoc {
  engineMode: AppSettings['engineMode'];
  liveProvider: AppSettings['liveProvider'];
  sttProvider: AppSettings['sttProvider'];
  groqSttEnabled: boolean;
  groqSttAutoFallback: boolean;
  sttSlowThresholdMs: number;
  translationProvider: AppSettings['translationProvider'];
  translationQualityMode: TranslationQualityMode;
  singlePassGeminiAudio: boolean;
  sessionHotwords: string;
  summaryProvider: AppSettings['summaryProvider'];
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
  customDisplayPresets: DisplayPreset[];
  saveHistoryLocally: boolean;
  allowClientKeyOverride: boolean;
  providers: Record<AIProviderId, StandaloneProviderSecret>;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value));
}

function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function sha256Hex(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Minimal non-crypto fallback for insecure contexts without SubtleCrypto
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

async function hashLocalPassword(password: string): Promise<string> {
  const salt = uid().slice(0, 12);
  const digest = await sha256Hex(`${salt}:${password}`);
  return `sha256:${salt}:${digest}`;
}

async function verifyLocalPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'sha256') return false;
  const [, salt, expected] = parts;
  const actual = await sha256Hex(`${salt}:${password}`);
  return actual === expected;
}

function maskKey(key: string): string {
  const t = key.trim();
  if (!t) return '';
  if (t.length <= 8) return `${t.slice(0, 2)}••••${t.slice(-2)}`;
  return `${t.slice(0, 5)}••••••${t.slice(-4)}`;
}

function createDefaultSettings(): StandaloneSettingsDoc {
  const providers = {} as Record<AIProviderId, StandaloneProviderSecret>;
  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    const meta = AI_PROVIDER_CATALOG[id];
    providers[id] = {
      model: meta.defaultTextModel,
      liveModel: meta.defaultLiveModel,
      sttModel: meta.defaultSttModel,
      baseUrl: id === 'custom' ? 'https://api.kingofapi.store' : undefined,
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

let seeded = false;

async function ensureSeeded(): Promise<void> {
  if (seeded) return;
  seeded = true;
  const now = new Date().toISOString();

  // Do NOT seed any hardcoded default admin password; fresh installations use First-Run Admin Setup.
  // Existing users in localStorage from prior versions are preserved untouched.

  const cats = readJson<GlossaryCategory[]>('categories', []);
  if (cats.length === 0) {
    writeJson<GlossaryCategory[]>(
      'categories',
      SEED_GLOSSARY_CATEGORIES.map((c) => ({ ...c, createdAt: now }))
    );
    writeJson<GlossaryTerm[]>(
      'terms',
      SEED_GLOSSARY_TERMS.map((t) => ({
        ...t,
        id: uid(),
        contributedByName: 'Bộ mẫu Nhi khoa NCH',
        createdAt: now,
        updatedAt: now,
      }))
    );
  }

  const settings = readJson<StandaloneSettingsDoc | null>('settings', null);
  if (!settings) {
    writeJson('settings', createDefaultSettings());
  }

  // Migrate any legacy single-key settings into the 2-tier Admin Default Key Pool
  const currentSettings = getSettingsDoc();
  const storedKeys = readJson<StoredLocalApiKey[]>('api_keys', []);
  let migrated = false;
  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    const legacyKey = currentSettings.providers[id]?.apiKey?.trim();
    if (!legacyKey) continue;
    const hasAdmin = storedKeys.some((k) => k.scope === 'admin' && k.provider === id);
    if (!hasAdmin) {
      storedKeys.push({
        id: uid(),
        scope: 'admin',
        provider: id,
        label: `${AI_PROVIDER_CATALOG[id].name} Quản trị #1`,
        secret: obfuscateLocalSecret(legacyKey),
        model: currentSettings.providers[id].model,
        baseUrl: currentSettings.providers[id].baseUrl,
        apiFormat: 'auto',
        enabled: true,
        priority: 0,
        status: 'active',
        usageCount: 0,
        createdAt: now,
      });
      migrated = true;
    }
    delete currentSettings.providers[id].apiKey;
  }
  if (migrated) {
    writeJson('api_keys', storedKeys);
    writeJson('settings', currentSettings);
  }
}

function obfuscateLocalSecret(raw: string): string {
  try {
    const bytes = new TextEncoder().encode(raw.trim());
    const xored = bytes.map((b, i) => b ^ ((73 + i * 19) & 0xff));
    let bin = '';
    for (let i = 0; i < xored.length; i++) bin += String.fromCharCode(xored[i]);
    return `v1:${btoa(bin)}`;
  } catch {
    return raw.trim();
  }
}

function deobfuscateLocalSecret(stored: string): string {
  if (!stored) return '';
  if (!stored.startsWith('v1:')) return stored.trim();
  try {
    const bin = atob(stored.slice(3));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) ^ ((73 + i * 19) & 0xff);
    return new TextDecoder().decode(out).trim();
  } catch {
    return '';
  }
}

function readLocalApiKeysWithCooldownReset(): StoredLocalApiKey[] {
  const keys = readJson<StoredLocalApiKey[]>('api_keys', []);
  const nowIso = new Date().toISOString();
  let changed = false;
  for (const k of keys) {
    if (k.status === 'cooldown' && k.cooldownUntil && k.cooldownUntil <= nowIso) {
      k.status = 'active';
      delete k.cooldownUntil;
      changed = true;
    }
  }
  if (changed) writeJson('api_keys', keys);
  return keys;
}

function toManagedApiKey(k: StoredLocalApiKey, includeMasked: boolean): ManagedApiKey {
  const raw = includeMasked ? deobfuscateLocalSecret(k.secret) : '';
  return {
    id: k.id,
    scope: k.scope,
    ownerUserId: k.ownerUserId,
    provider: k.provider,
    label: k.label,
    maskedKey: includeMasked && raw ? maskKey(raw) : '',
    model: k.model,
    baseUrl: k.baseUrl,
    apiFormat: k.apiFormat || 'auto',
    enabled: k.enabled,
    priority: k.priority,
    status: k.status,
    cooldownUntil: k.cooldownUntil,
    lastError: k.lastError,
    lastUsedAt: k.lastUsedAt,
    usageCount: k.usageCount,
    createdAt: k.createdAt,
  };
}

export function markStandaloneKeySuccess(keyId?: string): void {
  if (!keyId) return;
  const keys = readJson<StoredLocalApiKey[]>('api_keys', []);
  const idx = keys.findIndex((k) => k.id === keyId);
  if (idx < 0) return;
  keys[idx].status = 'active';
  delete keys[idx].cooldownUntil;
  delete keys[idx].lastError;
  keys[idx].lastUsedAt = new Date().toISOString();
  keys[idx].usageCount = (keys[idx].usageCount || 0) + 1;
  writeJson('api_keys', keys);
}

export function markStandaloneKeyFailure(
  keyId: string | undefined,
  errorMessage: string,
  kind: 'cooldown' | 'error',
  cooldownMinutes = 15
): void {
  if (!keyId) return;
  const keys = readJson<StoredLocalApiKey[]>('api_keys', []);
  const idx = keys.findIndex((k) => k.id === keyId);
  if (idx < 0) return;
  keys[idx].status = kind;
  keys[idx].lastError = errorMessage.slice(0, 260);
  if (kind === 'cooldown') {
    keys[idx].cooldownUntil = new Date(Date.now() + cooldownMinutes * 60 * 1000).toISOString();
  } else {
    delete keys[idx].cooldownUntil;
  }
  writeJson('api_keys', keys);
}

function stripPassword(u: StoredLocalUser): UserAccount {
  const { passwordHash: _ignored, ...pub } = u;
  return pub;
}

function getSettingsDoc(): StandaloneSettingsDoc {
  const defaults = createDefaultSettings();
  const stored = readJson<Partial<StandaloneSettingsDoc> | null>('settings', null);
  if (!stored) return defaults;
  const mergedProviders = { ...defaults.providers };
  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    mergedProviders[id] = {
      ...defaults.providers[id],
      ...(stored.providers?.[id] ?? {}),
    };
  }
  const prevGeminiModel = mergedProviders.gemini.model;
  const prevGeminiStt = mergedProviders.gemini.sttModel;
  const prevClaudeModel = mergedProviders.claude.model;
  if (!mergedProviders.gemini.baseUrl?.trim()) {
    mergedProviders.gemini.model = normalizeGeminiModel(prevGeminiModel);
    mergedProviders.gemini.sttModel = normalizeGeminiModel(prevGeminiStt);
  }
  if (!mergedProviders.claude.baseUrl?.trim()) {
    mergedProviders.claude.model = normalizeClaudeModel(prevClaudeModel);
  }
  const timing = clampSpeechTimingConfig({
    speechPacePreset: stored.speechPacePreset ?? defaults.speechPacePreset,
    silencePauseMs: stored.silencePauseMs ?? defaults.silencePauseMs,
    maxUtteranceMs: stored.maxUtteranceMs ?? defaults.maxUtteranceMs,
    noiseSensitivity: stored.noiseSensitivity ?? defaults.noiseSensitivity,
    ttsRate: stored.ttsRate ?? defaults.ttsRate,
  });
  const displayPrefs = normalizeDisplayPreferences(stored.displayPrefs, {
    fontSizePx: stored.fontSizePx ?? defaults.fontSizePx,
    ledTheme: stored.ledTheme ?? defaults.ledTheme,
  });
  const customDisplayPresets = sanitizeCustomDisplayPresets(stored.customDisplayPresets);
  const nextDoc: StandaloneSettingsDoc = {
    ...defaults,
    ...stored,
    groqSttEnabled:
      typeof stored.groqSttEnabled === 'boolean'
        ? stored.groqSttEnabled
        : defaults.groqSttEnabled,
    groqSttAutoFallback:
      typeof stored.groqSttAutoFallback === 'boolean'
        ? stored.groqSttAutoFallback
        : defaults.groqSttAutoFallback,
    sttSlowThresholdMs: clampSttSlowThresholdMs(
      stored.sttSlowThresholdMs ?? defaults.sttSlowThresholdMs
    ),
    translationQualityMode: isValidTranslationQualityMode(stored.translationQualityMode)
      ? stored.translationQualityMode
      : defaults.translationQualityMode,
    singlePassGeminiAudio:
      typeof stored.singlePassGeminiAudio === 'boolean'
        ? stored.singlePassGeminiAudio
        : defaults.singlePassGeminiAudio,
    sessionHotwords: sanitizeSessionHotwords(stored.sessionHotwords ?? defaults.sessionHotwords),
    speechPacePreset: timing.speechPacePreset,
    silencePauseMs: timing.silencePauseMs,
    maxUtteranceMs: timing.maxUtteranceMs,
    noiseSensitivity: timing.noiseSensitivity,
    ttsRate: timing.ttsRate,
    fontSizePx: displayPrefs.cabinFontSizePx,
    ledTheme: displayPrefs.ledColorPreset === 'light_ink' ? 'light' : 'dark',
    displayPrefs,
    customDisplayPresets,
    providers: mergedProviders,
  };
  if (
    mergedProviders.gemini.model !== prevGeminiModel ||
    mergedProviders.gemini.sttModel !== prevGeminiStt ||
    mergedProviders.claude.model !== prevClaudeModel
  ) {
    writeJson('settings', nextDoc);
  }
  return nextDoc;
}

function encodePcm16Base64ToWavBase64(pcmBase64Chunks: string[], sampleRate = 16000): {
  wavBase64: string;
  wavBytes: Uint8Array;
  rms: number;
} {
  const byteArrays = pcmBase64Chunks.map((b64) => {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  });

  const totalLen = byteArrays.reduce((s, a) => s + a.length, 0);
  const pcm = new Uint8Array(totalLen);
  let offset = 0;
  for (const a of byteArrays) {
    pcm.set(a, offset);
    offset += a.length;
  }

  // Compute RMS loudness to skip silent chunks
  const view = new DataView(pcm.buffer);
  const sampleCount = Math.floor(totalLen / 2);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const val = view.getInt16(i * 2, true) / 32768;
    sumSq += val * val;
  }
  const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;

  // Build 44-byte RIFF WAV header
  const wav = new Uint8Array(44 + totalLen);
  const hdr = new DataView(wav.buffer);
  const writeAscii = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) hdr.setUint8(pos + i, str.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  hdr.setUint32(4, 36 + totalLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  hdr.setUint32(16, 16, true);
  hdr.setUint16(20, 1, true);
  hdr.setUint16(22, 1, true);
  hdr.setUint32(24, sampleRate, true);
  hdr.setUint32(28, sampleRate * 2, true);
  hdr.setUint16(32, 2, true);
  hdr.setUint16(34, 16, true);
  writeAscii(36, 'data');
  hdr.setUint32(40, totalLen, true);
  wav.set(pcm, 44);

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < wav.length; i += chunkSize) {
    binary += String.fromCharCode(...wav.subarray(i, i + chunkSize));
  }
  return { wavBase64: btoa(binary), wavBytes: wav, rms };
}

export interface DirectProviderCreds {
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

/**
 * Resolves the ordered multi-key candidate pool (User Pool -> Admin Pool) for a logged-in user.
 * Unauthenticated guests strictly receive an empty array (cannot use Admin keys or add User keys).
 */
export async function resolveStandaloneKeyCandidates(
  token: string,
  provider: AIProviderId,
  overrides?: { model?: string; baseUrl?: string; apiFormat?: ApiFormat }
): Promise<DirectProviderCreds[]> {
  await ensureSeeded();
  const user = await standaloneStore.getUserByToken(token);
  if (!user) return [];

  const isAdmin = user.role === 'admin';
  const safeBaseUrlOverride = isAdmin ? overrides?.baseUrl?.trim() : undefined;
  const safeApiFormatOverride = isAdmin ? overrides?.apiFormat : undefined;

  const doc = getSettingsDoc();
  const pDoc = doc.providers[provider];
  const allKeys = readLocalApiKeysWithCooldownReset();

  const sortByPriority = (a: StoredLocalApiKey, b: StoredLocalApiKey) =>
    a.priority - b.priority || a.createdAt.localeCompare(b.createdAt);

  const userKeys = allKeys
    .filter((k) => k.scope === 'user' && k.ownerUserId === user.id && k.provider === provider && k.enabled)
    .sort(sortByPriority);
  const adminKeys = allKeys
    .filter((k) => k.scope === 'admin' && k.provider === provider && k.enabled)
    .sort(sortByPriority);

  const toCreds = (k: StoredLocalApiKey): DirectProviderCreds | null => {
    const apiKey = deobfuscateLocalSecret(k.secret);
    if (!apiKey && provider !== 'custom') return null;
    const effectiveBaseUrl =
      k.scope === 'admin'
        ? safeBaseUrlOverride || k.baseUrl || pDoc.baseUrl
        : safeBaseUrlOverride || (isAdmin ? k.baseUrl || pDoc.baseUrl : undefined);
    const rawModel = overrides?.model?.trim() || k.model || pDoc.model;
    const model =
      !effectiveBaseUrl && provider === 'gemini'
        ? normalizeGeminiModel(rawModel)
        : !effectiveBaseUrl && provider === 'claude'
          ? normalizeClaudeModel(rawModel)
          : rawModel;
    return {
      provider,
      apiKey,
      model,
      liveModel: pDoc.liveModel,
      sttModel: pDoc.sttModel,
      baseUrl: effectiveBaseUrl,
      apiFormat:
        k.scope === 'admin'
          ? safeApiFormatOverride || k.apiFormat || 'auto'
          : safeApiFormatOverride || (isAdmin ? k.apiFormat || 'auto' : 'auto'),
      keyId: k.id,
      keyScope: k.scope,
      keyLabel: k.label,
    };
  };

  const ordered = [
    ...userKeys.filter((k) => k.status === 'active'),
    ...adminKeys.filter((k) => k.status === 'active'),
    ...userKeys
      .filter((k) => k.status === 'cooldown')
      .sort((a, b) => (a.cooldownUntil ?? '').localeCompare(b.cooldownUntil ?? '')),
    ...adminKeys
      .filter((k) => k.status === 'cooldown')
      .sort((a, b) => (a.cooldownUntil ?? '').localeCompare(b.cooldownUntil ?? '')),
  ]
    .map(toCreds)
    .filter((c): c is DirectProviderCreds => c !== null);

  if (ordered.length === 0 && provider === 'custom') {
    return [
      {
        provider: 'custom',
        apiKey: '',
        model: overrides?.model?.trim() || pDoc.model,
        baseUrl: safeBaseUrlOverride || pDoc.baseUrl,
        apiFormat: safeApiFormatOverride || 'auto',
        keyScope: 'admin',
        keyLabel: 'Máy chủ AI nội bộ (Custom)',
      },
    ];
  }

  return ordered;
}

/**
 * Picks the preferred provider if it has configured keys, otherwise falls back automatically
 * to any provider that has active keys (e.g., Cổng API bên thứ 3 or Claude).
 */
export async function resolveStandaloneEffectiveProvider(
  token: string,
  preferred: AIProviderId
): Promise<{ provider: AIProviderId; switchedFrom?: AIProviderId }> {
  await ensureSeeded();
  const overview = await standaloneStore.listApiKeys(token);
  if (overview.effectiveSourceByProvider[preferred] !== 'none') {
    return { provider: preferred };
  }
  const fallbackOrder: AIProviderId[] = ['custom', 'gemini', 'claude', 'openai', 'grok', 'groq'];
  const found = fallbackOrder.find((p) => overview.effectiveSourceByProvider[p] !== 'none');
  if (found && found !== preferred) {
    return { provider: found, switchedFrom: preferred };
  }
  return { provider: preferred };
}

/**
 * Exports ordered runtime key candidates for Chrome Extension sync.
 * Strictly returns an empty map for unauthenticated guests, preserving First-Run Admin Setup
 * and RBAC boundaries (the Extension UI never exposes admin secrets/gateways to non-admins).
 */
export async function exportStandaloneKeyPoolForExtension(
  token: string
): Promise<Partial<Record<AIProviderId, DirectProviderCreds[]>>> {
  await ensureSeeded();
  const user = await standaloneStore.getUserByToken(token);
  if (!user) return {};

  const providers: AIProviderId[] = ['gemini', 'groq', 'openai', 'claude', 'grok', 'custom'];
  const out: Partial<Record<AIProviderId, DirectProviderCreds[]>> = {};
  for (const p of providers) {
    const candidates = await resolveStandaloneKeyCandidates(token, p);
    const usable = candidates.filter((c) => Boolean(c.apiKey?.trim()) || (p === 'custom' && Boolean(c.baseUrl?.trim())));
    if (usable.length > 0) {
      out[p] = usable;
    }
  }
  return out;
}

export async function executeStandaloneWithFailover<T>(params: {
  candidates: DirectProviderCreds[];
  run: (creds: DirectProviderCreds) => Promise<T>;
}): Promise<{ result: T; usedScope?: ApiKeyScope; failoverCount: number }> {
  if (params.candidates.length === 0) {
    throw new Error('Chưa có API Key khả dụng cho hãng AI đang chọn.');
  }

  let lastError: Error | null = null;
  let failoverCount = 0;

  for (let i = 0; i < params.candidates.length; i++) {
    const c = params.candidates[i];
    try {
      const result = await params.run(c);
      markStandaloneKeySuccess(c.keyId);
      return { result, usedScope: c.keyScope, failoverCount };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = err instanceof Error ? err : new Error(msg);
      const kind = classifyFailoverError(msg);
      if (kind) markStandaloneKeyFailure(c.keyId, msg, kind);
      if (kind && i + 1 < params.candidates.length) {
        failoverCount += 1;
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new Error('Tất cả API Key đều không thể kết nối.');
}

function isRouteMismatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\(404\)|\(405\)|not found|invalid url|unknown path/i.test(msg);
}

function wrapDirectFetchError(err: unknown, url: string, customBaseUrl?: string): Error {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    !isNativeNoCorsShell() &&
    /failed to fetch|networkerror|load failed|cors/i.test(raw) &&
    customBaseUrl?.trim()
  ) {
    return new Error(
      `Trình duyệt Web bị cổng ${customBaseUrl.trim()} chặn bảo mật CORS (${raw}). Hãy cài Chrome Extension NCH-AgentTranslate v1.8.0 (dùng ngay trên Web không bị chặn CORS), hoặc mở ứng dụng Windows (.exe) / macOS (.dmg) / Android (.apk) v1.8.0, hoặc chạy Máy chủ nội bộ.`
    );
  }
  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    return new Error(`Lỗi kết nối tới ${url}: ${raw}`);
  }
  return err instanceof Error ? err : new Error(raw);
}

export interface DirectGenerateOptions {
  onPartial?: (partialText: string) => void;
  signal?: AbortSignal;
  qualityMode?: TranslationQualityMode;
}

async function readBrowserSseStream(
  res: Response,
  onData: (dataStr: string) => void
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        onData(payload);
      }
    }
    if (buffer.trim().startsWith('data:')) {
      const payload = buffer.trim().slice(5).trim();
      if (payload && payload !== '[DONE]') onData(payload);
    }
  } finally {
    reader.releaseLock();
  }
}

function canUseBrowserStreamingFetch(baseUrl?: string): boolean {
  // On native Desktop/Mobile shells hitting custom third-party gateways, keep smartFetch (zero CORS).
  if (isNativeNoCorsShell() && baseUrl?.trim()) {
    const low = baseUrl.toLowerCase();
    if (
      !low.includes('generativelanguage.googleapis.com') &&
      !low.includes('api.openai.com') &&
      !low.includes('api.groq.com') &&
      !low.includes('api.anthropic.com')
    ) {
      return false;
    }
  }
  return typeof fetch === 'function';
}

function buildDirectGeminiGenerationConfig(
  model: string,
  extra?: Record<string, unknown>
): Record<string, unknown> {
  if (isGemini4TextModel(model)) {
    return {
      thinkingConfig: { thinkingLevel: 'low' },
      ...(extra ?? {}),
    };
  }
  return {
    temperature: 0.15,
    ...(extra ?? {}),
  };
}

async function callDirectGeminiFormat(
  creds: DirectProviderCreds,
  systemInstruction: string,
  userPrompt: string,
  options?: DirectGenerateOptions
): Promise<string> {
  const model = creds.baseUrl?.trim() ? creds.model : normalizeGeminiModel(creds.model);
  const endpoint = buildGeminiGenerateEndpoint(model, creds.apiKey, creds.baseUrl);
  const bodyStr = JSON.stringify({
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: buildDirectGeminiGenerationConfig(model),
  });

  if (options?.onPartial && canUseBrowserStreamingFetch(creds.baseUrl)) {
    try {
      const sseUrl =
        endpoint.url.replace(':generateContent', ':streamGenerateContent') +
        (endpoint.url.includes('?') ? '&alt=sse' : '?alt=sse');
      const res = await fetch(sseUrl, {
        method: 'POST',
        headers: endpoint.headers,
        signal: options.signal,
        body: bodyStr,
      });
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('text/event-stream')) {
        let acc = '';
        await readBrowserSseStream(res, (chunk) => {
          try {
            const parsed = JSON.parse(chunk) as {
              candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            };
            const delta =
              parsed.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
            if (delta) {
              acc += delta;
              options.onPartial?.(acc);
            }
          } catch {
            // ignore partial SSE chunks
          }
        });
        if (acc.trim()) return acc.trim();
      } else if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Gemini API lỗi (${res.status}): ${txt.slice(0, 240)}`);
      }
    } catch (streamErr) {
      if (options.signal?.aborted) throw streamErr;
      // Gracefully fall back to standard smartFetch if SSE streaming isn't supported
    }
  }

  let res: SmartFetchResponse;
  try {
    res = await smartFetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
      body: bodyStr,
    });
  } catch (err) {
    throw wrapDirectFetchError(err, endpoint.url, creds.baseUrl);
  }
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gemini API lỗi (${res.status}): ${txt.slice(0, 240)}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return (data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '').trim();
}

async function callDirectAnthropicFormat(
  creds: DirectProviderCreds,
  systemInstruction: string,
  userPrompt: string,
  options?: DirectGenerateOptions
): Promise<string> {
  const url = buildAnthropicMessagesUrl(creds.baseUrl);
  const isOfficialAnthropic =
    !creds.baseUrl?.trim() || creds.baseUrl.toLowerCase().includes('api.anthropic.com');
  const model = isOfficialAnthropic ? normalizeClaudeModel(creds.model) : creds.model;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (isOfficialAnthropic) {
    headers['x-api-key'] = creds.apiKey;
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (isNativeNoCorsShell()) {
    // Native Desktop/Mobile has zero CORS preflight restrictions; send both auth headers
    if (creds.apiKey) {
      headers['x-api-key'] = creds.apiKey;
      headers.Authorization = `Bearer ${creds.apiKey}`;
    }
  } else {
    // In Web browsers, keep headers minimal to maximize CORS preflight compatibility on third-party gateways
    if (creds.apiKey) {
      headers['x-api-key'] = creds.apiKey;
    }
  }

  if (options?.onPartial && canUseBrowserStreamingFetch(creds.baseUrl)) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        signal: options.signal,
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          temperature: 0.15,
          stream: true,
          system: systemInstruction,
          messages: [{ role: 'user', content: userPrompt }],
        }),
      });
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('text/event-stream')) {
        let acc = '';
        await readBrowserSseStream(res, (chunk) => {
          try {
            const parsed = JSON.parse(chunk) as {
              type?: string;
              delta?: { type?: string; text?: string };
            };
            if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
              acc += parsed.delta.text;
              options.onPartial?.(acc);
            }
          } catch {
            // ignore non-delta events
          }
        });
        if (acc.trim()) return acc.trim();
      } else if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Claude API lỗi (${res.status}): ${txt.slice(0, 240)}`);
      }
    } catch (streamErr) {
      if (options.signal?.aborted) throw streamErr;
      // Fall back to standard smartFetch
    }
  }

  let res: SmartFetchResponse;
  try {
    res = await smartFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0.15,
        system: systemInstruction,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });
  } catch (err) {
    throw wrapDirectFetchError(err, url, creds.baseUrl);
  }
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Claude API lỗi (${res.status}): ${txt.slice(0, 240)}`);
  }
  const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
  return (
    data.content
      ?.filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('')
      .trim() ?? ''
  );
}

async function callDirectOpenAIFormat(
  creds: DirectProviderCreds,
  systemInstruction: string,
  userPrompt: string,
  options?: DirectGenerateOptions
): Promise<string> {
  const url = buildOpenAIChatUrl(creds.baseUrl, creds.provider);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (creds.apiKey) headers.Authorization = `Bearer ${creds.apiKey}`;

  const basePayload: Record<string, unknown> = {
    model: creds.model,
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: userPrompt },
    ],
  };
  if (!isGemini4TextModel(creds.model) && !/^o[134]/i.test(creds.model)) {
    basePayload.temperature = 0.15;
  }

  if (options?.onPartial && canUseBrowserStreamingFetch(creds.baseUrl)) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        signal: options.signal,
        body: JSON.stringify({ ...basePayload, stream: true }),
      });
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('text/event-stream')) {
        let acc = '';
        await readBrowserSseStream(res, (chunk) => {
          try {
            const parsed = JSON.parse(chunk) as {
              choices?: Array<{ delta?: { content?: string } }>;
            };
            const delta = parsed.choices?.[0]?.delta?.content ?? '';
            if (delta) {
              acc += delta;
              options.onPartial?.(acc);
            }
          } catch {
            // ignore keepalive chunks
          }
        });
        if (acc.trim()) return acc.trim();
      } else if (!res.ok) {
        const txt = await res.text();
        throw new Error(`${creds.provider.toUpperCase()} API lỗi (${res.status}): ${txt.slice(0, 240)}`);
      }
    } catch (streamErr) {
      if (options.signal?.aborted) throw streamErr;
      // Fall back to standard smartFetch
    }
  }

  let res: SmartFetchResponse;
  try {
    res = await smartFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(basePayload),
    });
  } catch (err) {
    throw wrapDirectFetchError(err, url, creds.baseUrl);
  }
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${creds.provider.toUpperCase()} API lỗi (${res.status}): ${txt.slice(0, 240)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{
      message?: { content?: string | Array<{ type?: string; text?: string }> };
    }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  return (content ?? '').trim();
}

export async function callDirectBrowserAI(
  creds: DirectProviderCreds,
  systemInstruction: string,
  userPrompt: string,
  options?: DirectGenerateOptions
): Promise<string> {
  if (!creds.apiKey && creds.provider !== 'custom') {
    throw new Error(`Chưa nhập API Key cho ${AI_PROVIDER_CATALOG[creds.provider].name}.`);
  }

  const effectiveCreds: DirectProviderCreds = options?.qualityMode
    ? {
        ...creds,
        model: resolveModelForQualityMode({
          provider: creds.provider,
          configuredModel: creds.model,
          baseUrl: creds.baseUrl,
          qualityMode: options.qualityMode,
        }),
      }
    : creds;

  const primaryFormat = resolveEffectiveApiFormat({
    provider: effectiveCreds.provider,
    apiKey: effectiveCreds.apiKey,
    baseUrl: effectiveCreds.baseUrl,
    apiFormat: effectiveCreds.apiFormat,
  });

  const runByFormat = (fmt: ResolvedApiFormat): Promise<string> => {
    if (fmt === 'gemini') return callDirectGeminiFormat(effectiveCreds, systemInstruction, userPrompt, options);
    if (fmt === 'anthropic') {
      return callDirectAnthropicFormat(effectiveCreds, systemInstruction, userPrompt, options);
    }
    return callDirectOpenAIFormat(effectiveCreds, systemInstruction, userPrompt, options);
  };

  try {
    return await runByFormat(primaryFormat);
  } catch (primaryErr) {
    const hasCustomBase = Boolean(effectiveCreds.baseUrl?.trim());
    const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    const isCorsErr = /cors|failed to fetch|networkerror|load failed/i.test(primaryMsg);

    // If an Anthropic/Gemini preflight failed on a custom gateway in Web browser, try minimal-header OpenAI format too!
    if (hasCustomBase && isCorsErr && primaryFormat !== 'openai') {
      try {
        return await callDirectOpenAIFormat(effectiveCreds, systemInstruction, userPrompt, options);
      } catch {
        // rethrow primary error below
      }
    }

    // On custom third-party gateways in 'auto' mode, retry alternate protocol on 404/405 route mismatch
    const isAuto = !effectiveCreds.apiFormat || effectiveCreds.apiFormat === 'auto';
    if (hasCustomBase && isAuto && isRouteMismatchError(primaryErr)) {
      const modelLower = (effectiveCreds.model || '').toLowerCase();
      const fallbacks: ResolvedApiFormat[] =
        primaryFormat === 'openai'
          ? modelLower.includes('claude')
            ? ['anthropic', 'gemini']
            : modelLower.includes('gemini')
              ? ['gemini', 'anthropic']
              : ['anthropic', 'gemini']
          : primaryFormat === 'anthropic'
            ? ['openai', 'gemini']
            : ['openai', 'anthropic'];

      for (const altFmt of fallbacks) {
        try {
          return await runByFormat(altFmt);
        } catch {
          // try next format
        }
      }
    }
    throw primaryErr;
  }
}

export async function discoverStandaloneGatewayModels(params: {
  baseUrl: string;
  apiKey?: string;
  apiFormat?: ApiFormat;
}): Promise<{ ok: boolean; models: string[]; endpoint: string; error?: string }> {
  const cleanBase = params.baseUrl.trim();
  if (!cleanBase) {
    return { ok: false, models: [], endpoint: '', error: 'Vui lòng nhập Base URL cổng API trước.' };
  }

  const isOfficialGoogle = cleanBase.toLowerCase().includes('generativelanguage.googleapis.com');
  const isOfficialAnthropic = cleanBase.toLowerCase().includes('api.anthropic.com');
  const formatHint: ResolvedApiFormat =
    params.apiFormat === 'gemini' || isOfficialGoogle
      ? 'gemini'
      : params.apiFormat === 'anthropic' || isOfficialAnthropic
        ? 'anthropic'
        : 'openai';

  const endpoint = buildModelsDiscoveryUrl(cleanBase, formatHint);
  const key = (params.apiKey ?? '').trim();

  // Keep headers minimal in Web browsers so third-party gateways don't reject CORS preflight on unknown headers!
  const buildHeaders = (style: 'bearer' | 'anthropic' | 'all'): Record<string, string> => {
    const h: Record<string, string> = {};
    if (!key) return h;
    if (isOfficialGoogle) return h; // uses ?key=
    if (style === 'bearer') {
      h.Authorization = `Bearer ${key}`;
    } else if (style === 'anthropic') {
      h['x-api-key'] = key;
      h['anthropic-version'] = '2023-06-01';
      if (isOfficialAnthropic) {
        h['anthropic-dangerous-direct-browser-access'] = 'true';
      }
    } else {
      h.Authorization = `Bearer ${key}`;
      h['x-api-key'] = key;
      h['anthropic-version'] = '2023-06-01';
    }
    return h;
  };

  const primaryHeaders = isOfficialAnthropic
    ? buildHeaders('anthropic')
    : isNativeNoCorsShell()
      ? buildHeaders('all')
      : buildHeaders('bearer');

  const tryEndpoints = Array.from(
    new Set([
      endpoint,
      endpoint.replace(/\/v1\/models$/i, '/models'),
    ])
  );

  let lastStatusError = '';
  for (const candidateUrl of tryEndpoints) {
    let fetchUrl = candidateUrl;
    if (key && isOfficialGoogle) {
      const sep = fetchUrl.includes('?') ? '&' : '?';
      fetchUrl = `${fetchUrl}${sep}key=${encodeURIComponent(key)}`;
    }
    try {
      let res = await smartFetch(fetchUrl, {
        method: 'GET',
        headers: primaryHeaders,
        timeoutMs: 25_000,
      });

      // If bearer auth returned 401/403 on a gateway expecting x-api-key, retry once with anthropic headers
      if ((res.status === 401 || res.status === 403) && key && !isOfficialGoogle && !isOfficialAnthropic) {
        res = await smartFetch(fetchUrl, {
          method: 'GET',
          headers: buildHeaders('anthropic'),
          timeoutMs: 25_000,
        });
      }

      if (!res.ok) {
        const body = await res.text();
        lastStatusError = `Cổng API trả về lỗi (${res.status}): ${body.slice(0, 220)}`;
        if (res.status === 404 || res.status === 405) continue;
        return { ok: false, models: [], endpoint: candidateUrl, error: lastStatusError };
      }

      const payload = (await res.json()) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rawList = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.models)
          ? payload.models
          : [];
      const models = Array.from(
        new Set(
          rawList
            .map((item) => (item.id || item.name || '').replace(/^models\//, '').trim())
            .filter(Boolean)
        )
      ).sort();

      return { ok: true, models, endpoint: candidateUrl };
    } catch (err) {
      const wrapped = wrapDirectFetchError(err, candidateUrl, cleanBase);
      return { ok: false, models: [], endpoint: candidateUrl, error: wrapped.message };
    }
  }

  return {
    ok: false,
    models: [],
    endpoint,
    error: lastStatusError || 'Không tải được danh sách Model từ cổng API.',
  };
}

async function callDirectGeminiStt(params: {
  creds: DirectProviderCreds;
  wavBase64: string;
  sourceLang: LanguageCode;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  signal?: AbortSignal;
}): Promise<string> {
  const model = params.creds.baseUrl?.trim()
    ? params.creds.sttModel || params.creds.model
    : normalizeGeminiModel(params.creds.sttModel || params.creds.model);
  const endpoint = buildGeminiGenerateEndpoint(model, params.creds.apiKey, params.creds.baseUrl);
  const sttPrompt = buildVerbatimTranscriptionPrompt(params.sourceLang, {
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });
  const bodyStr = JSON.stringify({
    contents: [
      {
        role: 'user',
        parts: [
          { text: sttPrompt },
          { inlineData: { mimeType: 'audio/wav', data: params.wavBase64 } },
        ],
      },
    ],
    generationConfig: isGemini4TextModel(model)
      ? { thinkingConfig: { thinkingLevel: 'low' } }
      : { temperature: 0.0 },
  });

  try {
    if (params.signal && canUseBrowserStreamingFetch(params.creds.baseUrl)) {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: endpoint.headers,
        signal: params.signal,
        body: bodyStr,
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Gemini Audio STT lỗi (${res.status}): ${txt.slice(0, 220)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawSource =
        data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      return sanitizeVerbatimTranscript(rawSource);
    }

    const sttRes = await smartFetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
      body: bodyStr,
    });
    if (!sttRes.ok) {
      const txt = await sttRes.text();
      throw new Error(`Gemini Audio STT lỗi (${sttRes.status}): ${txt.slice(0, 220)}`);
    }
    const sttData = (await sttRes.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawSource =
      sttData.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    return sanitizeVerbatimTranscript(rawSource);
  } catch (err) {
    if (params.signal?.aborted) throw err;
    throw wrapDirectFetchError(err, endpoint.url, params.creds.baseUrl);
  }
}

async function callDirectWhisperStt(params: {
  creds: DirectProviderCreds;
  wavBytes: Uint8Array;
  sourceLang: LanguageCode;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  signal?: AbortSignal;
}): Promise<string> {
  const isGroq = params.creds.provider === 'groq';
  const defaultModel = isGroq ? 'whisper-large-v3-turbo' : 'gpt-4o-mini-transcribe';
  const sttUrl = buildOpenAIChatUrl(params.creds.baseUrl, params.creds.provider).replace(
    /\/chat\/completions$/,
    '/audio/transcriptions'
  );

  const form = new FormData();
  const safeCopy = new Uint8Array(params.wavBytes.byteLength);
  safeCopy.set(params.wavBytes);
  const blob = new Blob([safeCopy], { type: 'audio/wav' });
  form.append('file', blob, 'speech.wav');
  form.append('model', params.creds.sttModel || defaultModel);
  form.append('language', params.sourceLang);
  form.append('response_format', 'json');
  form.append('temperature', '0');

  const whisperPrompt = buildWhisperPrompt({
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });
  if (whisperPrompt) {
    form.append('prompt', whisperPrompt);
  }

  const headers: Record<string, string> = {};
  if (params.creds.apiKey) {
    headers.Authorization = `Bearer ${params.creds.apiKey}`;
  }

  let res: Response;
  try {
    res = await fetch(sttUrl, {
      method: 'POST',
      headers,
      signal: params.signal,
      body: form,
    });
  } catch (err) {
    if (params.signal?.aborted) throw err;
    throw wrapDirectFetchError(err, sttUrl, params.creds.baseUrl);
  }

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${isGroq ? 'Groq Whisper' : 'OpenAI STT'} lỗi (${res.status}): ${txt.slice(0, 220)}`);
  }

  const data = (await res.json()) as { text?: string };
  return sanitizeVerbatimTranscript(data.text ?? '');
}

async function callDirectGeminiSinglePassAudio(params: {
  creds: DirectProviderCreds;
  wavBase64: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  signal?: AbortSignal;
}): Promise<{ sourceText: string; translatedText: string }> {
  const model = params.creds.baseUrl?.trim()
    ? params.creds.sttModel || params.creds.model
    : normalizeGeminiModel(params.creds.sttModel || params.creds.model);
  const endpoint = buildGeminiGenerateEndpoint(model, params.creds.apiKey, params.creds.baseUrl);
  const prompt = buildSinglePassAudioBilingualPrompt({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });

  const bodyStr = JSON.stringify({
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          { inlineData: { mimeType: 'audio/wav', data: params.wavBase64 } },
        ],
      },
    ],
    generationConfig: buildDirectGeminiGenerationConfig(model, {
      responseMimeType: 'application/json',
    }),
  });

  try {
    let rawText = '';
    if (params.signal && canUseBrowserStreamingFetch(params.creds.baseUrl)) {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: endpoint.headers,
        signal: params.signal,
        body: bodyStr,
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Gemini Audio 1-lượt lỗi (${res.status}): ${txt.slice(0, 220)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    } else {
      const res = await smartFetch(endpoint.url, {
        method: 'POST',
        headers: endpoint.headers,
        body: bodyStr,
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Gemini Audio 1-lượt lỗi (${res.status}): ${txt.slice(0, 220)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    }
    return parseSinglePassBilingualResponse(rawText);
  } catch (err) {
    if (params.signal?.aborted) throw err;
    throw wrapDirectFetchError(err, endpoint.url, params.creds.baseUrl);
  }
}

async function runStandaloneHedgedFallback<T>(params: {
  primaryRun: (signal: AbortSignal) => Promise<T>;
  groqRun?: (signal: AbortSignal) => Promise<T>;
  slowThresholdMs?: number;
}): Promise<{
  result: T;
  usedGroqFallback: boolean;
  fallbackReason?: 'error' | 'slow';
}> {
  const primaryAbort = new AbortController();
  if (!params.groqRun) {
    const result = await params.primaryRun(primaryAbort.signal);
    return { result, usedGroqFallback: false };
  }

  const groqRun = params.groqRun;
  const slowMs = clampSttSlowThresholdMs(params.slowThresholdMs);
  const groqAbort = new AbortController();

  return new Promise((resolve, reject) => {
    let settled = false;
    let groqLaunched = false;
    let primaryErr: unknown = null;
    let primaryDone = false;
    let groqDone = false;

    const finishSuccess = (
      result: T,
      usedGroqFallback: boolean,
      fallbackReason?: 'error' | 'slow'
    ) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(slowTimer);
      if (usedGroqFallback) {
        primaryAbort.abort();
      } else {
        groqAbort.abort();
      }
      resolve({ result, usedGroqFallback, fallbackReason });
    };

    const launchGroq = (reason: 'error' | 'slow') => {
      if (settled || groqLaunched) return;
      groqLaunched = true;
      groqRun(groqAbort.signal).then(
        (res) => finishSuccess(res, true, reason),
        (err) => {
          groqDone = true;
          if (settled) return;
          if (primaryDone) {
            settled = true;
            window.clearTimeout(slowTimer);
            reject(primaryErr ?? err);
          }
        }
      );
    };

    const slowTimer = window.setTimeout(() => {
      launchGroq('slow');
    }, slowMs);

    params.primaryRun(primaryAbort.signal).then(
      (res) => finishSuccess(res, false),
      (err) => {
        primaryDone = true;
        primaryErr = err;
        if (settled) return;
        window.clearTimeout(slowTimer);
        if (!groqLaunched) {
          launchGroq('error');
        } else if (groqDone) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}

export interface StandaloneAudioPipelineResult {
  sourceText: string;
  translatedText: string;
  latencyMs: number;
  providerUsed: AIProviderId;
  sttUsed: 'gemini' | 'openai' | 'groq';
  usedGroqFallback: boolean;
  fallbackReason?: 'error' | 'slow';
  singlePassUsed?: boolean;
  failoverCount: number;
}

/**
 * Unified Standalone Audio Pipeline (v1.7.0):
 * Supports Hybrid mode (Groq Whisper / Gemini Audio / OpenAI Transcribe -> KingOfAPI Haiku/Sonnet/Astra or any LLM),
 * Single-Pass Gemini Audio (1 round-trip), hedged slow/error auto-fallback to Groq Whisper,
 * SSE streaming partial updates, rolling 2-sentence context, and session hotwords.
 */
export async function runStandaloneAudioPipeline(params: {
  token: string;
  pcmBase64Chunks: string[];
  sampleRate: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  sttProvider: SttProviderId;
  translationProvider: AIProviderId;
  translationQualityMode: TranslationQualityMode;
  groqSttEnabled: boolean;
  groqSttAutoFallback: boolean;
  sttSlowThresholdMs: number;
  singlePassGeminiAudio: boolean;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  terms: GlossaryTerm[];
  onPartial?: (sourceText: string, translatedText: string) => void;
}): Promise<StandaloneAudioPipelineResult> {
  const startedAt = Date.now();
  const { wavBase64, wavBytes, rms } = encodePcm16Base64ToWavBase64(
    params.pcmBase64Chunks,
    params.sampleRate
  );
  if (rms < 0.011) {
    return {
      sourceText: '',
      translatedText: '',
      latencyMs: 0,
      providerUsed: params.translationProvider,
      sttUsed: 'gemini',
      usedGroqFallback: false,
      failoverCount: 0,
    };
  }

  const groqCandidates = params.groqSttEnabled
    ? await resolveStandaloneKeyCandidates(params.token, 'groq')
    : [];
  const geminiAudioCandidates = (await resolveStandaloneKeyCandidates(params.token, 'gemini')).filter(
    (c) =>
      c.apiKey &&
      resolveEffectiveApiFormat({
        provider: 'gemini',
        apiKey: c.apiKey,
        baseUrl: c.baseUrl,
        apiFormat: c.apiFormat,
      }) === 'gemini'
  );
  const openaiSttCandidates = (await resolveStandaloneKeyCandidates(params.token, 'openai')).filter(
    (c) => c.apiKey
  );

  // Pick primary STT provider respecting user preference & Groq toggle
  let primaryStt: 'groq' | 'openai' | 'gemini' = 'gemini';
  let primarySttCandidates: DirectProviderCreds[] = [];

  if (params.sttProvider === 'groq' && params.groqSttEnabled && groqCandidates.length > 0) {
    primaryStt = 'groq';
    primarySttCandidates = groqCandidates;
  } else if (params.sttProvider === 'openai' && openaiSttCandidates.length > 0) {
    primaryStt = 'openai';
    primarySttCandidates = openaiSttCandidates;
  } else if (geminiAudioCandidates.length > 0) {
    primaryStt = 'gemini';
    primarySttCandidates = geminiAudioCandidates;
  } else if (params.groqSttEnabled && groqCandidates.length > 0) {
    primaryStt = 'groq';
    primarySttCandidates = groqCandidates;
  } else if (openaiSttCandidates.length > 0) {
    primaryStt = 'openai';
    primarySttCandidates = openaiSttCandidates;
  } else {
    throw new Error(
      'Chưa có API Key nhận diện giọng nói (Groq Whisper, Google Gemini hoặc OpenAI). Hãy thêm Key trong Cài đặt.'
    );
  }

  const transResolved = await resolveStandaloneEffectiveProvider(
    params.token,
    params.translationProvider
  );
  const transProvider = transResolved.provider;
  const transCandidates = await resolveStandaloneKeyCandidates(params.token, transProvider);
  if (transCandidates.length === 0) {
    throw new Error(
      `Chưa có API Key cho bộ dịch ${AI_PROVIDER_CATALOG[transProvider].name}. Hãy thêm Key trong Cài đặt.`
    );
  }

  const canGroqFallback =
    params.groqSttEnabled &&
    params.groqSttAutoFallback &&
    primaryStt !== 'groq' &&
    groqCandidates.length > 0;

  let totalFailover = 0;

  // Fast Path: Single-Pass Gemini Audio -> Bilingual JSON (1 round-trip) when Gemini does both STT & Translation
  const canSinglePass =
    params.singlePassGeminiAudio &&
    primaryStt === 'gemini' &&
    transProvider === 'gemini' &&
    params.sourceLang !== params.targetLang;

  if (canSinglePass) {
    const hedged = await runStandaloneHedgedFallback<{
      sourceText: string;
      translatedText?: string;
      fromSinglePass: boolean;
      failoverCount: number;
    }>({
      slowThresholdMs: params.sttSlowThresholdMs,
      primaryRun: async (signal) => {
        const exec = await executeStandaloneWithFailover({
          candidates: primarySttCandidates,
          run: (creds) =>
            callDirectGeminiSinglePassAudio({
              creds,
              wavBase64,
              sourceLang: params.sourceLang,
              targetLang: params.targetLang,
              hotwords: params.hotwords,
              recentContext: params.recentContext,
              signal,
            }),
        });
        return {
          sourceText: exec.result.sourceText,
          translatedText: exec.result.translatedText,
          fromSinglePass: true,
          failoverCount: exec.failoverCount,
        };
      },
      groqRun: canGroqFallback
        ? async (signal) => {
            const exec = await executeStandaloneWithFailover({
              candidates: groqCandidates,
              run: (creds) =>
                callDirectWhisperStt({
                  creds,
                  wavBytes,
                  sourceLang: params.sourceLang,
                  hotwords: params.hotwords,
                  recentContext: params.recentContext,
                  signal,
                }),
            });
            return {
              sourceText: exec.result,
              fromSinglePass: false,
              failoverCount: exec.failoverCount,
            };
          }
        : undefined,
    });

    totalFailover += hedged.result.failoverCount;
    if (!hedged.result.sourceText) {
      return {
        sourceText: '',
        translatedText: '',
        latencyMs: Date.now() - startedAt,
        providerUsed: transProvider,
        sttUsed: hedged.usedGroqFallback ? 'groq' : 'gemini',
        usedGroqFallback: hedged.usedGroqFallback,
        fallbackReason: hedged.fallbackReason,
        failoverCount: totalFailover,
      };
    }

    if (hedged.result.fromSinglePass && hedged.result.translatedText) {
      return {
        sourceText: hedged.result.sourceText,
        translatedText: hedged.result.translatedText,
        latencyMs: Date.now() - startedAt,
        providerUsed: 'gemini',
        sttUsed: 'gemini',
        usedGroqFallback: false,
        singlePassUsed: true,
        failoverCount: totalFailover,
      };
    }

    // Fallback path: Groq transcribed fast -> now translate with streaming!
    params.onPartial?.(hedged.result.sourceText, '');
    const sys = buildMedicalSystemInstruction({
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.terms,
      sourceText: hedged.result.sourceText,
      hotwords: params.hotwords,
      recentContext: params.recentContext,
    });
    const tPrompt = `Dịch chính xác nguyên nghĩa câu sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch, tuyệt đối không thêm thông tin ngoài câu gốc):\n\n${hedged.result.sourceText}`;
    const transExec = await executeStandaloneWithFailover({
      candidates: transCandidates,
      run: (creds) =>
        callDirectBrowserAI(creds, sys, tPrompt, {
          qualityMode: params.translationQualityMode,
          onPartial: params.onPartial
            ? (partialDst) => params.onPartial?.(hedged.result.sourceText, partialDst)
            : undefined,
        }),
    });
    totalFailover += transExec.failoverCount;
    return {
      sourceText: hedged.result.sourceText,
      translatedText: transExec.result.trim(),
      latencyMs: Date.now() - startedAt,
      providerUsed: transProvider,
      sttUsed: 'groq',
      usedGroqFallback: hedged.usedGroqFallback,
      fallbackReason: hedged.fallbackReason,
      failoverCount: totalFailover,
    };
  }

  // Standard / Hybrid 2-step Pipeline (Groq/Gemini/OpenAI STT -> Any Translator with Streaming)
  const sttOutcome = await runStandaloneHedgedFallback<{ text: string; failoverCount: number }>({
    slowThresholdMs: params.sttSlowThresholdMs,
    primaryRun: async (signal) => {
      const exec = await executeStandaloneWithFailover({
        candidates: primarySttCandidates,
        run: (creds) =>
          primaryStt === 'gemini'
            ? callDirectGeminiStt({
                creds,
                wavBase64,
                sourceLang: params.sourceLang,
                hotwords: params.hotwords,
                recentContext: params.recentContext,
                signal,
              })
            : callDirectWhisperStt({
                creds,
                wavBytes,
                sourceLang: params.sourceLang,
                hotwords: params.hotwords,
                recentContext: params.recentContext,
                signal,
              }),
      });
      return { text: exec.result, failoverCount: exec.failoverCount };
    },
    groqRun: canGroqFallback
      ? async (signal) => {
          const exec = await executeStandaloneWithFailover({
            candidates: groqCandidates,
            run: (creds) =>
              callDirectWhisperStt({
                creds,
                wavBytes,
                sourceLang: params.sourceLang,
                hotwords: params.hotwords,
                recentContext: params.recentContext,
                signal,
              }),
          });
          return { text: exec.result, failoverCount: exec.failoverCount };
        }
      : undefined,
  });

  totalFailover += sttOutcome.result.failoverCount;
  const sourceText = sttOutcome.result.text;
  const sttUsed: 'gemini' | 'openai' | 'groq' = sttOutcome.usedGroqFallback ? 'groq' : primaryStt;

  if (!sourceText) {
    return {
      sourceText: '',
      translatedText: '',
      latencyMs: Date.now() - startedAt,
      providerUsed: transProvider,
      sttUsed,
      usedGroqFallback: sttOutcome.usedGroqFallback,
      fallbackReason: sttOutcome.fallbackReason,
      failoverCount: totalFailover,
    };
  }

  if (params.sourceLang === params.targetLang) {
    return {
      sourceText,
      translatedText: sourceText,
      latencyMs: Date.now() - startedAt,
      providerUsed: transProvider,
      sttUsed,
      usedGroqFallback: sttOutcome.usedGroqFallback,
      fallbackReason: sttOutcome.fallbackReason,
      failoverCount: totalFailover,
    };
  }

  params.onPartial?.(sourceText, '');

  const sys = buildMedicalSystemInstruction({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.terms,
    sourceText,
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });
  const translatePrompt = `Dịch chính xác nguyên nghĩa câu sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch, tuyệt đối không thêm thông tin ngoài câu gốc):\n\n${sourceText}`;

  const transExec = await executeStandaloneWithFailover({
    candidates: transCandidates,
    run: (creds) =>
      callDirectBrowserAI(creds, sys, translatePrompt, {
        qualityMode: params.translationQualityMode,
        onPartial: params.onPartial
          ? (partialDst) => params.onPartial?.(sourceText, partialDst)
          : undefined,
      }),
  });
  totalFailover += transExec.failoverCount;

  return {
    sourceText,
    translatedText: transExec.result.trim(),
    latencyMs: Date.now() - startedAt,
    providerUsed: transProvider,
    sttUsed,
    usedGroqFallback: sttOutcome.usedGroqFallback,
    fallbackReason: sttOutcome.fallbackReason,
    failoverCount: totalFailover,
  };
}

export async function callDirectGeminiAudioTranslate(params: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  pcmBase64Chunks: string[];
  sampleRate: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  terms: GlossaryTerm[];
  hotwords?: string;
  recentContext?: RecentContextSegment[];
}): Promise<{ sourceText: string; translatedText: string; latencyMs: number }> {
  const startedAt = Date.now();
  const { wavBase64, rms } = encodePcm16Base64ToWavBase64(
    params.pcmBase64Chunks,
    params.sampleRate
  );
  if (rms < 0.015) {
    return { sourceText: '', translatedText: '', latencyMs: 0 };
  }

  const creds: DirectProviderCreds = {
    provider: 'gemini',
    apiKey: params.apiKey,
    model: params.model,
    baseUrl: params.baseUrl,
    apiFormat: 'gemini',
  };

  const sourceText = await callDirectGeminiStt({
    creds,
    wavBase64,
    sourceLang: params.sourceLang,
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });

  if (!sourceText) {
    return { sourceText: '', translatedText: '', latencyMs: Date.now() - startedAt };
  }

  if (params.sourceLang === params.targetLang) {
    return { sourceText, translatedText: sourceText, latencyMs: Date.now() - startedAt };
  }

  const systemInstruction = buildMedicalSystemInstruction({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.terms,
    sourceText,
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });
  const translatePrompt = `Dịch chính xác nguyên nghĩa câu sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch, tuyệt đối không thêm thông tin ngoài câu gốc):\n\n${sourceText}`;

  const translatedText = await callDirectGeminiFormat(creds, systemInstruction, translatePrompt);

  return {
    sourceText,
    translatedText: translatedText.trim(),
    latencyMs: Date.now() - startedAt,
  };
}

/**
 * Direct browser WebSocket to Google Gemini 4 Live Translate (works natively on GitHub Pages HTTPS!).
 */
export function openBrowserGeminiLiveSocket(params: {
  apiKey: string;
  model: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  terms: GlossaryTerm[];
  enableTts: boolean;
  onReady: () => void;
  onPartial: (sourceText: string, translatedText: string) => void;
  onSegment: (sourceText: string, translatedText: string, latencyMs: number) => void;
  onAudioOutput: (pcm24Base64: string) => void;
  onError: (reason: string) => void;
}): { sendPcm16: (base64: string) => void; close: () => void } {
  const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(
    params.apiKey
  )}`;
  const ws = new WebSocket(wsUrl);
  let setupComplete = false;
  let closed = false;
  let pendingSource = '';
  let pendingTranslated = '';
  let lastAudioSentAt = Date.now();
  let flushTimer: number | null = null;

  const flush = () => {
    if (flushTimer !== null) {
      window.clearTimeout(flushTimer);
      flushTimer = null;
    }
    const src = pendingSource.trim();
    const dst = pendingTranslated.trim();
    if (src || dst) {
      pendingSource = '';
      pendingTranslated = '';
      params.onSegment(src, dst, Math.max(150, Date.now() - lastAudioSentAt));
    }
  };

  ws.onopen = () => {
    const modelName = params.model.startsWith('models/')
      ? params.model
      : `models/${params.model}`;
    const systemInstruction = buildMedicalSystemInstruction({
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.terms,
      maxTerms: 0,
    });
    const setup: Record<string, unknown> = {
      model: modelName,
      systemInstruction: { parts: [{ text: systemInstruction }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      generationConfig: { responseModalities: ['AUDIO'] },
    };
    if (modelName.includes('live-translate')) {
      setup.translationConfig = {
        targetLanguageCode: LANGUAGES[params.targetLang].geminiCode,
      };
    }
    ws.send(JSON.stringify({ setup }));
  };

  ws.onmessage = async (event) => {
    if (closed) return;
    try {
      const rawText =
        typeof event.data === 'string'
          ? event.data
          : event.data instanceof Blob
            ? await event.data.text()
            : '';
      const msg = JSON.parse(rawText) as {
        setupComplete?: unknown;
        serverContent?: {
          inputTranscription?: { text?: string };
          outputTranscription?: { text?: string };
          turnComplete?: boolean;
          modelTurn?: {
            parts?: Array<{
              text?: string;
              inlineData?: { mimeType?: string; data?: string };
            }>;
          };
        };
      };
      if (msg.setupComplete && !setupComplete) {
        setupComplete = true;
        params.onReady();
        return;
      }
      const sc = msg.serverContent;
      if (!sc) return;
      let changed = false;
      if (sc.inputTranscription?.text) {
        pendingSource += sc.inputTranscription.text;
        changed = true;
      }
      if (sc.outputTranscription?.text) {
        pendingTranslated += sc.outputTranscription.text;
        changed = true;
      }
      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.text) {
            pendingTranslated += part.text;
            changed = true;
          }
          if (
            params.enableTts &&
            part.inlineData?.data &&
            part.inlineData.mimeType?.startsWith('audio/pcm')
          ) {
            params.onAudioOutput(part.inlineData.data);
          }
        }
      }
      if (changed) {
        params.onPartial(pendingSource.trim(), pendingTranslated.trim());
        if (flushTimer !== null) window.clearTimeout(flushTimer);
        flushTimer = window.setTimeout(flush, 2400);
      }
      if (sc.turnComplete) flush();
    } catch {
      // ignore non-json frames
    }
  };

  ws.onerror = () => {
    if (!closed) params.onError('Kết nối trực tiếp Gemini Live WebSocket gặp sự cố');
  };

  ws.onclose = (evt) => {
    if (flushTimer !== null) window.clearTimeout(flushTimer);
    if (!closed && !setupComplete) {
      params.onError(`Gemini Live đóng kết nối (code ${evt.code})`);
    }
    closed = true;
  };

  return {
    sendPcm16(base64: string) {
      if (closed || !setupComplete || ws.readyState !== WebSocket.OPEN) return;
      lastAudioSentAt = Date.now();
      ws.send(
        JSON.stringify({
          realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: base64 } },
        })
      );
    },
    close() {
      if (closed) return;
      closed = true;
      flush();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    },
  };
}

// ===================== BROWSER STANDALONE DATA STORE API =====================

function triggerDownload(filename: string, content: string | Blob, mime: string): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsv(val: string): string {
  const safe = neutralizeSpreadsheetFormula(val);
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function buildBrowserGlossaryWorkbookBlob(
  sheetName: string,
  rows: ReadonlyArray<{
    language: string;
    sourceTerm: string;
    vietnameseTerm: string;
    abbreviation: string;
    notes: string;
  }>
): Promise<Blob> {
  const mod = await import('write-excel-file/browser');
  const writeXlsxFile = mod.default;
  const headerStyle = {
    fontWeight: 'bold' as const,
    textColor: '#FFFFFF',
    backgroundColor: '#0F766E',
  };

  const sheetData = [
    GLOSSARY_EXCEL_HEADERS.map((label) => ({ type: String, value: label, ...headerStyle })),
    ...rows.map((r) => [
      { type: String, value: neutralizeSpreadsheetFormula(r.language) },
      { type: String, value: neutralizeSpreadsheetFormula(r.sourceTerm) },
      { type: String, value: neutralizeSpreadsheetFormula(r.vietnameseTerm) },
      { type: String, value: neutralizeSpreadsheetFormula(r.abbreviation) },
      { type: String, value: neutralizeSpreadsheetFormula(r.notes) },
    ]),
  ];

  return writeXlsxFile(sheetData, {
    sheet: sheetName,
    columns: [{ width: 22 }, { width: 36 }, { width: 42 }, { width: 16 }, { width: 48 }],
  }).toBlob();
}

export const standaloneStore = {
  async getUserByToken(token: string): Promise<UserAccount | null> {
    await ensureSeeded();
    if (!token) return null;
    const sessions = readJson<StoredLocalSession[]>('auth_sessions', []);
    const found = sessions.find((s) => s.token === token);
    if (!found || new Date(found.expiresAt).getTime() <= Date.now()) return null;
    const users = readJson<StoredLocalUser[]>('users', []);
    const user = users.find((u) => u.id === found.userId && u.isActive);
    return user ? stripPassword(user) : null;
  },

  async requireRole(token: string, allowed: UserRole[]): Promise<UserAccount> {
    const user = await this.getUserByToken(token);
    if (!user) {
      throw new Error('Vui lòng đăng nhập tài khoản Quản trị viên hoặc Biên tập viên để thực hiện thao tác này.');
    }
    if (!allowed.includes(user.role)) {
      throw new Error('Tài khoản của bạn chưa được cấp quyền thực hiện thao tác này.');
    }
    return user;
  },

  async authMe(token: string): Promise<AuthStatusResponse> {
    await ensureSeeded();
    const user = await this.getUserByToken(token);
    const users = readJson<StoredLocalUser[]>('users', []);
    const hasAdmin = users.some((u) => u.role === 'admin');
    const pendingChange = users.some(
      (u) => u.role === 'admin' && u.isActive && Boolean(u.mustChangePassword)
    );
    return {
      authenticated: Boolean(user),
      user,
      needsAdminSetup: !hasAdmin,
      defaultAdminActive: pendingChange,
    };
  },

  async setupInitialAdmin(payload: {
    username: string;
    displayName?: string;
    department?: string;
    password: string;
  }): Promise<AuthSessionResponse> {
    await ensureSeeded();
    const users = readJson<StoredLocalUser[]>('users', []);
    if (users.some((u) => u.role === 'admin')) {
      throw new Error('Hệ thống đã hoàn tất khởi tạo Quản trị viên. Vui lòng đăng nhập bình thường.');
    }
    const username = payload.username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      throw new Error('Tên đăng nhập chỉ gồm chữ thường, số, dấu chấm/gạch ngang (3–32 ký tự).');
    }
    const pwCheck = validatePasswordPolicy(payload.password, { role: 'admin', username });
    if (!pwCheck.ok) {
      throw new Error(pwCheck.error);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const token = `${uid()}-${uid()}`;
    const created: StoredLocalUser = {
      id: uid(),
      username,
      displayName: payload.displayName?.trim() || 'Quản trị viên Hệ thống',
      department: payload.department?.trim() || 'Ban Quản trị NCH',
      role: 'admin',
      isActive: true,
      mustChangePassword: false,
      createdAt: nowIso,
      lastLoginAt: nowIso,
      passwordHash: await hashLocalPassword(payload.password.trim()),
    };
    users.push(created);
    writeJson('users', users);

    const sessions = readJson<StoredLocalSession[]>('auth_sessions', []).filter(
      (s) => new Date(s.expiresAt).getTime() > Date.now()
    );
    sessions.push({ token, userId: created.id, expiresAt });
    writeJson('auth_sessions', sessions);

    return { token, user: stripPassword(created), expiresAt };
  },

  async login(username: string, password: string): Promise<AuthSessionResponse> {
    await ensureSeeded();
    const users = readJson<StoredLocalUser[]>('users', []);
    if (!users.some((u) => u.role === 'admin')) {
      throw new Error(
        'Hệ thống chưa được khởi tạo tài khoản Quản trị viên. Hãy hoàn tất bước Khởi tạo Quản trị lần đầu.'
      );
    }
    const idx = users.findIndex(
      (u) => u.username.toLowerCase() === username.trim().toLowerCase()
    );
    if (idx < 0 || !users[idx].isActive) {
      throw new Error('Tên đăng nhập, mật khẩu không đúng hoặc tài khoản đã bị khóa.');
    }
    const ok = await verifyLocalPassword(password, users[idx].passwordHash);
    if (!ok) {
      throw new Error('Tên đăng nhập, mật khẩu không đúng hoặc tài khoản đã bị khóa.');
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const token = `${uid()}-${uid()}`;
    users[idx].lastLoginAt = now.toISOString();
    writeJson('users', users);

    const sessions = readJson<StoredLocalSession[]>('auth_sessions', []).filter(
      (s) => new Date(s.expiresAt).getTime() > Date.now()
    );
    sessions.push({ token, userId: users[idx].id, expiresAt });
    writeJson('auth_sessions', sessions);

    return { token, user: stripPassword(users[idx]), expiresAt };
  },

  async logout(token: string): Promise<void> {
    const sessions = readJson<StoredLocalSession[]>('auth_sessions', []).filter(
      (s) => s.token !== token
    );
    writeJson('auth_sessions', sessions);
  },

  async changePassword(token: string, currentPassword: string, newPassword: string): Promise<void> {
    const actor = await this.requireRole(token, ['admin', 'editor', 'viewer']);
    const users = readJson<StoredLocalUser[]>('users', []);
    const idx = users.findIndex((u) => u.id === actor.id);
    if (idx < 0) throw new Error('Không tìm thấy tài khoản.');
    const ok = await verifyLocalPassword(currentPassword, users[idx].passwordHash);
    if (!ok) throw new Error('Mật khẩu hiện tại không chính xác.');
    const pwCheck = validatePasswordPolicy(newPassword, {
      role: users[idx].role,
      username: users[idx].username,
    });
    if (!pwCheck.ok) throw new Error(pwCheck.error);
    users[idx].passwordHash = await hashLocalPassword(newPassword.trim());
    users[idx].mustChangePassword = false;
    writeJson('users', users);
  },

  async adminListUsers(token: string): Promise<UserAccount[]> {
    await this.requireRole(token, ['admin']);
    return readJson<StoredLocalUser[]>('users', []).map(stripPassword);
  },

  async adminCreateUser(
    token: string,
    payload: {
      username: string;
      displayName: string;
      department?: string;
      role: UserRole;
      password: string;
    }
  ): Promise<UserAccount> {
    await this.requireRole(token, ['admin']);
    const username = payload.username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      throw new Error('Tên đăng nhập chỉ gồm chữ thường, số, dấu chấm/gạch ngang (3–32 ký tự).');
    }
    const pwCheck = validatePasswordPolicy(payload.password, {
      role: payload.role,
      username,
    });
    if (!pwCheck.ok) {
      throw new Error(pwCheck.error);
    }
    const users = readJson<StoredLocalUser[]>('users', []);
    if (users.some((u) => u.username.toLowerCase() === username)) {
      throw new Error(`Tên đăng nhập "${username}" đã tồn tại.`);
    }
    const created: StoredLocalUser = {
      id: uid(),
      username,
      displayName: payload.displayName.trim() || username,
      department: payload.department?.trim() || undefined,
      role: payload.role,
      isActive: true,
      mustChangePassword: false,
      createdAt: new Date().toISOString(),
      passwordHash: await hashLocalPassword(payload.password.trim()),
    };
    users.push(created);
    writeJson('users', users);
    return stripPassword(created);
  },

  async adminUpdateUser(
    token: string,
    id: string,
    patch: {
      displayName?: string;
      department?: string;
      role?: UserRole;
      isActive?: boolean;
      newPassword?: string;
    }
  ): Promise<UserAccount> {
    await this.requireRole(token, ['admin']);
    const users = readJson<StoredLocalUser[]>('users', []);
    const idx = users.findIndex((u) => u.id === id);
    if (idx < 0) throw new Error('Không tìm thấy tài khoản.');
    const cur = users[idx];
    const nextRole = patch.role ?? cur.role;
    const nextActive = typeof patch.isActive === 'boolean' ? patch.isActive : cur.isActive;
    const activeAdmins = users.filter((u) => u.role === 'admin' && u.isActive).length;
    if (cur.role === 'admin' && cur.isActive && (nextRole !== 'admin' || !nextActive) && activeAdmins <= 1) {
      throw new Error('Không thể hạ quyền hoặc khóa Quản trị viên duy nhất.');
    }
    if (patch.displayName?.trim()) cur.displayName = patch.displayName.trim();
    if (patch.department !== undefined) cur.department = patch.department.trim() || undefined;
    cur.role = nextRole;
    cur.isActive = nextActive;
    if (patch.newPassword?.trim()) {
      const pwCheck = validatePasswordPolicy(patch.newPassword, {
        role: nextRole,
        username: cur.username,
      });
      if (!pwCheck.ok) throw new Error(pwCheck.error);
      cur.passwordHash = await hashLocalPassword(patch.newPassword.trim());
    }
    users[idx] = cur;
    writeJson('users', users);
    return stripPassword(cur);
  },

  async adminDeleteUser(token: string, id: string): Promise<{ ok: boolean }> {
    const admin = await this.requireRole(token, ['admin']);
    if (admin.id === id) throw new Error('Không thể tự xóa tài khoản đang đăng nhập.');
    const users = readJson<StoredLocalUser[]>('users', []);
    const target = users.find((u) => u.id === id);
    if (!target) throw new Error('Không tìm thấy tài khoản.');
    const activeAdmins = users.filter((u) => u.role === 'admin' && u.isActive).length;
    if (target.role === 'admin' && target.isActive && activeAdmins <= 1) {
      throw new Error('Không thể xóa Quản trị viên duy nhất.');
    }
    writeJson('users', users.filter((u) => u.id !== id));
    return { ok: true };
  },

  async requireAuth(token: string): Promise<UserAccount> {
    const user = await this.getUserByToken(token);
    if (!user) {
      throw new Error(
        'Vui lòng đăng nhập tài khoản để sử dụng phiên dịch AI và quản lý API Key. Tài khoản chưa đăng nhập không được phép dùng API Quản trị mặc định.'
      );
    }
    return user;
  },

  async getSettings(token = ''): Promise<AppSettings> {
    await ensureSeeded();
    const user = token ? await this.getUserByToken(token) : null;
    const isAdmin = user?.role === 'admin';
    const isLoggedIn = Boolean(user);
    const doc = getSettingsDoc();
    const allKeys = isLoggedIn ? readLocalApiKeysWithCooldownReset() : [];

    const providers = {} as Record<AIProviderId, ProviderConfigStatus>;
    for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
      const p = doc.providers[id];
      const pAdmin = allKeys.filter((k) => k.scope === 'admin' && k.provider === id && k.enabled);
      const pUser = user
        ? allKeys.filter(
            (k) => k.scope === 'user' && k.ownerUserId === user.id && k.provider === id && k.enabled
          )
        : [];
      const maskedKey =
        isAdmin && pAdmin.length > 0
          ? maskKey(deobfuscateLocalSecret(pAdmin[0].secret))
          : undefined;
      const effectiveSource: 'user' | 'admin' | 'none' = !isLoggedIn
        ? 'none'
        : pUser.length > 0
          ? 'user'
          : pAdmin.length > 0
            ? 'admin'
            : 'none';

      providers[id] = {
        provider: id,
        hasServerKey: isLoggedIn && pAdmin.length > 0,
        maskedKey,
        adminKeyCount: isLoggedIn ? pAdmin.length : 0,
        userKeyCount: isLoggedIn ? pUser.length : 0,
        effectiveSource,
        model: p.model,
        liveModel: p.liveModel,
        sttModel: p.sttModel,
        baseUrl: isAdmin ? p.baseUrl : undefined,
      };
    }
    return {
      engineMode: doc.engineMode,
      liveProvider: doc.liveProvider,
      sttProvider: doc.sttProvider,
      groqSttEnabled: doc.groqSttEnabled,
      groqSttAutoFallback: doc.groqSttAutoFallback,
      sttSlowThresholdMs: doc.sttSlowThresholdMs,
      translationProvider: doc.translationProvider,
      translationQualityMode: doc.translationQualityMode,
      singlePassGeminiAudio: doc.singlePassGeminiAudio,
      sessionHotwords: doc.sessionHotwords,
      summaryProvider: doc.summaryProvider,
      enableTts: doc.enableTts,
      ttsVoice: doc.ttsVoice,
      ttsRate: doc.ttsRate,
      speechPacePreset: doc.speechPacePreset,
      silencePauseMs: doc.silencePauseMs,
      maxUtteranceMs: doc.maxUtteranceMs,
      noiseSensitivity: doc.noiseSensitivity,
      fontSizePx: doc.fontSizePx,
      ledTheme: doc.ledTheme,
      displayPrefs: doc.displayPrefs,
      customDisplayPresets: doc.customDisplayPresets,
      saveHistoryLocally: doc.saveHistoryLocally,
      allowClientKeyOverride: true,
      providers,
    };
  },

  async updateSettings(token: string, patch: Record<string, unknown>): Promise<AppSettings> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    const doc = getSettingsDoc();
    const p = patch as Partial<StandaloneSettingsDoc> & {
      displayPrefs?: Partial<DisplayPreferences>;
      customDisplayPresets?: DisplayPreset[];
      providerUpdates?: Partial<
        Record<
          AIProviderId,
          { apiKey?: string | null; model?: string; liveModel?: string; sttModel?: string; baseUrl?: string }
        >
      >;
    };
    if (p.providerUpdates && user.role !== 'admin') {
      const triesThirdParty =
        Boolean(p.providerUpdates.custom) ||
        Object.values(p.providerUpdates).some(
          (u) => u && typeof u.baseUrl === 'string' && u.baseUrl.trim().length > 0
        );
      if (triesThirdParty) {
        throw new Error(
          '403: Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình cổng API bên thứ 3 hoặc Base URL tùy chỉnh.'
        );
      }
    }
    if (p.engineMode) doc.engineMode = p.engineMode;
    if (p.liveProvider) doc.liveProvider = p.liveProvider;
    if (p.sttProvider) doc.sttProvider = p.sttProvider;
    if (typeof p.groqSttEnabled === 'boolean') doc.groqSttEnabled = p.groqSttEnabled;
    if (typeof p.groqSttAutoFallback === 'boolean') {
      doc.groqSttAutoFallback = p.groqSttAutoFallback;
    }
    if (typeof p.sttSlowThresholdMs === 'number') {
      doc.sttSlowThresholdMs = clampSttSlowThresholdMs(p.sttSlowThresholdMs);
    }
    if (p.translationProvider) doc.translationProvider = p.translationProvider;
    if (isValidTranslationQualityMode(p.translationQualityMode)) {
      doc.translationQualityMode = p.translationQualityMode;
    }
    if (typeof p.singlePassGeminiAudio === 'boolean') {
      doc.singlePassGeminiAudio = p.singlePassGeminiAudio;
    }
    if (typeof p.sessionHotwords === 'string') {
      doc.sessionHotwords = sanitizeSessionHotwords(p.sessionHotwords);
    }
    if (p.summaryProvider) doc.summaryProvider = p.summaryProvider;
    if (typeof p.enableTts === 'boolean') doc.enableTts = p.enableTts;
    if (typeof p.ttsVoice === 'string') doc.ttsVoice = p.ttsVoice.trim() || 'default';
    if (
      p.speechPacePreset !== undefined ||
      p.silencePauseMs !== undefined ||
      p.maxUtteranceMs !== undefined ||
      p.noiseSensitivity !== undefined ||
      p.ttsRate !== undefined
    ) {
      const presetChangedToNamed =
        p.speechPacePreset &&
        p.speechPacePreset !== 'custom' &&
        p.silencePauseMs === undefined &&
        p.maxUtteranceMs === undefined;
      const timing = clampSpeechTimingConfig({
        speechPacePreset: p.speechPacePreset ?? doc.speechPacePreset,
        silencePauseMs: presetChangedToNamed ? undefined : (p.silencePauseMs ?? doc.silencePauseMs),
        maxUtteranceMs: presetChangedToNamed ? undefined : (p.maxUtteranceMs ?? doc.maxUtteranceMs),
        noiseSensitivity: p.noiseSensitivity ?? doc.noiseSensitivity,
        ttsRate: p.ttsRate ?? doc.ttsRate,
      });
      doc.speechPacePreset = timing.speechPacePreset;
      doc.silencePauseMs = timing.silencePauseMs;
      doc.maxUtteranceMs = timing.maxUtteranceMs;
      doc.noiseSensitivity = timing.noiseSensitivity;
      doc.ttsRate = timing.ttsRate;
    }
    if (p.displayPrefs || typeof p.fontSizePx === 'number' || p.ledTheme) {
      const nextDisplayInput: Partial<DisplayPreferences> = {
        ...doc.displayPrefs,
        ...(p.displayPrefs ?? {}),
      };
      if (typeof p.fontSizePx === 'number' && p.displayPrefs?.cabinFontSizePx === undefined) {
        nextDisplayInput.cabinFontSizePx = p.fontSizePx;
      }
      if (p.ledTheme && p.displayPrefs?.ledColorPreset === undefined) {
        nextDisplayInput.ledColorPreset = p.ledTheme === 'light' ? 'light_ink' : 'dark_white';
      }
      doc.displayPrefs = normalizeDisplayPreferences(nextDisplayInput, {
        fontSizePx: doc.fontSizePx,
        ledTheme: doc.ledTheme,
      });
      doc.fontSizePx = doc.displayPrefs.cabinFontSizePx;
      doc.ledTheme = doc.displayPrefs.ledColorPreset === 'light_ink' ? 'light' : 'dark';
    }
    if (Array.isArray(p.customDisplayPresets)) {
      doc.customDisplayPresets = sanitizeCustomDisplayPresets(p.customDisplayPresets);
    }
    if (typeof p.saveHistoryLocally === 'boolean') doc.saveHistoryLocally = p.saveHistoryLocally;

    if (p.providerUpdates) {
      for (const [id, upd] of Object.entries(p.providerUpdates) as [
        AIProviderId,
        { apiKey?: string | null; model?: string; baseUrl?: string } | undefined,
      ][]) {
        if (!upd || !doc.providers[id]) continue;
        if ('apiKey' in upd) {
          if (user.role !== 'admin') {
            throw new Error('403: Chỉ Quản trị viên mới được phép thay đổi API Quản trị mặc định.');
          }
          if (upd.apiKey === null) {
            const kept = readJson<StoredLocalApiKey[]>('api_keys', []).filter(
              (k) => !(k.scope === 'admin' && k.provider === id)
            );
            writeJson('api_keys', kept);
          } else if (typeof upd.apiKey === 'string' && upd.apiKey.trim()) {
            await this.addApiKey(token, {
              scope: 'admin',
              provider: id,
              apiKey: upd.apiKey.trim(),
              model: upd.model || doc.providers[id].model,
              baseUrl: upd.baseUrl || doc.providers[id].baseUrl,
            });
          }
        }
        if (typeof upd.baseUrl === 'string' && user.role === 'admin') {
          doc.providers[id].baseUrl = upd.baseUrl.trim();
        }
        const hasCustomBase = Boolean(doc.providers[id].baseUrl?.trim());
        if (upd.model?.trim()) {
          doc.providers[id].model =
            !hasCustomBase && id === 'gemini'
              ? normalizeGeminiModel(upd.model)
              : !hasCustomBase && id === 'claude'
                ? normalizeClaudeModel(upd.model)
                : upd.model.trim();
        }
      }
    }
    writeJson('settings', doc);
    return this.getSettings(token);
  },

  async listApiKeys(token: string): Promise<ApiKeyPoolOverview> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    const allKeys = readLocalApiKeysWithCooldownReset();
    const sortByPriority = (a: StoredLocalApiKey, b: StoredLocalApiKey) =>
      a.provider.localeCompare(b.provider) ||
      a.priority - b.priority ||
      a.createdAt.localeCompare(b.createdAt);

    const adminRaw = allKeys.filter((k) => k.scope === 'admin').sort(sortByPriority);
    const userRaw = allKeys
      .filter((k) => k.scope === 'user' && k.ownerUserId === user.id)
      .sort(sortByPriority);

    const adminProviderCounts = {} as Record<AIProviderId, ProviderPoolCount>;
    const effectiveSourceByProvider = {} as Record<AIProviderId, 'user' | 'admin' | 'none'>;

    for (const pid of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
      const pAdmin = adminRaw.filter((k) => k.provider === pid && k.enabled);
      const pUser = userRaw.filter((k) => k.provider === pid && k.enabled);
      adminProviderCounts[pid] = {
        total: pAdmin.length,
        active: pAdmin.filter((k) => k.status === 'active').length,
        cooldown: pAdmin.filter((k) => k.status === 'cooldown').length,
      };
      effectiveSourceByProvider[pid] =
        pUser.length > 0 ? 'user' : pAdmin.length > 0 ? 'admin' : 'none';
    }

    return {
      // Strictly hide admin key records from non-admin users!
      adminKeys: user.role === 'admin' ? adminRaw.map((k) => toManagedApiKey(k, true)) : [],
      adminProviderCounts,
      userKeys: userRaw.map((k) => toManagedApiKey(k, true)),
      effectiveSourceByProvider,
    };
  },

  async addApiKey(
    token: string,
    payload: {
      scope: ApiKeyScope;
      provider: AIProviderId;
      label?: string;
      apiKey: string;
      model?: string;
      baseUrl?: string;
      apiFormat?: ApiFormat;
    }
  ): Promise<ManagedApiKey> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    const scope: ApiKeyScope = payload.scope === 'admin' ? 'admin' : 'user';
    if (scope === 'admin' && user.role !== 'admin') {
      throw new Error('403: Chỉ Quản trị viên mới có quyền thêm API Quản trị mặc định.');
    }
    if (
      user.role !== 'admin' &&
      hasThirdPartyGatewayConfig({
        provider: payload.provider,
        baseUrl: payload.baseUrl,
        apiFormat: payload.apiFormat,
      })
    ) {
      throw new Error(
        '403: Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình cổng API bên thứ 3 (nhà cung cấp custom, Base URL hoặc định dạng giao thức apiFormat).'
      );
    }
    const cleanKey = (payload.apiKey ?? '').trim();
    if (!cleanKey && payload.provider !== 'custom') {
      throw new Error('Vui lòng dán API Key hợp lệ.');
    }

    const keys = readJson<StoredLocalApiKey[]>('api_keys', []);
    const sameBucket = keys.filter(
      (k) =>
        k.scope === scope &&
        k.provider === payload.provider &&
        (scope === 'admin' || k.ownerUserId === user.id)
    );
    const nextPriority = sameBucket.reduce((m, k) => Math.max(m, k.priority), -1) + 1;
    const nextNum = sameBucket.length + 1;
    const defaultLabel =
      scope === 'admin'
        ? `${AI_PROVIDER_CATALOG[payload.provider].name} Quản trị #${nextNum}`
        : `${AI_PROVIDER_CATALOG[payload.provider].name} Cá nhân #${nextNum}`;
    const cleanBaseUrl = user.role === 'admin' ? payload.baseUrl?.trim() || undefined : undefined;
    const apiFormat: ApiFormat = user.role === 'admin' ? payload.apiFormat || 'auto' : 'auto';

    const created: StoredLocalApiKey = {
      id: uid(),
      scope,
      ownerUserId: scope === 'user' ? user.id : undefined,
      provider: payload.provider,
      label: payload.label?.trim() || defaultLabel,
      secret: cleanKey ? obfuscateLocalSecret(cleanKey) : '',
      model: payload.model?.trim()
        ? !cleanBaseUrl && payload.provider === 'gemini'
          ? normalizeGeminiModel(payload.model)
          : !cleanBaseUrl && payload.provider === 'claude'
            ? normalizeClaudeModel(payload.model)
            : payload.model.trim()
        : undefined,
      baseUrl: cleanBaseUrl,
      apiFormat,
      enabled: true,
      priority: nextPriority,
      status: 'active',
      usageCount: 0,
      createdAt: new Date().toISOString(),
    };
    keys.push(created);
    writeJson('api_keys', keys);
    return toManagedApiKey(created, true);
  },

  async discoverModels(
    token: string,
    payload: {
      baseUrl?: string;
      apiKey?: string;
      apiFormat?: ApiFormat;
      keyId?: string;
      provider?: AIProviderId;
    }
  ): Promise<{ ok: boolean; models: string[]; endpoint: string; error?: string }> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    if (user.role !== 'admin') {
      throw new Error(
        '403: Chỉ Quản trị viên cao nhất (admin) mới được phép quét danh sách Model từ cổng API bên ngoài.'
      );
    }
    let baseUrl = payload.baseUrl?.trim() || '';
    let apiKey = payload.apiKey?.trim() || '';
    let apiFormat: ApiFormat | undefined = payload.apiFormat;

    if (payload.keyId) {
      const keys = readLocalApiKeysWithCooldownReset();
      const found = keys.find((k) => k.id === payload.keyId);
      if (found) {
        if (found.scope === 'admin' && user.role !== 'admin') {
          throw new Error('403: Chỉ Quản trị viên mới có quyền thao tác trên API Quản trị mặc định.');
        }
        if (found.scope === 'user' && found.ownerUserId !== user.id) {
          throw new Error('403: Bạn không có quyền thao tác trên API Key của người dùng khác.');
        }
        baseUrl = baseUrl || found.baseUrl || '';
        apiKey = apiKey || deobfuscateLocalSecret(found.secret);
        apiFormat = apiFormat || found.apiFormat;
      }
    }

    if (!baseUrl) {
      const defaults: Record<AIProviderId, string> = {
        gemini: 'https://generativelanguage.googleapis.com/v1beta',
        claude: 'https://api.anthropic.com/v1',
        openai: 'https://api.openai.com/v1',
        grok: 'https://api.x.ai/v1',
        groq: 'https://api.groq.com/openai/v1',
        custom: '',
      };
      baseUrl = payload.provider ? defaults[payload.provider] : '';
    }

    return discoverStandaloneGatewayModels({ baseUrl, apiKey, apiFormat });
  },

  async updateApiKey(
    token: string,
    id: string,
    patch: {
      label?: string;
      enabled?: boolean;
      model?: string | null;
      baseUrl?: string | null;
      apiFormat?: ApiFormat;
      priority?: number;
      resetStatus?: boolean;
    }
  ): Promise<ManagedApiKey> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    const keys = readJson<StoredLocalApiKey[]>('api_keys', []);
    const idx = keys.findIndex((k) => k.id === id);
    if (idx < 0) throw new Error('Không tìm thấy API Key.');
    const cur = keys[idx];
    if (cur.scope === 'admin' && user.role !== 'admin') {
      throw new Error('403: Chỉ Quản trị viên mới có quyền chỉnh sửa API Quản trị mặc định.');
    }
    if (cur.scope === 'user' && cur.ownerUserId !== user.id) {
      throw new Error('403: Bạn không có quyền chỉnh sửa API Key của người dùng khác.');
    }
    if (
      user.role !== 'admin' &&
      hasThirdPartyGatewayConfig({
        provider: cur.provider,
        baseUrl: patch.baseUrl,
        apiFormat: patch.apiFormat,
      })
    ) {
      throw new Error(
        '403: Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình cổng API bên thứ 3 (Base URL hoặc apiFormat).'
      );
    }
    if (patch.label?.trim()) cur.label = patch.label.trim();
    if (typeof patch.enabled === 'boolean') cur.enabled = patch.enabled;
    if (typeof patch.priority === 'number') cur.priority = patch.priority;
    if (patch.baseUrl !== undefined && user.role === 'admin') {
      cur.baseUrl = patch.baseUrl?.trim() || undefined;
    }
    if (patch.apiFormat !== undefined && user.role === 'admin') {
      cur.apiFormat = patch.apiFormat;
    }
    if (patch.model !== undefined) {
      const clean = (patch.model ?? '').trim();
      cur.model = clean
        ? !cur.baseUrl && cur.provider === 'gemini'
          ? normalizeGeminiModel(clean)
          : !cur.baseUrl && cur.provider === 'claude'
            ? normalizeClaudeModel(clean)
            : clean
        : undefined;
    }
    if (patch.resetStatus) {
      cur.status = 'active';
      delete cur.cooldownUntil;
      delete cur.lastError;
    }
    keys[idx] = cur;
    writeJson('api_keys', keys);
    return toManagedApiKey(cur, true);
  },

  async deleteApiKey(token: string, id: string): Promise<{ ok: boolean }> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    const keys = readJson<StoredLocalApiKey[]>('api_keys', []);
    const found = keys.find((k) => k.id === id);
    if (!found) throw new Error('Không tìm thấy API Key.');
    if (found.scope === 'admin' && user.role !== 'admin') {
      throw new Error('403: Chỉ Quản trị viên mới có quyền xóa API Quản trị mặc định.');
    }
    if (found.scope === 'user' && found.ownerUserId !== user.id) {
      throw new Error('403: Bạn không có quyền xóa API Key của người dùng khác.');
    }
    writeJson(
      'api_keys',
      keys.filter((k) => k.id !== id)
    );
    return { ok: true };
  },

  async testApiKeyById(
    token: string,
    id: string
  ): Promise<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    const keys = readLocalApiKeysWithCooldownReset();
    const found = keys.find((k) => k.id === id);
    if (!found) throw new Error('Không tìm thấy API Key.');
    if (found.scope === 'admin' && user.role !== 'admin') {
      throw new Error('403: Chỉ Quản trị viên mới có quyền kiểm tra từng API Quản trị mặc định.');
    }
    if (found.scope === 'user' && found.ownerUserId !== user.id) {
      throw new Error('403: Bạn không có quyền kiểm tra API Key của người dùng khác.');
    }

    const doc = getSettingsDoc();
    const pDoc = doc.providers[found.provider];
    const effectiveBaseUrl =
      found.scope === 'admin' || user.role === 'admin' ? found.baseUrl || pDoc.baseUrl : undefined;
    const rawModel = found.model || pDoc.model;
    const model =
      !effectiveBaseUrl && found.provider === 'gemini'
        ? normalizeGeminiModel(rawModel)
        : !effectiveBaseUrl && found.provider === 'claude'
          ? normalizeClaudeModel(rawModel)
          : rawModel;
    const started = Date.now();
    try {
      const reply = await callDirectBrowserAI(
        {
          provider: found.provider,
          apiKey: deobfuscateLocalSecret(found.secret),
          model,
          baseUrl: effectiveBaseUrl,
          apiFormat: found.scope === 'admin' || user.role === 'admin' ? found.apiFormat || 'auto' : 'auto',
        },
        'You are a concise medical translator. Reply in Vietnamese only.',
        'Translate strictly to Vietnamese: Tetralogy of Fallot'
      );
      markStandaloneKeySuccess(found.id);
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `Kết nối "${found.label}" (${model}) thành công!`,
        sampleReply: reply,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi kết nối AI';
      const kind = classifyFailoverError(msg);
      if (kind) markStandaloneKeyFailure(found.id, msg, kind);
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: msg,
      };
    }
  },

  async testProvider(
    token: string,
    payload: {
      provider: AIProviderId;
      apiKey?: string;
      model?: string;
      baseUrl?: string;
      apiFormat?: ApiFormat;
    }
  ): Promise<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }> {
    await ensureSeeded();
    const user = await this.requireAuth(token);
    if (
      user.role !== 'admin' &&
      hasThirdPartyGatewayConfig({
        provider: payload.provider,
        baseUrl: payload.baseUrl,
        apiFormat: payload.apiFormat,
      })
    ) {
      throw new Error(
        '403: Chỉ Quản trị viên cao nhất (admin) mới được phép kiểm tra hoặc cấu hình cổng API bên thứ 3.'
      );
    }
    const started = Date.now();
    try {
      const doc = getSettingsDoc();
      const pDoc = doc.providers[payload.provider];

      if (payload.apiKey?.trim()) {
        const effectiveBaseUrl =
          user.role === 'admin' ? payload.baseUrl?.trim() || pDoc.baseUrl : undefined;
        const rawModel = payload.model?.trim() || pDoc.model;
        const model =
          !effectiveBaseUrl && payload.provider === 'gemini'
            ? normalizeGeminiModel(rawModel)
            : !effectiveBaseUrl && payload.provider === 'claude'
              ? normalizeClaudeModel(rawModel)
              : rawModel;
        const reply = await callDirectBrowserAI(
          {
            provider: payload.provider,
            apiKey: payload.apiKey.trim(),
            model,
            baseUrl: effectiveBaseUrl,
            apiFormat: user.role === 'admin' ? payload.apiFormat || 'auto' : 'auto',
          },
          'You are a concise medical translator. Reply in Vietnamese only.',
          'Translate strictly to Vietnamese: Tetralogy of Fallot'
        );
        return {
          ok: true,
          latencyMs: Date.now() - started,
          message: `Kết nối trực tiếp ${AI_PROVIDER_CATALOG[payload.provider].name} (${model}) thành công!`,
          sampleReply: reply,
        };
      }

      const candidates = await resolveStandaloneKeyCandidates(token, payload.provider, {
        model: payload.model,
        baseUrl: user.role === 'admin' ? payload.baseUrl : undefined,
        apiFormat: user.role === 'admin' ? payload.apiFormat : undefined,
      });
      if (candidates.length === 0) {
        return {
          ok: false,
          latencyMs: 0,
          message: `Chưa có API Key khả dụng cho ${AI_PROVIDER_CATALOG[payload.provider].name}.`,
        };
      }

      const execRes = await executeStandaloneWithFailover({
        candidates,
        run: (creds) =>
          callDirectBrowserAI(
            creds,
            'You are a concise medical translator. Reply in Vietnamese only.',
            'Translate strictly to Vietnamese: Tetralogy of Fallot'
          ),
      });
      const sourceText =
        execRes.usedScope === 'user' ? 'API User bổ sung' : 'API Quản trị mặc định';
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `Kết nối ${AI_PROVIDER_CATALOG[payload.provider].name} thành công! (Nguồn: ${sourceText}${
          execRes.failoverCount > 0 ? `, tự chuyển ${execRes.failoverCount} lần` : ''
        })`,
        sampleReply: execRes.result,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : 'Lỗi kết nối AI',
      };
    }
  },

  async listCategories(): Promise<GlossaryCategory[]> {
    await ensureSeeded();
    const cats = readJson<GlossaryCategory[]>('categories', []);
    const terms = readJson<GlossaryTerm[]>('terms', []);
    return cats.map((c) => ({
      ...c,
      termCount: terms.filter((t) => t.categoryId === c.id).length,
    }));
  },

  async createCategory(
    token: string,
    payload: { name: string; description?: string; specialty?: string; enabled?: boolean }
  ): Promise<GlossaryCategory> {
    await this.requireRole(token, ['admin', 'editor']);
    const cats = readJson<GlossaryCategory[]>('categories', []);
    const created: GlossaryCategory = {
      id: `cat-${uid().slice(0, 8)}`,
      name: payload.name.trim(),
      description: (payload.description ?? '').trim(),
      specialty: (payload.specialty ?? 'Y khoa').trim(),
      enabled: payload.enabled !== false,
      termCount: 0,
      createdAt: new Date().toISOString(),
    };
    cats.push(created);
    writeJson('categories', cats);
    return created;
  },

  async updateCategory(
    token: string,
    id: string,
    patch: { name?: string; description?: string; specialty?: string; enabled?: boolean }
  ): Promise<GlossaryCategory> {
    await this.requireRole(token, ['admin', 'editor']);
    const cats = readJson<GlossaryCategory[]>('categories', []);
    const idx = cats.findIndex((c) => c.id === id);
    if (idx < 0) throw new Error('Không tìm thấy bộ từ điển.');
    cats[idx] = { ...cats[idx], ...patch };
    writeJson('categories', cats);
    return cats[idx];
  },

  async deleteCategory(token: string, id: string): Promise<{ ok: boolean }> {
    await this.requireRole(token, ['admin', 'editor']);
    writeJson('categories', readJson<GlossaryCategory[]>('categories', []).filter((c) => c.id !== id));
    writeJson('terms', readJson<GlossaryTerm[]>('terms', []).filter((t) => t.categoryId !== id));
    return { ok: true };
  },

  async listTerms(params?: {
    categoryId?: string;
    language?: ForeignLanguageCode;
    search?: string;
    enabledOnly?: boolean;
  }): Promise<GlossaryTerm[]> {
    await ensureSeeded();
    const cats = readJson<GlossaryCategory[]>('categories', []);
    const enabledCatIds = new Set(cats.filter((c) => c.enabled).map((c) => c.id));
    let terms = readJson<GlossaryTerm[]>('terms', []);

    if (params?.enabledOnly) terms = terms.filter((t) => enabledCatIds.has(t.categoryId));
    if (params?.categoryId) terms = terms.filter((t) => t.categoryId === params.categoryId);
    if (params?.language) terms = terms.filter((t) => t.language === params.language);
    if (params?.search?.trim()) {
      const q = params.search.trim().toLowerCase();
      terms = terms.filter(
        (t) =>
          t.sourceTerm.toLowerCase().includes(q) ||
          t.vietnameseTerm.toLowerCase().includes(q) ||
          (t.abbreviation ?? '').toLowerCase().includes(q) ||
          (t.notes ?? '').toLowerCase().includes(q) ||
          (t.contributedByName ?? '').toLowerCase().includes(q)
      );
    }
    return terms.sort((a, b) => a.sourceTerm.localeCompare(b.sourceTerm));
  },

  async createTerm(
    token: string,
    payload: {
      categoryId: string;
      language: ForeignLanguageCode;
      sourceTerm: string;
      vietnameseTerm: string;
      abbreviation?: string;
      notes?: string;
    }
  ): Promise<GlossaryTerm> {
    const actor = await this.requireRole(token, ['admin', 'editor']);
    const terms = readJson<GlossaryTerm[]>('terms', []);
    const now = new Date().toISOString();
    const created: GlossaryTerm = {
      id: uid(),
      categoryId: payload.categoryId,
      language: payload.language,
      sourceTerm: payload.sourceTerm.trim(),
      vietnameseTerm: payload.vietnameseTerm.trim(),
      abbreviation: payload.abbreviation?.trim() || undefined,
      notes: payload.notes?.trim() || undefined,
      contributedById: actor.id,
      contributedByName: actor.displayName,
      createdAt: now,
      updatedAt: now,
    };
    terms.push(created);
    writeJson('terms', terms);
    return created;
  },

  async updateTerm(
    token: string,
    id: string,
    patch: Partial<GlossaryTerm>
  ): Promise<GlossaryTerm> {
    await this.requireRole(token, ['admin', 'editor']);
    const terms = readJson<GlossaryTerm[]>('terms', []);
    const idx = terms.findIndex((t) => t.id === id);
    if (idx < 0) throw new Error('Không tìm thấy thuật ngữ.');
    terms[idx] = { ...terms[idx], ...patch, updatedAt: new Date().toISOString() };
    writeJson('terms', terms);
    return terms[idx];
  },

  async deleteTerm(token: string, id: string): Promise<{ ok: boolean }> {
    await this.requireRole(token, ['admin', 'editor']);
    writeJson('terms', readJson<GlossaryTerm[]>('terms', []).filter((t) => t.id !== id));
    return { ok: true };
  },

  async importGlossarySpreadsheet(
    token: string,
    file: File,
    categoryId: string,
    defaultLang: ForeignLanguageCode
  ): Promise<{ ok: boolean; totalParsed: number; inserted: number; updated: number; skipped: number }> {
    const actor = await this.requireRole(token, ['admin', 'editor']);
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    const kind = validateGlossaryFileEnvelope(bytes, file.name);

    let matrix: string[][];
    if (kind === 'xlsx') {
      const { readSheet } = await import('read-excel-file/browser');
      const rawRows = await readSheet(bytes, 1, { worker: false });
      if (rawRows.length > MAX_GLOSSARY_ROWS + 1) {
        throw new Error(
          `File vượt quá giới hạn tối đa ${MAX_GLOSSARY_ROWS} dòng thuật ngữ mỗi lần nhập. Vui lòng chia nhỏ file.`
        );
      }
      matrix = rawRows.map((r) => r.slice(0, MAX_GLOSSARY_COLS).map(cellValueToString));
    } else {
      const text = new TextDecoder('utf-8').decode(bytes);
      matrix = parseCsvMatrix(text);
    }

    const parsed = parseGlossaryMatrix(matrix, defaultLang);
    if (parsed.length === 0) {
      throw new Error(
        'Không đọc được dòng thuật ngữ hợp lệ trong file Excel (.xlsx) / CSV. Hãy kiểm tra đúng tên cột theo file mẫu.'
      );
    }
    const terms = readJson<GlossaryTerm[]>('terms', []);
    const now = new Date().toISOString();
    let inserted = 0;
    let updated = 0;

    for (const row of parsed) {
      const existing = terms.find(
        (t) =>
          t.categoryId === categoryId &&
          t.language === row.language &&
          t.sourceTerm.toLowerCase() === row.sourceTerm.toLowerCase()
      );
      if (existing) {
        existing.vietnameseTerm = row.vietnameseTerm;
        existing.abbreviation = row.abbreviation;
        existing.notes = row.notes;
        existing.updatedAt = now;
        updated++;
      } else {
        terms.push({
          id: uid(),
          categoryId,
          language: row.language,
          sourceTerm: row.sourceTerm,
          vietnameseTerm: row.vietnameseTerm,
          abbreviation: row.abbreviation,
          notes: row.notes,
          contributedById: actor.id,
          contributedByName: actor.displayName,
          createdAt: now,
          updatedAt: now,
        });
        inserted++;
      }
    }
    writeJson('terms', terms);
    return { ok: true, totalParsed: parsed.length, inserted, updated, skipped: 0 };
  },

  async downloadGlossaryTemplateExcel(): Promise<void> {
    const blob = await buildBrowserGlossaryWorkbookBlob('Mau_TuDien_YKhoa', GLOSSARY_TEMPLATE_ROWS);
    triggerDownload('NCH-Mau-TuDien-YKhoa.xlsx', blob, XLSX_MIME);
  },

  async downloadGlossaryExportExcel(
    categoryId?: string,
    language?: ForeignLanguageCode
  ): Promise<void> {
    const terms = await this.listTerms({ categoryId, language });
    const blob = await buildBrowserGlossaryWorkbookBlob(
      'TuDienYKhoa',
      terms.map((t) => ({
        language: t.language,
        sourceTerm: t.sourceTerm,
        vietnameseTerm: t.vietnameseTerm,
        abbreviation: t.abbreviation ?? '',
        notes: t.notes ?? '',
      }))
    );
    triggerDownload('NCH-TuDien-YKhoa.xlsx', blob, XLSX_MIME);
  },

  async downloadGlossaryExportCsv(categoryId?: string, language?: ForeignLanguageCode): Promise<void> {
    const terms = await this.listTerms({ categoryId, language });
    const header = 'Ngôn ngữ (en/fr/zh/ja),Thuật ngữ gốc,Bản dịch Tiếng Việt,Viết tắt,Ghi chú lâm sàng,Người đóng góp';
    const body = terms.map((t) =>
      [
        t.language,
        t.sourceTerm,
        t.vietnameseTerm,
        t.abbreviation ?? '',
        t.notes ?? '',
        t.contributedByName ?? '',
      ]
        .map(escapeCsv)
        .join(',')
    );
    triggerDownload(
      'NCH-TuDien-YKhoa.csv',
      `\uFEFF${[header, ...body].join('\n')}`,
      'text/csv;charset=utf-8'
    );
  },

  async submitContribution(
    token: string,
    payload: {
      categoryId: string;
      language: ForeignLanguageCode;
      sourceTerm: string;
      vietnameseTerm: string;
      abbreviation?: string;
      notes?: string;
      submittedByName?: string;
    }
  ): Promise<GlossaryContribution> {
    await ensureSeeded();
    const user = await this.getUserByToken(token);
    const cats = readJson<GlossaryCategory[]>('categories', []);
    const cat = cats.find((c) => c.id === payload.categoryId);
    const contribs = readJson<GlossaryContribution[]>('contributions', []);
    const created: GlossaryContribution = {
      id: uid(),
      categoryId: payload.categoryId,
      categoryName: cat?.name,
      language: payload.language,
      sourceTerm: payload.sourceTerm.trim(),
      vietnameseTerm: payload.vietnameseTerm.trim(),
      abbreviation: payload.abbreviation?.trim() || undefined,
      notes: payload.notes?.trim() || undefined,
      submittedByUserId: user?.id,
      submittedByName: user?.displayName || payload.submittedByName?.trim() || 'Thành viên đề xuất',
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    contribs.unshift(created);
    writeJson('contributions', contribs);
    return created;
  },

  async listContributions(token: string, status?: ContributionStatus): Promise<GlossaryContribution[]> {
    await this.requireRole(token, ['admin', 'editor']);
    const list = readJson<GlossaryContribution[]>('contributions', []);
    return status ? list.filter((c) => c.status === status) : list;
  },

  async approveContribution(
    token: string,
    id: string,
    reviewNote?: string
  ): Promise<{ contribution: GlossaryContribution; term: GlossaryTerm }> {
    const reviewer = await this.requireRole(token, ['admin', 'editor']);
    const list = readJson<GlossaryContribution[]>('contributions', []);
    const idx = list.findIndex((c) => c.id === id);
    if (idx < 0) throw new Error('Không tìm thấy đề xuất.');
    const item = list[idx];
    const terms = readJson<GlossaryTerm[]>('terms', []);
    const now = new Date().toISOString();
    const term: GlossaryTerm = {
      id: uid(),
      categoryId: item.categoryId,
      language: item.language,
      sourceTerm: item.sourceTerm,
      vietnameseTerm: item.vietnameseTerm,
      abbreviation: item.abbreviation,
      notes: item.notes,
      contributedById: item.submittedByUserId ?? reviewer.id,
      contributedByName: item.submittedByName,
      createdAt: now,
      updatedAt: now,
    };
    terms.push(term);
    writeJson('terms', terms);

    item.status = 'approved';
    item.reviewedByName = reviewer.displayName;
    item.reviewNote = reviewNote?.trim() || undefined;
    item.reviewedAt = now;
    list[idx] = item;
    writeJson('contributions', list);
    return { contribution: item, term };
  },

  async rejectContribution(
    token: string,
    id: string,
    reviewNote?: string
  ): Promise<GlossaryContribution> {
    const reviewer = await this.requireRole(token, ['admin', 'editor']);
    const list = readJson<GlossaryContribution[]>('contributions', []);
    const idx = list.findIndex((c) => c.id === id);
    if (idx < 0) throw new Error('Không tìm thấy đề xuất.');
    list[idx].status = 'rejected';
    list[idx].reviewedByName = reviewer.displayName;
    list[idx].reviewNote = reviewNote?.trim() || undefined;
    list[idx].reviewedAt = new Date().toISOString();
    writeJson('contributions', list);
    return list[idx];
  },

  // ===================== LOCAL SESSIONS & EXPORTS =====================

  createLocalSession(input: {
    title: string;
    mode: SessionMode;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
    provider: AIProviderId;
    engineMode: AppSettings['engineMode'];
    activeCategoryIds: string[];
  }): ConferenceSession {
    const sessions = readJson<ConferenceSession[]>('sessions', []);
    const created: ConferenceSession = {
      id: uid(),
      ...input,
      createdAt: new Date().toISOString(),
      segmentCount: 0,
    };
    sessions.unshift(created);
    writeJson('sessions', sessions.slice(0, 40));
    return created;
  },

  addLocalSegment(segment: TranscriptSegment): void {
    const all = readJson<Record<string, TranscriptSegment[]>>('segments', {});
    const list = all[segment.sessionId] ?? [];
    list.push(segment);
    all[segment.sessionId] = list;
    writeJson('segments', all);

    const sessions = readJson<ConferenceSession[]>('sessions', []);
    const idx = sessions.findIndex((s) => s.id === segment.sessionId);
    if (idx >= 0) {
      sessions[idx].segmentCount = list.length;
      writeJson('sessions', sessions);
    }
  },

  listSessions(): ConferenceSession[] {
    return readJson<ConferenceSession[]>('sessions', []);
  },

  getSession(id: string): { session: ConferenceSession; segments: TranscriptSegment[] } {
    const sessions = readJson<ConferenceSession[]>('sessions', []);
    const session = sessions.find((s) => s.id === id);
    if (!session) throw new Error('Không tìm thấy phiên hội thảo.');
    const all = readJson<Record<string, TranscriptSegment[]>>('segments', {});
    return { session, segments: all[id] ?? [] };
  },

  renameSession(id: string, title: string): ConferenceSession {
    const sessions = readJson<ConferenceSession[]>('sessions', []);
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx < 0) throw new Error('Không tìm thấy phiên hội thảo.');
    sessions[idx].title = title.trim();
    writeJson('sessions', sessions);
    return sessions[idx];
  },

  deleteSession(id: string): { ok: boolean } {
    writeJson('sessions', readJson<ConferenceSession[]>('sessions', []).filter((s) => s.id !== id));
    const all = readJson<Record<string, TranscriptSegment[]>>('segments', {});
    delete all[id];
    writeJson('segments', all);
    return { ok: true };
  },

  async summarizeSession(
    token: string,
    id: string,
    provider?: AIProviderId
  ): Promise<{ summaryMarkdown: string; provider: AIProviderId }> {
    await this.requireAuth(token);
    const { session, segments } = this.getSession(id);
    const settings = await this.getSettings(token);
    const preferred = provider || settings.summaryProvider || 'gemini';
    const resolved = await resolveStandaloneEffectiveProvider(token, preferred);
    const chosen = resolved.provider;
    const candidates = await resolveStandaloneKeyCandidates(token, chosen);
    if (candidates.length === 0) {
      throw new Error(
        `Chưa có API Key khả dụng cho ${AI_PROVIDER_CATALOG[chosen].name} (cả API User bổ sung lẫn API Quản trị mặc định).`
      );
    }
    const transcriptText = segments
      .map((s) => `[${new Date(s.timestampMs).toTimeString().slice(0, 8)}] ${s.translatedText}`)
      .join('\n')
      .slice(0, 20000);
    const execRes = await executeStandaloneWithFailover({
      candidates,
      run: (creds) =>
        callDirectBrowserAI(
          creds,
          'Bạn là thư ký khoa học Y khoa Nhi khoa. Hãy tóm tắt ngắn gọn biên bản hội thảo bằng tiếng Việt theo 4 mục: 1. Chủ đề chính, 2. Điểm lâm sàng nổi bật, 3. Thuật ngữ/Phác đồ, 4. Kết luận.',
          `Hội thảo: ${session.title}\n\n${transcriptText}`
        ),
    });
    const summary = execRes.result;
    const sessions = readJson<ConferenceSession[]>('sessions', []);
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx >= 0) {
      sessions[idx].summaryMarkdown = summary;
      writeJson('sessions', sessions);
    }
    return { summaryMarkdown: summary, provider: chosen };
  },

  downloadLocalSession(id: string, format: 'docx' | 'srt' | 'txt'): void {
    const { session, segments } = this.getSession(id);
    const safeTitle = session.title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'BienBan';

    if (format === 'srt') {
      const base = segments[0]?.timestampMs ?? Date.now();
      const fmt = (ms: number) => {
        const c = Math.max(0, ms);
        const h = Math.floor(c / 3600000);
        const m = Math.floor((c % 3600000) / 60000);
        const s = Math.floor((c % 60000) / 1000);
        const ml = c % 1000;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ml).padStart(3, '0')}`;
      };
      const srt = segments
        .map((seg, i) => {
          const st = seg.timestampMs - base;
          const en = i + 1 < segments.length ? Math.min(segments[i + 1].timestampMs - base, st + 6000) : st + 4000;
          return `${i + 1}\n${fmt(st)} --> ${fmt(Math.max(st + 1200, en))}\n${seg.translatedText}\n(${seg.sourceText})`;
        })
        .join('\n\n');
      triggerDownload(`${safeTitle}.srt`, srt, 'application/x-subrip;charset=utf-8');
      return;
    }

    if (format === 'docx') {
      // Word-compatible rich HTML document (.doc) opens natively in Microsoft Word & LibreOffice
      const rows = segments
        .map(
          (s) =>
            `<tr><td>${new Date(s.timestampMs).toTimeString().slice(0, 8)}</td><td>${s.sourceText}</td><td><b>${s.translatedText}</b></td></tr>`
        )
        .join('');
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif}table{width:100%;border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:8px;vertical-align:top}th{background:#0f766e;color:#fff}</style></head><body><h1 style="color:#0f766e">BIÊN BẢN PHIÊN DỊCH HỘI THẢO Y KHOA</h1><p><b>Hội thảo:</b> ${session.title}<br/><b>Thời gian:</b> ${new Date(session.createdAt).toLocaleString('vi-VN')}</p>${session.summaryMarkdown ? `<h2>Tóm tắt AI</h2><pre style="white-space:pre-wrap;font-family:inherit">${session.summaryMarkdown}</pre>` : ''}<h2>Nội dung Song ngữ</h2><table><thead><tr><th>Thời gian</th><th>Ngôn ngữ gốc</th><th>Bản dịch</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
      triggerDownload(`${safeTitle}.doc`, `\uFEFF${html}`, 'application/msword;charset=utf-8');
      return;
    }

    const txt = [
      `BIÊN BẢN PHIÊN DỊCH — ${session.title}`,
      `Thời gian: ${new Date(session.createdAt).toLocaleString('vi-VN')}`,
      '',
      ...segments.map(
        (s) =>
          `[${new Date(s.timestampMs).toTimeString().slice(0, 8)}]\nGốc: ${s.sourceText}\nDịch: ${s.translatedText}\n`
      ),
    ].join('\n');
    triggerDownload(`${safeTitle}.txt`, txt, 'text/plain;charset=utf-8');
  },

  async translateLocalText(params: {
    token: string;
    text: string;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
    provider: AIProviderId;
    terms: GlossaryTerm[];
    hotwords?: string;
    recentContext?: RecentContextSegment[];
    qualityMode?: TranslationQualityMode;
    onPartial?: (partialText: string) => void;
  }): Promise<{
    translatedText: string;
    latencyMs: number;
    matchedTerms: MatchedGlossaryTerm[];
    failoverCount: number;
    usedScope?: ApiKeyScope;
  }> {
    await this.requireAuth(params.token);
    const startedAt = Date.now();
    const doc = getSettingsDoc();
    const candidates = await resolveStandaloneKeyCandidates(params.token, params.provider);

    if (candidates.length === 0) {
      throw new Error(
        `Chưa cấu hình API Key cho ${AI_PROVIDER_CATALOG[params.provider].name} (cả API User bổ sung lẫn API Quản trị mặc định). Hãy thêm API Key trong mục Cấu hình AI.`
      );
    }

    const effectiveHotwords = params.hotwords ?? doc.sessionHotwords;
    const effectiveQuality = params.qualityMode ?? doc.translationQualityMode;

    const sys = buildMedicalSystemInstruction({
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.terms,
      sourceText: params.text,
      hotwords: effectiveHotwords,
      recentContext: params.recentContext,
    });
    const prompt = `Dịch chính xác nguyên nghĩa câu sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch, tuyệt đối không thêm thông tin ngoài câu gốc):\n\n${params.text}`;
    const execRes = await executeStandaloneWithFailover({
      candidates,
      run: (creds) =>
        callDirectBrowserAI(creds, sys, prompt, {
          qualityMode: effectiveQuality,
          onPartial: params.onPartial,
        }),
    });
    const translatedText = execRes.result;
    const matchedTerms = matchGlossaryTerms({
      sourceText: params.text,
      translatedText,
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.terms,
    });
    return {
      translatedText,
      latencyMs: Date.now() - startedAt,
      matchedTerms,
      failoverCount: execRes.failoverCount,
      usedScope: execRes.usedScope,
    };
  },
};
