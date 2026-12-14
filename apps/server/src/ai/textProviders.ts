import {
  buildAnthropicMessagesUrl,
  buildGeminiGenerateEndpoint,
  buildMedicalSystemInstruction,
  buildModelsDiscoveryUrl,
  buildOpenAIChatUrl,
  classifyFailoverError,
  isGemini4TextModel,
  LANGUAGES,
  normalizeClaudeModel,
  normalizeGeminiModel,
  resolveEffectiveApiFormat,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyScope,
  type GlossaryTerm,
  type LanguageCode,
  type TranscriptSegment,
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
}

export interface AudioChunkResult {
  sourceText: string;
  translatedText: string;
  latencyMs: number;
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

async function callGeminiText(
  auth: ProviderAuth,
  systemInstruction: string,
  userPrompt: string
): Promise<string> {
  if (!auth.apiKey && !auth.baseUrl) throw new Error('Chưa cấu hình API Key cho Google Gemini.');
  const model = auth.baseUrl ? auth.model.trim() : normalizeGeminiModel(auth.model);
  const { url, headers } = buildGeminiGenerateEndpoint(model, auth.apiKey, auth.baseUrl);

  const res = await fetch(url, {
    method: 'POST',
    headers,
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

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  return text.trim();
}

async function callOpenAICompatibleText(
  auth: ProviderAuth,
  systemInstruction: string,
  userPrompt: string
): Promise<string> {
  if (!auth.apiKey && auth.provider !== 'custom') {
    throw new Error(`Chưa cấu hình API Key cho ${auth.provider.toUpperCase()}.`);
  }
  const url = buildOpenAIChatUrl(auth.baseUrl, auth.provider);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth.apiKey) {
    headers.Authorization = `Bearer ${auth.apiKey}`;
  }

  const payload: Record<string, unknown> = {
    model: auth.model,
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: userPrompt },
    ],
  };
  if (!isGemini4TextModel(auth.model) && !/^o[134]/i.test(auth.model)) {
    payload.temperature = 0.15;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${auth.provider.toUpperCase()} API lỗi (${res.status}): ${body.slice(0, 260)}`);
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
  userPrompt: string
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

  const res = await fetch(url, {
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

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Claude API lỗi (${res.status}): ${body.slice(0, 260)}`);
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
  userPrompt: string
): Promise<string> {
  const format = resolveEffectiveApiFormat({
    provider: auth.provider,
    apiKey: auth.apiKey,
    baseUrl: auth.baseUrl,
    apiFormat: auth.apiFormat,
  });

  const invokeByFormat = (fmt: 'openai' | 'anthropic' | 'gemini') => {
    if (fmt === 'gemini') return callGeminiText(auth, systemInstruction, userPrompt);
    if (fmt === 'anthropic') return callClaudeText(auth, systemInstruction, userPrompt);
    return callOpenAICompatibleText(auth, systemInstruction, userPrompt);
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
 * so users can pick exact live model IDs (e.g. gemini-4-neon, claude-sonnet-4-6) directly from the provider.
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
}): Promise<TranslationResult> {
  const startedAt = Date.now();
  const cleanText = params.text.trim();
  if (!cleanText) {
    return { translatedText: '', latencyMs: 0 };
  }

  if (params.sourceLang === params.targetLang) {
    return { translatedText: cleanText, latencyMs: 0 };
  }

  const systemInstruction = buildMedicalSystemInstruction({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.glossaryTerms,
  });

  const userPrompt = `Dịch chính xác đoạn phát biểu y khoa sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch):\n\n${cleanText}`;

  const translatedText = await generateWithProvider(params.auth, systemInstruction, userPrompt);
  return {
    translatedText,
    latencyMs: Date.now() - startedAt,
  };
}

/**
 * Transcribes raw 16kHz PCM audio via Gemini Multimodal or OpenAI Audio Transcriptions.
 */
