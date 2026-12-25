import {
  buildAnthropicMessagesUrl,
  buildGeminiGenerateEndpoint,
  buildMedicalSystemInstruction,
  buildModelsDiscoveryUrl,
  buildOpenAIChatUrl,
  buildSinglePassAudioBilingualPrompt,
  buildVerbatimTranscriptionPrompt,
  buildWhisperPrompt,
  clampSttSlowThresholdMs,
  classifyFailoverError,
  isGemini4TextModel,
  LANGUAGES,
  normalizeClaudeModel,
  normalizeGeminiModel,
  parseSinglePassBilingualResponse,
  resolveEffectiveApiFormat,
  resolveModelForQualityMode,
  sanitizeVerbatimTranscript,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyScope,
  type GlossaryTerm,
  type LanguageCode,
  type RecentContextSegment,
  type TranscriptSegment,
  type TranslationQualityMode,
} from '@nch/shared';
import { encodePcm16ToWav } from './wav.js';

export interface ProviderAuth {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  sttModel?: string;
  baseUrl?: string;
  apiFormat?: ApiFormat;
  keyId?: string;
  keyScope?: ApiKeyScope;
  keyLabel?: string;
}

export interface KeyPoolExecutionResult<T> {
  result: T;
  usedKeyId?: string;
  usedScope?: ApiKeyScope;
  usedLabel?: string;
  failoverCount: number;
}

/**
 * Executes an AI provider call against an ordered multi-key pool (User Pool -> Admin Pool).
 * Whenever a key hits quota / rate-limit (429 / RESOURCE_EXHAUSTED) or invalid auth (401 / 403),
 * automatically cools down or flags that key and immediately retries with the next key in the pool.
 */
export async function executeWithKeyPoolFailover<T>(params: {
  candidates: ProviderAuth[];
  run: (auth: ProviderAuth) => Promise<T>;
  onSuccess?: (keyId: string) => void;
  onFailover?: (keyId: string, errorMessage: string, kind: 'cooldown' | 'error') => void;
}): Promise<KeyPoolExecutionResult<T>> {
  if (params.candidates.length === 0) {
    throw new Error('Chưa cấu hình API Key khả dụng cho hãng AI đang chọn.');
  }

  let lastError: Error | null = null;
  let failoverCount = 0;

  for (let i = 0; i < params.candidates.length; i++) {
    const candidate = params.candidates[i];
    try {
      const result = await params.run(candidate);
      if (candidate.keyId) {
        params.onSuccess?.(candidate.keyId);
      }
      return {
        result,
        usedKeyId: candidate.keyId,
        usedScope: candidate.keyScope,
        usedLabel: candidate.keyLabel,
        failoverCount,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      lastError = err instanceof Error ? err : new Error(message);
      const kind = classifyFailoverError(message);

      if (kind && candidate.keyId) {
        params.onFailover?.(candidate.keyId, message, kind);
      }

      const hasMore = i + 1 < params.candidates.length;
      if (kind && hasMore) {
        failoverCount += 1;
        continue;
      }

      throw lastError;
    }
  }

  throw lastError ?? new Error('Tất cả API Key trong danh sách đều không thể kết nối.');
}

export interface TranslationResult {
  translatedText: string;
  latencyMs: number;
  modelUsed?: string;
}

export interface AudioChunkResult {
  sourceText: string;
  translatedText: string;
  latencyMs: number;
  sttUsed?: string;
  usedGroqFallback?: boolean;
  fallbackReason?: 'error' | 'slow';
  singlePassUsed?: boolean;
}

export interface GenerateOptions {
  onPartial?: (partialText: string) => void;
  signal?: AbortSignal;
}

function isRouteMismatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\(404\)|\(405\)|not found|invalid url|unknown path/i.test(msg);
}

