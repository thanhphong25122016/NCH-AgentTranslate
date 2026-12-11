import {
  AI_PROVIDER_CATALOG,
  buildMedicalSystemInstruction,
  LANGUAGES,
  matchGlossaryTerms,
  normalizeGeminiModel,
  SEED_GLOSSARY_CATEGORIES,
  SEED_GLOSSARY_TERMS,
  type AIProviderId,
  type AppSettings,
  type AuthSessionResponse,
  type AuthStatusResponse,
  type ConferenceSession,
  type ContributionStatus,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type GlossaryContribution,
  type GlossaryTerm,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type ProviderConfigStatus,
  type SessionMode,
  type TranscriptSegment,
  type UserAccount,
  type UserRole,
} from '@nch/shared';

const STORAGE_PREFIX = 'nch_standalone_v1_';
const DEFAULT_ADMIN_USER = 'admin';
const DEFAULT_ADMIN_PASS = 'Admin@NCH2026';

interface StoredLocalUser extends UserAccount {
  passwordHash: string;
}

interface StoredLocalSession {
  token: string;
  userId: string;
  expiresAt: string;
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
  translationProvider: AppSettings['translationProvider'];
  summaryProvider: AppSettings['summaryProvider'];
  enableTts: boolean;
  ttsVoice: string;
  ttsRate: number;
  fontSizePx: number;
  ledTheme: 'dark' | 'light';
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
      baseUrl: id === 'custom' ? 'http://localhost:11434/v1' : undefined,
    };
  }
  return {
    engineMode: 'live_direct',
    liveProvider: 'gemini',
    sttProvider: 'gemini',
    translationProvider: 'gemini',
    summaryProvider: 'gemini',
    enableTts: false,
    ttsVoice: 'default',
    ttsRate: 1.0,
    fontSizePx: 26,
    ledTheme: 'dark',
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

  const users = readJson<StoredLocalUser[]>('users', []);
  if (users.length === 0) {
    const adminPassHash = await hashLocalPassword(DEFAULT_ADMIN_PASS);
    writeJson<StoredLocalUser[]>('users', [
      {
        id: uid(),
        username: DEFAULT_ADMIN_USER,
        displayName: 'Quản trị viên Hệ thống',
        department: 'Ban Quản trị NCH',
        role: 'admin',
        isActive: true,
        mustChangePassword: true,
        createdAt: now,
        passwordHash: adminPassHash,
      },
    ]);
  }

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
  mergedProviders.gemini.model = normalizeGeminiModel(prevGeminiModel);
  mergedProviders.gemini.sttModel = normalizeGeminiModel(prevGeminiStt);
  const nextDoc: StandaloneSettingsDoc = { ...defaults, ...stored, providers: mergedProviders };
  if (
    mergedProviders.gemini.model !== prevGeminiModel ||
    mergedProviders.gemini.sttModel !== prevGeminiStt
  ) {
    writeJson('settings', nextDoc);
  }
  return nextDoc;
}

function encodePcm16Base64ToWavBase64(pcmBase64Chunks: string[], sampleRate = 16000): {
  wavBase64: string;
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
  return { wavBase64: btoa(binary), rms };
}

export interface DirectProviderCreds {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  liveModel?: string;
  baseUrl?: string;
}

export async function resolveStandaloneProviderCreds(
  provider: AIProviderId,
  clientKeys?: Partial<Record<AIProviderId, string>>
): Promise<DirectProviderCreds> {
  await ensureSeeded();
  const doc = getSettingsDoc();
  const p = doc.providers[provider];
  const key = (clientKeys?.[provider] || p.apiKey || '').trim();
  return {
    provider,
    apiKey: key,
    model: p.model,
    liveModel: p.liveModel,
    baseUrl: p.baseUrl,
  };
}

export async function callDirectBrowserAI(
  creds: DirectProviderCreds,
  systemInstruction: string,
  userPrompt: string
): Promise<string> {
  if (!creds.apiKey && creds.provider !== 'custom') {
    throw new Error(`Chưa nhập API Key cho ${AI_PROVIDER_CATALOG[creds.provider].name}.`);
  }

  if (creds.provider === 'gemini') {
    const model = normalizeGeminiModel(creds.model);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(creds.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0.15 },
      }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gemini API lỗi (${res.status}): ${txt.slice(0, 220)}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return (data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '').trim();
  }

  if (creds.provider === 'claude') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': creds.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: creds.model,
        max_tokens: 2048,
        temperature: 0.15,
        system: systemInstruction,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Claude API lỗi (${res.status}): ${txt.slice(0, 220)}`);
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

  // OpenAI / Grok / Custom OpenAI-compatible
  const baseUrl =
    creds.provider === 'openai'
      ? 'https://api.openai.com/v1'
      : creds.provider === 'grok'
        ? 'https://api.x.ai/v1'
        : (creds.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (creds.apiKey) headers.Authorization = `Bearer ${creds.apiKey}`;

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: creds.model,
      temperature: 0.15,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${creds.provider.toUpperCase()} API lỗi (${res.status}): ${txt.slice(0, 220)}`);
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return (data.choices?.[0]?.message?.content ?? '').trim();
}