export async function transcribeAudioChunk(params: {
  sttAuth: ProviderAuth;
  pcm16: Buffer;
  sampleRate: number;
  sourceLang: LanguageCode;
  glossaryTerms: GlossaryTerm[];
}): Promise<string> {
  const wavBuffer = encodePcm16ToWav(params.pcm16, params.sampleRate, 1);
  const langMeta = LANGUAGES[params.sourceLang];
  const medicalHintTerms = params.glossaryTerms
    .slice(0, 60)
    .map((t) => (params.sourceLang === 'vi' ? t.vietnameseTerm : t.sourceTerm))
    .join(', ');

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

    const prompt = [
      `Chép lời (transcribe) chính xác âm thanh y khoa bằng ${langMeta.nameVi} (${langMeta.nativeName}).`,
      'Nếu không có giọng nói rõ ràng hoặc chỉ có tạp âm, hãy trả về chuỗi rỗng.',
      'Chỉ trả về văn bản lời nói gốc, không dịch, không thêm chú thích.',
      medicalHintTerms ? `Thuật ngữ y khoa có thể xuất hiện: ${medicalHintTerms}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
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
    return (data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '').trim();
  }

  if (params.sttAuth.provider === 'openai' || sttFormat === 'openai') {
    if (!params.sttAuth.apiKey && params.sttAuth.provider !== 'custom') {
      throw new Error('Chưa cấu hình API Key OpenAI cho bộ nhận diện giọng nói (STT).');
    }
    const form = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    form.append('file', blob, 'speech.wav');
    form.append('model', params.sttAuth.sttModel || 'gpt-4o-mini-transcribe');
    form.append('language', params.sourceLang);
    if (medicalHintTerms) {
      form.append('prompt', `Thuật ngữ y khoa hội thảo: ${medicalHintTerms.slice(0, 800)}`);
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
      body: form,
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`STT lỗi (${res.status}): ${body.slice(0, 240)}`);
    }

    const data = (await res.json()) as { text?: string };
    return (data.text ?? '').trim();
  }

  throw new Error(`Bộ nhận diện giọng nói không hỗ trợ provider: ${params.sttAuth.provider}`);
}

/**
 * Single-call audio transcription + medical glossary translation via Gemini Multimodal
 * (fast & cost-effective when Gemini handles both listening and translation),
 * or 2-step STT + chosen LLM (Claude / GPT / Grok / Custom).
 */
export async function processAudioChunkPipeline(params: {
  sttAuth: ProviderAuth;
  translationAuth: ProviderAuth;
  pcm16: Buffer;
  sampleRate: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  glossaryTerms: GlossaryTerm[];
}): Promise<AudioChunkResult> {
  const startedAt = Date.now();
  const transFormat = resolveEffectiveApiFormat({
    provider: params.translationAuth.provider,
    apiKey: params.translationAuth.apiKey,
    baseUrl: params.translationAuth.baseUrl,
    apiFormat: params.translationAuth.apiFormat,
  });

  // Fast-path: When both STT & Translation use native Gemini format, do a single multimodal JSON call!
  if (
    params.sttAuth.provider === 'gemini' &&
    params.translationAuth.provider === 'gemini' &&
    transFormat === 'gemini'
  ) {
    const wavBuffer = encodePcm16ToWav(params.pcm16, params.sampleRate, 1);
    const systemInstruction = buildMedicalSystemInstruction({
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.glossaryTerms,
    });

    const model = params.translationAuth.baseUrl?.trim()
      ? params.translationAuth.model
      : normalizeGeminiModel(params.translationAuth.model);
    const endpoint = buildGeminiGenerateEndpoint(
      model,
      params.translationAuth.apiKey,
      params.translationAuth.baseUrl
    );

    const prompt = [
      `Nghe đoạn âm thanh y khoa (${LANGUAGES[params.sourceLang].nameVi}) và trả về JSON duy nhất với đúng 2 trường:`,
      `{"sourceText": "lời nói gốc bằng ${LANGUAGES[params.sourceLang].nameVi}", "translatedText": "bản dịch chuẩn Y khoa bằng ${LANGUAGES[params.targetLang].nameVi}"}`,
      'Nếu không có giọng nói rõ ràng hoặc chỉ có tiếng ồn, trả về {"sourceText": "", "translatedText": ""}.',
    ].join('\n');

    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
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
        generationConfig: buildGeminiGenerationConfig(model, {
          responseMimeType: 'application/json',
        }),
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Gemini Audio lỗi (${res.status}): ${body.slice(0, 260)}`);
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
      return {
        sourceText: '',
        translatedText: raw,
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  // Two-step Expert Pipeline: STT (Gemini or OpenAI) -> Medical LLM (Claude / GPT / Grok / Custom / Gemini)
  const sourceText = await transcribeAudioChunk({
    sttAuth: params.sttAuth,
    pcm16: params.pcm16,
    sampleRate: params.sampleRate,
    sourceLang: params.sourceLang,
    glossaryTerms: params.glossaryTerms,
  });

  if (!sourceText) {
    return { sourceText: '', translatedText: '', latencyMs: Date.now() - startedAt };
  }

  const translated = await translateMedicalText({
    auth: params.translationAuth,
    text: sourceText,
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    glossaryTerms: params.glossaryTerms,
  });

  return {
    sourceText,
    translatedText: translated.translatedText,
    latencyMs: Date.now() - startedAt,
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