function buildGeminiGenerationConfig(model: string, extra?: Record<string, unknown>): Record<string, unknown> {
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

/**
 * Reads an SSE stream line-by-line and invokes `onData` for each JSON `data: ...` payload.
 */
async function readSseStream(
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

async function callGeminiText(
  auth: ProviderAuth,
  systemInstruction: string,
  userPrompt: string,
  options?: GenerateOptions
): Promise<string> {
  if (!auth.apiKey && !auth.baseUrl) throw new Error('Chưa cấu hình API Key cho Google Gemini.');
  const model = auth.baseUrl ? auth.model.trim() : normalizeGeminiModel(auth.model);
  const { url, headers } = buildGeminiGenerateEndpoint(model, auth.apiKey, auth.baseUrl);

  const useStream = Boolean(options?.onPartial);
  const targetUrl = useStream
    ? url.replace(':generateContent', ':streamGenerateContent') +
      (url.includes('?') ? '&alt=sse' : '?alt=sse')
    : url;

  const res = await fetch(targetUrl, {
    method: 'POST',
    headers,
    signal: options?.signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: buildGeminiGenerationConfig(model),
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini API lỗi (${res.status}): ${body.slice(0, 260)}`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (useStream && contentType.includes('text/event-stream')) {
    let acc = '';
    await readSseStream(res, (chunk) => {
      try {
        const parsed = JSON.parse(chunk) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const delta = parsed.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
        if (delta) {
          acc += delta;
          options?.onPartial?.(acc);
        }
      } catch {
        // ignore partial JSON frames
      }
    });
    return acc.trim();
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  return text.trim();
}

async function callOpenAICompatibleText(
  auth: ProviderAuth,
  systemInstruction: string,
  userPrompt: string,
  options?: GenerateOptions
): Promise<string> {
  if (!auth.apiKey && auth.provider !== 'custom') {
    throw new Error(`Chưa cấu hình API Key cho ${auth.provider.toUpperCase()}.`);
  }
  const url = buildOpenAIChatUrl(auth.baseUrl, auth.provider);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth.apiKey) {
    headers.Authorization = `Bearer ${auth.apiKey}`;
  }

  const useStream = Boolean(options?.onPartial);
  const payload: Record<string, unknown> = {
    model: auth.model,
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: userPrompt },
    ],
  };
  if (useStream) {
    payload.stream = true;
  }
  if (!isGemini4TextModel(auth.model) && !/^o[134]/i.test(auth.model)) {
    payload.temperature = 0.15;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal: options?.signal,
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${auth.provider.toUpperCase()} API lỗi (${res.status}): ${body.slice(0, 260)}`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (useStream && contentType.includes('text/event-stream')) {
    let acc = '';
    await readSseStream(res, (chunk) => {
      try {
        const parsed = JSON.parse(chunk) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = parsed.choices?.[0]?.delta?.content ?? '';
        if (delta) {
          acc += delta;
          options?.onPartial?.(acc);
        }
      } catch {
        // ignore keepalive frames
      }
    });
    return acc.trim();
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: { content?: string | Array<{ type?: string; text?: string }> };
    }>;
  };
  const rawContent = data.choices?.[0]?.message?.content;
  if (Array.isArray(rawContent)) {
    return rawContent
      .map((p) => p.text ?? '')
      .join('')
      .trim();
  }
  return (rawContent ?? '').trim();
}

async function callClaudeText(
  auth: ProviderAuth,
  systemInstruction: string,
  userPrompt: string,
  options?: GenerateOptions
): Promise<string> {
  if (!auth.apiKey) throw new Error('Chưa cấu hình API Key cho Anthropic Claude.');
  const url = buildAnthropicMessagesUrl(auth.baseUrl);
  const model = auth.baseUrl ? auth.model.trim() : normalizeClaudeModel(auth.model);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': auth.apiKey,
    'anthropic-version': '2023-06-01',
  };
  if (auth.baseUrl) {
    headers.Authorization = `Bearer ${auth.apiKey}`;
  }

  const useStream = Boolean(options?.onPartial);
  const bodyPayload: Record<string, unknown> = {
    model,
    max_tokens: 2048,
    temperature: 0.15,
    system: systemInstruction,
    messages: [{ role: 'user', content: userPrompt }],
  };
  if (useStream) {
    bodyPayload.stream = true;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal: options?.signal,
    body: JSON.stringify(bodyPayload),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Claude API lỗi (${res.status}): ${body.slice(0, 260)}`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (useStream && contentType.includes('text/event-stream')) {
    let acc = '';
    await readSseStream(res, (chunk) => {
      try {
        const parsed = JSON.parse(chunk) as {
          type?: string;
          delta?: { type?: string; text?: string };
        };
        if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
          acc += parsed.delta.text;
          options?.onPartial?.(acc);
        }
      } catch {
        // ignore metadata events
      }
    });
    return acc.trim();
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  return (
    data.content
      ?.filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('')
      .trim() ?? ''
  );
}

export async function generateWithProvider(
  auth: ProviderAuth,
  systemInstruction: string,
  userPrompt: string,
  options?: GenerateOptions
): Promise<string> {
  const format = resolveEffectiveApiFormat({
    provider: auth.provider,
    apiKey: auth.apiKey,
    baseUrl: auth.baseUrl,
    apiFormat: auth.apiFormat,
  });

  const invokeByFormat = (fmt: 'openai' | 'anthropic' | 'gemini') => {
    if (fmt === 'gemini') return callGeminiText(auth, systemInstruction, userPrompt, options);
    if (fmt === 'anthropic') return callClaudeText(auth, systemInstruction, userPrompt, options);
    return callOpenAICompatibleText(auth, systemInstruction, userPrompt, options);
  };

  try {
    return await invokeByFormat(format);
  } catch (err) {
    // Auto-fallback for third-party gateways (e.g. KingOfAPI/One-API) when apiFormat === 'auto'
    // and the primary path returns 404/405
    if (auth.baseUrl && (!auth.apiFormat || auth.apiFormat === 'auto') && isRouteMismatchError(err)) {
      const fallbacks: Array<'openai' | 'anthropic' | 'gemini'> =
        format === 'openai'
          ? auth.provider === 'claude' || auth.model.toLowerCase().includes('claude')
            ? ['anthropic']
            : auth.provider === 'gemini' || auth.model.toLowerCase().includes('gemini')
              ? ['gemini']
              : []
          : ['openai'];
      for (const alt of fallbacks) {
        try {
          return await invokeByFormat(alt);
        } catch {
          // continue to next or rethrow primary error
        }
      }
    }
    throw err;
  }
}

/**
 * Queries GET {baseUrl}/models on any OpenAI-compatible, Anthropic, or Gemini third-party gateway
 * so users can pick exact live model IDs (e.g. claude-haiku-5-5, claude-sonnet-5-5, gpt-6.3-astra) directly from the provider.
 */
export async function discoverGatewayModels(params: {
  baseUrl: string;
  apiKey?: string;
  apiFormat?: ApiFormat;
}): Promise<{ ok: boolean; models: string[]; endpoint: string; error?: string }> {
  const cleanBase = params.baseUrl.trim();
  if (!cleanBase) {
    return {
      ok: false,
      models: [],
      endpoint: '',
      error: 'Vui lòng nhập địa chỉ Base URL của cổng API.',
    };
  }
  const url = buildModelsDiscoveryUrl(cleanBase, params.apiFormat);
  const headers: Record<string, string> = { Accept: 'application/json' };
  const key = (params.apiKey ?? '').trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
    headers['x-api-key'] = key;
    headers['x-goog-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
  }

  try {
    const finalUrl =
      params.apiFormat === 'gemini' && key
        ? `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`
        : url;
    const res = await fetch(finalUrl, { method: 'GET', headers });
    if (!res.ok) {
      const body = await res.text();
      return {
        ok: false,
        models: [],
        endpoint: url,
        error: `Không tải được danh sách model (${res.status}): ${body.slice(0, 180)}`,
      };
    }
    const data = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ name?: string; id?: string }>;
    };
    const ids = new Set<string>();
    for (const item of data.data ?? []) {
      if (item.id) ids.add(item.id.trim());
    }
    for (const item of data.models ?? []) {
      const raw = (item.id || item.name || '').replace(/^models\//, '').trim();
      if (raw) ids.add(raw);
    }
    const sorted = Array.from(ids).sort((a, b) => a.localeCompare(b));
    return {
      ok: true,
      models: sorted,
      endpoint: url,
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      endpoint: url,
      error: err instanceof Error ? err.message : 'Lỗi kết nối khi tải danh sách model.',
    };
  }
}

export async function translateMedicalText(params: {
  auth: ProviderAuth;
  text: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  glossaryTerms: GlossaryTerm[];
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  qualityMode?: TranslationQualityMode;
  onPartial?: (partialText: string) => void;
  signal?: AbortSignal;
}): Promise<TranslationResult> {
  const startedAt = Date.now();
  const cleanText = params.text.trim();
  if (!cleanText) {
    return { translatedText: '', latencyMs: 0 };
  }

  if (params.sourceLang === params.targetLang) {
    return { translatedText: cleanText, latencyMs: 0 };
  }

  const effectiveModel = params.qualityMode
    ? resolveModelForQualityMode({
        provider: params.auth.provider,
        configuredModel: params.auth.model,
        baseUrl: params.auth.baseUrl,
        qualityMode: params.qualityMode,
      })
    : params.auth.model;

  const effectiveAuth: ProviderAuth = {
    ...params.auth,
    model: effectiveModel,
  };

  const systemInstruction = buildMedicalSystemInstruction({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.glossaryTerms,
    sourceText: cleanText,
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });

  const userPrompt = `Dịch chính xác nguyên nghĩa câu sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch, tuyệt đối không thêm thông tin ngoài câu gốc):\n\n${cleanText}`;

  const translatedText = await generateWithProvider(effectiveAuth, systemInstruction, userPrompt, {
    onPartial: params.onPartial,
    signal: params.signal,
  });
  return {
    translatedText,
    latencyMs: Date.now() - startedAt,
    modelUsed: effectiveModel,
  };
}

/**
 * Transcribes raw 16kHz PCM audio strictly verbatim via Gemini, OpenAI, or Groq Whisper
 * with optional compact proper-noun hotwords & continuity tail.
 */
export async function transcribeAudioChunk(params: {
  sttAuth: ProviderAuth;
  pcm16: Buffer;
  sampleRate: number;
  sourceLang: LanguageCode;
  glossaryTerms: GlossaryTerm[];
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  signal?: AbortSignal;
}): Promise<string> {
  const wavBuffer = encodePcm16ToWav(params.pcm16, params.sampleRate, 1);

  const sttFormat = resolveEffectiveApiFormat({
    provider: params.sttAuth.provider,
    apiKey: params.sttAuth.apiKey,
    baseUrl: params.sttAuth.baseUrl,
    apiFormat: params.sttAuth.apiFormat,
  });

  if (params.sttAuth.provider === 'gemini' && sttFormat === 'gemini') {
    if (!params.sttAuth.apiKey) {
      throw new Error('Chưa cấu hình API Key Google Gemini cho bộ nhận diện giọng nói (STT).');
    }
    const rawModel = params.sttAuth.sttModel || params.sttAuth.model;
    const model = params.sttAuth.baseUrl?.trim() ? rawModel : normalizeGeminiModel(rawModel);
    const endpoint = buildGeminiGenerateEndpoint(model, params.sttAuth.apiKey, params.sttAuth.baseUrl);
    const prompt = buildVerbatimTranscriptionPrompt(params.sourceLang, {
      hotwords: params.hotwords,
      recentContext: params.recentContext,
    });

    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
      signal: params.signal,
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: 'audio/wav',
                  data: wavBuffer.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: isGemini4TextModel(model)
          ? { thinkingConfig: { thinkingLevel: 'low' } }
          : { temperature: 0.0 },
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Gemini STT lỗi (${res.status}): ${body.slice(0, 240)}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    return sanitizeVerbatimTranscript(rawText);
  }

  if (
    params.sttAuth.provider === 'groq' ||
    params.sttAuth.provider === 'openai' ||
    sttFormat === 'openai'
  ) {
    if (!params.sttAuth.apiKey && params.sttAuth.provider !== 'custom') {
      throw new Error(
        params.sttAuth.provider === 'groq'
          ? 'Chưa cấu hình API Key Groq cho bộ nhận diện giọng nói Whisper.'
          : 'Chưa cấu hình API Key OpenAI cho bộ nhận diện giọng nói (STT).'
      );
    }
    const form = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    form.append('file', blob, 'speech.wav');
    const defaultSttModel =
      params.sttAuth.provider === 'groq' ? 'whisper-large-v3-turbo' : 'gpt-4o-mini-transcribe';
    form.append('model', params.sttAuth.sttModel || defaultSttModel);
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

    const sttUrl = buildOpenAIChatUrl(
      params.sttAuth.baseUrl,
      params.sttAuth.provider
    ).replace(/\/chat\/completions$/, '/audio/transcriptions');

    const headers: Record<string, string> = {};
    if (params.sttAuth.apiKey) {
      headers.Authorization = `Bearer ${params.sttAuth.apiKey}`;
    }

    const res = await fetch(sttUrl, {
      method: 'POST',
      headers,
      signal: params.signal,
      body: form,
    });

    if (!res.ok) {
      const body = await res.text();
      const label = params.sttAuth.provider === 'groq' ? 'Groq Whisper' : 'STT';
      throw new Error(`${label} lỗi (${res.status}): ${body.slice(0, 240)}`);
    }

    const data = (await res.json()) as { text?: string };
    return sanitizeVerbatimTranscript(data.text ?? '');
  }

  throw new Error(`Bộ nhận diện giọng nói không hỗ trợ provider: ${params.sttAuth.provider}`);
}

/**
 * Single-Pass Gemini Audio -> Bilingual JSON:
 * Cuts round-trip latency by ~40-50% when Gemini serves both STT and Translation.
 */
export async function processSinglePassGeminiAudio(params: {
  auth: ProviderAuth;
  pcm16: Buffer;
  sampleRate: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  signal?: AbortSignal;
}): Promise<{ sourceText: string; translatedText: string; latencyMs: number }> {
  const startedAt = Date.now();
  const wavBuffer = encodePcm16ToWav(params.pcm16, params.sampleRate, 1);
  const rawModel = params.auth.sttModel || params.auth.model;
  const model = params.auth.baseUrl?.trim() ? rawModel : normalizeGeminiModel(rawModel);
  const endpoint = buildGeminiGenerateEndpoint(model, params.auth.apiKey, params.auth.baseUrl);
  const prompt = buildSinglePassAudioBilingualPrompt({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });

  const genConfig = buildGeminiGenerationConfig(model, {
    responseMimeType: 'application/json',
  });

  const res = await fetch(endpoint.url, {
    method: 'POST',
    headers: endpoint.headers,
    signal: params.signal,
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: 'audio/wav',
                data: wavBuffer.toString('base64'),
              },
            },
          ],
        },
      ],
      generationConfig: genConfig,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini Audio 1-lượt lỗi (${res.status}): ${body.slice(0, 240)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  const parsed = parseSinglePassBilingualResponse(rawText);
  return {
    sourceText: parsed.sourceText,
    translatedText: parsed.translatedText,
    latencyMs: Date.now() - startedAt,
  };
}

/**
 * Executes primary STT with automatic hedged failover to Groq Whisper:
 * - If primary STT throws (429 / 503 / timeout / network), immediately falls back to Groq Whisper.
 * - If primary STT takes longer than `slowThresholdMs` (default 3500ms), launches Groq Whisper in parallel
 *   and returns whichever finishes first, aborting the slower call cleanly.
 */
export async function runWithHedgedGroqFallback<T>(params: {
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
      clearTimeout(slowTimer);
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
            clearTimeout(slowTimer);
            reject(primaryErr ?? err);
          }
        }
      );
    };

    const slowTimer = setTimeout(() => {
      launchGroq('slow');
    }, slowMs);

    params.primaryRun(primaryAbort.signal).then(
      (res) => finishSuccess(res, false),
      (err) => {
        primaryDone = true;
        primaryErr = err;
        if (settled) return;
        clearTimeout(slowTimer);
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

/**
 * Reliable Audio Pipeline (v1.7.0):
 * - Supports Groq Whisper primary STT or hedged slow/error auto-fallback.
 * - Supports optional Single-Pass Gemini Audio (1 round-trip) when Gemini handles both STT & translation.
 * - Passes 2-sentence rolling context + session hotwords + streaming partial translation updates.
 */
export async function processAudioChunkPipeline(params: {
  sttAuth: ProviderAuth;
  translationAuth: ProviderAuth;
  groqFallbackAuth?: ProviderAuth;
  sttSlowThresholdMs?: number;
  singlePassGeminiAudio?: boolean;
  pcm16: Buffer;
  sampleRate: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  glossaryTerms: GlossaryTerm[];
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  qualityMode?: TranslationQualityMode;
  onPartial?: (sourceText: string, translatedText: string) => void;
}): Promise<AudioChunkResult> {
  const startedAt = Date.now();

  const canSinglePass =
    Boolean(params.singlePassGeminiAudio) &&
    params.sttAuth.provider === 'gemini' &&
    params.translationAuth.provider === 'gemini' &&
    resolveEffectiveApiFormat({
      provider: params.sttAuth.provider,
      apiKey: params.sttAuth.apiKey,
      baseUrl: params.sttAuth.baseUrl,
      apiFormat: params.sttAuth.apiFormat,
    }) === 'gemini' &&
    params.sourceLang !== params.targetLang;

  if (canSinglePass) {
    const hedged = await runWithHedgedGroqFallback<{
      sourceText: string;
      translatedText?: string;
      fromSinglePass: boolean;
    }>({
      slowThresholdMs: params.sttSlowThresholdMs,
      primaryRun: async (signal) => {
        const sp = await processSinglePassGeminiAudio({
          auth: params.sttAuth,
          pcm16: params.pcm16,
          sampleRate: params.sampleRate,
          sourceLang: params.sourceLang,
          targetLang: params.targetLang,
          hotwords: params.hotwords,
          recentContext: params.recentContext,
          signal,
        });
        return {
          sourceText: sp.sourceText,
          translatedText: sp.translatedText,
          fromSinglePass: true,
        };
      },
      groqRun: params.groqFallbackAuth
        ? async (signal) => {
            const text = await transcribeAudioChunk({
              sttAuth: params.groqFallbackAuth!,
              pcm16: params.pcm16,
              sampleRate: params.sampleRate,
              sourceLang: params.sourceLang,
              glossaryTerms: params.glossaryTerms,
              hotwords: params.hotwords,
              recentContext: params.recentContext,
              signal,
            });
            return { sourceText: text, fromSinglePass: false };
          }
        : undefined,
    });

    if (!hedged.result.sourceText) {
      return { sourceText: '', translatedText: '', latencyMs: Date.now() - startedAt };
    }

    if (hedged.result.fromSinglePass && hedged.result.translatedText) {
      return {
        sourceText: hedged.result.sourceText,
        translatedText: hedged.result.translatedText,
        latencyMs: Date.now() - startedAt,
        sttUsed: 'gemini',
        singlePassUsed: true,
      };
    }

    params.onPartial?.(hedged.result.sourceText, '');
    const translated = await translateMedicalText({
      auth: params.translationAuth,
      text: hedged.result.sourceText,
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      glossaryTerms: params.glossaryTerms,
      hotwords: params.hotwords,
      recentContext: params.recentContext,
      qualityMode: params.qualityMode,
      onPartial: params.onPartial
        ? (partialDst) => params.onPartial?.(hedged.result.sourceText, partialDst)
        : undefined,
    });

    return {
      sourceText: hedged.result.sourceText,
      translatedText: translated.translatedText,
      latencyMs: Date.now() - startedAt,
      sttUsed: hedged.usedGroqFallback ? 'groq' : params.sttAuth.provider,
      usedGroqFallback: hedged.usedGroqFallback,
      fallbackReason: hedged.fallbackReason,
    };
  }

  const sttOutcome = await runWithHedgedGroqFallback<string>({
    slowThresholdMs: params.sttSlowThresholdMs,
    primaryRun: (signal) =>
      transcribeAudioChunk({
        sttAuth: params.sttAuth,
        pcm16: params.pcm16,
        sampleRate: params.sampleRate,
        sourceLang: params.sourceLang,
        glossaryTerms: params.glossaryTerms,
        hotwords: params.hotwords,
        recentContext: params.recentContext,
        signal,
      }),
    groqRun:
      params.groqFallbackAuth && params.sttAuth.provider !== 'groq'
        ? (signal) =>
            transcribeAudioChunk({
              sttAuth: params.groqFallbackAuth!,
              pcm16: params.pcm16,
              sampleRate: params.sampleRate,
              sourceLang: params.sourceLang,
              glossaryTerms: params.glossaryTerms,
              hotwords: params.hotwords,
              recentContext: params.recentContext,
              signal,
            })
        : undefined,
  });

  const sourceText = sttOutcome.result;
  if (!sourceText) {
    return { sourceText: '', translatedText: '', latencyMs: Date.now() - startedAt };
  }

  params.onPartial?.(sourceText, '');

  const translated = await translateMedicalText({
    auth: params.translationAuth,
    text: sourceText,
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    glossaryTerms: params.glossaryTerms,
    hotwords: params.hotwords,
    recentContext: params.recentContext,
    qualityMode: params.qualityMode,
    onPartial: params.onPartial
      ? (partialDst) => params.onPartial?.(sourceText, partialDst)
      : undefined,
  });

  return {
    sourceText,
    translatedText: translated.translatedText,
    latencyMs: Date.now() - startedAt,
    sttUsed: sttOutcome.usedGroqFallback ? 'groq' : params.sttAuth.provider,
    usedGroqFallback: sttOutcome.usedGroqFallback,
    fallbackReason: sttOutcome.fallbackReason,
  };
}

export async function summarizeConferenceSession(params: {
  auth: ProviderAuth;
  title: string;
  segments: TranscriptSegment[];
}): Promise<string> {
  if (params.segments.length === 0) {
    return 'Phiên hội thảo chưa có nội dung phiên dịch để tóm tắt.';
  }

  const transcriptText = params.segments
    .map((s) => `[${new Date(s.timestampMs).toISOString().slice(11, 19)}] ${s.translatedText}`)
    .join('\n')
    .slice(0, 28000);

  const systemInstruction = [
    'Bạn là thư ký khoa học Y khoa chuyên nghiệp tại bệnh viện chuyên khoa Nhi.',
    'Hãy lập bản tóm tắt biên bản hội thảo bằng tiếng Việt rõ ràng, chính xác, giữ nguyên các chỉ số và thuật ngữ y học.',
    'Trình bày theo cấu trúc Markdown gồm 4 mục:',
    '1. **Tổng quan chủ đề**',
    '2. **Các điểm lâm sàng & dữ liệu nổi bật**',
    '3. **Thuật ngữ / Phác đồ quan trọng được đề cập**',
    '4. **Kết luận & Khuyến nghị áp dụng**',
  ].join('\n');

  const userPrompt = `Tên hội thảo: ${params.title}\n\nNội dung phiên dịch:\n${transcriptText}`;
  return generateWithProvider(params.auth, systemInstruction, userPrompt);
}

export async function testProviderConnection(auth: ProviderAuth): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  sampleReply?: string;
}> {
  const startedAt = Date.now();
  const hasCustomBase = Boolean(auth.baseUrl?.trim());
  const effectiveModel =
    !hasCustomBase && auth.provider === 'gemini'
      ? normalizeGeminiModel(auth.model)
      : !hasCustomBase && auth.provider === 'claude'
        ? normalizeClaudeModel(auth.model)
        : auth.model;
  try {
    const reply = await generateWithProvider(
      { ...auth, model: effectiveModel },
      'You are a concise medical translator. Reply in Vietnamese only.',
      'Translate strictly to Vietnamese: Tetralogy of Fallot'
    );
    const gatewayTag = hasCustomBase ? ` qua ${auth.baseUrl!.trim()}` : '';
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      message: `Kết nối ${auth.provider.toUpperCase()} (${effectiveModel}${gatewayTag}) thành công!`,
      sampleReply: reply,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      message: err instanceof Error ? err.message : 'Lỗi kết nối không xác định',
    };
  }
}