export async function callDirectGeminiAudioTranslate(params: {
  apiKey: string;
  model: string;
  pcmBase64Chunks: string[];
  sampleRate: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  terms: GlossaryTerm[];
}): Promise<{ sourceText: string; translatedText: string; latencyMs: number }> {
  const startedAt = Date.now();
  const { wavBase64, rms } = encodePcm16Base64ToWavBase64(
    params.pcmBase64Chunks,
    params.sampleRate
  );
  if (rms < 0.008) {
    return { sourceText: '', translatedText: '', latencyMs: 0 };
  }

  const systemInstruction = buildMedicalSystemInstruction({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.terms,
  });

  const prompt = [
    `Nghe đoạn âm thanh y khoa (${LANGUAGES[params.sourceLang].nameVi}) và trả về JSON duy nhất với đúng 2 trường:`,
    `{"sourceText": "lời nói gốc bằng ${LANGUAGES[params.sourceLang].nameVi}", "translatedText": "bản dịch chuẩn Y khoa bằng ${LANGUAGES[params.targetLang].nameVi}"}`,
    'Nếu không có giọng nói rõ ràng, trả về {"sourceText": "", "translatedText": ""}.',
  ].join('\n');

  const model = normalizeGeminiModel(params.model);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gemini Audio lỗi (${res.status}): ${txt.slice(0, 220)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw = (data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '').trim();
  try {
    const parsed = JSON.parse(raw) as { sourceText?: string; translatedText?: string };
    return {
      sourceText: (parsed.sourceText ?? '').trim(),
      translatedText: (parsed.translatedText ?? '').trim(),
      latencyMs: Date.now() - startedAt,
    };
  } catch {
    return { sourceText: '', translatedText: raw, latencyMs: Date.now() - startedAt };
  }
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
  if (/[",\n]/.test(val)) return `"${val.replace(/"/g, '""')}"`;
  return val;
}

function parseCsvRows(text: string, defaultLang: ForeignLanguageCode): Array<{
  language: ForeignLanguageCode;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation?: string;
  notes?: string;
}> {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',' || ch === ';') {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = parseLine(lines[0]).map((h) => h.toLowerCase());
  const colIdx = (keys: string[]) =>
    headers.findIndex((h) => keys.some((k) => h === k || h.includes(k)));
  const iLang = colIdx(['ngôn ngữ', 'ngon ngu', 'lang', 'language']);
  const iSrc = colIdx(['thuật ngữ gốc', 'thuat ngu goc', 'source', 'term', 'từ gốc']);
  const iVi = colIdx(['tiếng việt', 'tieng viet', 'bản dịch', 'vietnamese', 'translation']);
  const iAbbr = colIdx(['viết tắt', 'viet tat', 'abbr']);
  const iNotes = colIdx(['ghi chú', 'ghi chu', 'note']);

  const normLang = (raw: string): ForeignLanguageCode => {
    const c = raw.toLowerCase();
    if (c.startsWith('fr') || c.includes('pháp')) return 'fr';
    if (c.startsWith('zh') || c.startsWith('cn') || c.includes('trung')) return 'zh';
    if (c.startsWith('ja') || c.startsWith('jp') || c.includes('nhật')) return 'ja';
    if (c.startsWith('en') || c.includes('anh')) return 'en';
    return defaultLang;
  };

  const rows: Array<{
    language: ForeignLanguageCode;
    sourceTerm: string;
    vietnameseTerm: string;
    abbreviation?: string;
    notes?: string;
  }> = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseLine(lines[i]);
    const src = (iSrc >= 0 ? cols[iSrc] : cols[1] ?? '').trim();
    const vi = (iVi >= 0 ? cols[iVi] : cols[2] ?? '').trim();
    if (!src || !vi) continue;
    rows.push({
      language: iLang >= 0 ? normLang(cols[iLang] ?? '') : defaultLang,
      sourceTerm: src,
      vietnameseTerm: vi,
      abbreviation: (iAbbr >= 0 ? cols[iAbbr] : cols[3] ?? '').trim() || undefined,
      notes: (iNotes >= 0 ? cols[iNotes] : cols[4] ?? '').trim() || undefined,
    });
  }
  return rows;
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
    const defaultAdmin = users.find((u) => u.username === DEFAULT_ADMIN_USER && u.isActive);
    return {
      authenticated: Boolean(user),
      user,
      defaultAdminActive: Boolean(defaultAdmin?.mustChangePassword),
    };
  },

  async login(username: string, password: string): Promise<AuthSessionResponse> {
    await ensureSeeded();
    const users = readJson<StoredLocalUser[]>('users', []);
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
    if (newPassword.trim().length < 6) throw new Error('Mật khẩu mới cần tối thiểu 6 ký tự.');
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
    if (payload.password.trim().length < 6) {
      throw new Error('Mật khẩu cần tối thiểu 6 ký tự.');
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
      if (patch.newPassword.trim().length < 6) throw new Error('Mật khẩu đặt lại cần tối thiểu 6 ký tự.');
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

  async getSettings(): Promise<AppSettings> {
    await ensureSeeded();
    const doc = getSettingsDoc();
    const providers = {} as Record<AIProviderId, ProviderConfigStatus>;
    for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
      const p = doc.providers[id];
      const hasKey = Boolean(p.apiKey?.trim());
      providers[id] = {
        provider: id,
        hasServerKey: hasKey,
        maskedKey: hasKey ? maskKey(p.apiKey!) : undefined,
        model: p.model,
        liveModel: p.liveModel,
        sttModel: p.sttModel,
        baseUrl: p.baseUrl,
      };
    }
    return {
      engineMode: doc.engineMode,
      liveProvider: doc.liveProvider,
      sttProvider: doc.sttProvider,
      translationProvider: doc.translationProvider,
      summaryProvider: doc.summaryProvider,
      enableTts: doc.enableTts,
      ttsVoice: doc.ttsVoice,
      ttsRate: doc.ttsRate,
      fontSizePx: doc.fontSizePx,
      ledTheme: doc.ledTheme,
      saveHistoryLocally: doc.saveHistoryLocally,
      allowClientKeyOverride: true,
      providers,
    };
  },

  async updateSettings(patch: Record<string, unknown>): Promise<AppSettings> {
    await ensureSeeded();
    const doc = getSettingsDoc();
    const p = patch as Partial<StandaloneSettingsDoc> & {
      providerUpdates?: Partial<
        Record<
          AIProviderId,
          { apiKey?: string | null; model?: string; liveModel?: string; sttModel?: string; baseUrl?: string }
        >
      >;
    };
    if (p.engineMode) doc.engineMode = p.engineMode;
    if (p.liveProvider) doc.liveProvider = p.liveProvider;
    if (p.sttProvider) doc.sttProvider = p.sttProvider;
    if (p.translationProvider) doc.translationProvider = p.translationProvider;
    if (p.summaryProvider) doc.summaryProvider = p.summaryProvider;
    if (typeof p.enableTts === 'boolean') doc.enableTts = p.enableTts;
    if (typeof p.fontSizePx === 'number') doc.fontSizePx = p.fontSizePx;
    if (p.ledTheme) doc.ledTheme = p.ledTheme;
    if (typeof p.saveHistoryLocally === 'boolean') doc.saveHistoryLocally = p.saveHistoryLocally;

    if (p.providerUpdates) {
      for (const [id, upd] of Object.entries(p.providerUpdates) as [
        AIProviderId,
        { apiKey?: string | null; model?: string; baseUrl?: string } | undefined,
      ][]) {
        if (!upd || !doc.providers[id]) continue;
        if (upd.apiKey === null) delete doc.providers[id].apiKey;
        else if (typeof upd.apiKey === 'string' && upd.apiKey.trim()) {
          doc.providers[id].apiKey = upd.apiKey.trim();
        }
        if (upd.model?.trim()) {
          doc.providers[id].model =
            id === 'gemini' ? normalizeGeminiModel(upd.model) : upd.model.trim();
        }
        if (typeof upd.baseUrl === 'string') doc.providers[id].baseUrl = upd.baseUrl.trim();
      }
    }
    writeJson('settings', doc);
    return this.getSettings();
  },

  async testProvider(payload: {
    provider: AIProviderId;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  }): Promise<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }> {
    const started = Date.now();
    try {
      const creds = await resolveStandaloneProviderCreds(
        payload.provider,
        payload.apiKey ? { [payload.provider]: payload.apiKey } : undefined
      );
      if (payload.model) {
        creds.model =
          payload.provider === 'gemini' ? normalizeGeminiModel(payload.model) : payload.model;
      }
      if (payload.baseUrl) creds.baseUrl = payload.baseUrl;
      const reply = await callDirectBrowserAI(
        creds,
        'You are a concise medical translator. Reply in Vietnamese only.',
        'Translate strictly to Vietnamese: Tetralogy of Fallot'
      );
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `Kết nối trực tiếp ${AI_PROVIDER_CATALOG[payload.provider].name} (${creds.model}) thành công!`,
        sampleReply: reply,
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

  async importGlossaryCsv(
    token: string,
    file: File,
    categoryId: string,
    defaultLang: ForeignLanguageCode
  ): Promise<{ ok: boolean; totalParsed: number; inserted: number; updated: number; skipped: number }> {
    const actor = await this.requireRole(token, ['admin', 'editor']);
    if (!file.name.toLowerCase().endsWith('.csv')) {
      throw new Error(
        'Ở chế độ chạy độc lập trên trình duyệt GitHub Pages, vui lòng lưu file Excel dưới dạng CSV (UTF-8) để nhập. (Định dạng .xlsx được hỗ trợ trực tiếp khi cài Máy chủ Ubuntu/Windows.)'
      );
    }
    const text = await file.text();
    const parsed = parseCsvRows(text, defaultLang);
    if (parsed.length === 0) {
      throw new Error('Không đọc được dòng thuật ngữ hợp lệ trong file CSV.');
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

  downloadGlossaryTemplateCsv(): void {
    const lines = [
      'Ngôn ngữ (en/fr/zh/ja),Thuật ngữ gốc,Bản dịch Tiếng Việt,Viết tắt,Ghi chú lâm sàng',
      'en,Tetralogy of Fallot,Tứ chứng Fallot,TOF,Tim bẩm sinh tím',
      'fr,Réanimation pédiatrique,Hồi sức tích cực Nhi khoa (PICU),PICU,Khoa hồi sức nhi',
      'zh,体外膜肺氧合,Trao đổi oxy qua màng ngoài cơ thể (ECMO),ECMO,Hỗ trợ tim phổi nhân tạo',
      'ja,川崎病,Bệnh Kawasaki,,Viêm mạch máu hệ thống cấp ở trẻ em',
    ].join('\n');
    triggerDownload('NCH-Mau-TuDien-YKhoa.csv', `\uFEFF${lines}`, 'text/csv;charset=utf-8');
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
    id: string,
    provider?: AIProviderId,
    clientApiKey?: string
  ): Promise<{ summaryMarkdown: string; provider: AIProviderId }> {
    const { session, segments } = this.getSession(id);
    const settings = await this.getSettings();
    const chosen = provider || settings.summaryProvider || 'gemini';
    const creds = await resolveStandaloneProviderCreds(
      chosen,
      clientApiKey ? { [chosen]: clientApiKey } : undefined
    );
    const transcriptText = segments
      .map((s) => `[${new Date(s.timestampMs).toTimeString().slice(0, 8)}] ${s.translatedText}`)
      .join('\n')
      .slice(0, 20000);
    const summary = await callDirectBrowserAI(
      creds,
      'Bạn là thư ký khoa học Y khoa Nhi khoa. Hãy tóm tắt ngắn gọn biên bản hội thảo bằng tiếng Việt theo 4 mục: 1. Chủ đề chính, 2. Điểm lâm sàng nổi bật, 3. Thuật ngữ/Phác đồ, 4. Kết luận.',
      `Hội thảo: ${session.title}\n\n${transcriptText}`
    );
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
    text: string;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
    provider: AIProviderId;
    clientKeys?: Partial<Record<AIProviderId, string>>;
    terms: GlossaryTerm[];
  }): Promise<{ translatedText: string; latencyMs: number; matchedTerms: MatchedGlossaryTerm[]; usedDemoFallback: boolean }> {
    const startedAt = Date.now();
    const creds = await resolveStandaloneProviderCreds(params.provider, params.clientKeys);

    if (!creds.apiKey && creds.provider !== 'custom') {
      const matchedTerms = matchGlossaryTerms({
        sourceText: params.text,
        translatedText: '',
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        terms: params.terms,
      });
      let preview = params.text;
      for (const m of matchedTerms) {
        const from = params.sourceLang === 'vi' ? m.vietnameseTerm : m.sourceTerm;
        const to = params.sourceLang === 'vi' ? m.sourceTerm : m.vietnameseTerm;
        preview = preview.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), to);
      }
      return {
        translatedText: `[Chế độ thử chưa nhập API Key ${creds.provider.toUpperCase()}] ${preview}`,
        latencyMs: 5,
        matchedTerms,
        usedDemoFallback: true,
      };
    }

    const sys = buildMedicalSystemInstruction({
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.terms,
    });
    const prompt = `Dịch chính xác đoạn phát biểu y khoa sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch):\n\n${params.text}`;
    const translatedText = await callDirectBrowserAI(creds, sys, prompt);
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
      usedDemoFallback: false,
    };
  },
};
