import {
  AI_PROVIDER_CATALOG,
  buildAnthropicMessagesUrl,
  buildGeminiGenerateEndpoint,
  buildMedicalSystemInstruction,
  buildOpenAIChatUrl,
  buildSinglePassAudioBilingualPrompt,
  buildVerbatimTranscriptionPrompt,
  buildWhisperPrompt,
  classifyFailoverError,
  isGemini4TextModel,
  LANGUAGES,
  matchGlossaryTerms,
  normalizeClaudeModel,
  normalizeGeminiModel,
  parseSinglePassBilingualResponse,
  resolveEffectiveApiFormat,
  resolveModelForQualityMode,
  sanitizeVerbatimTranscript,
  type AIProviderId,
  type GlossaryTerm,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type RecentContextSegment,
  type TranslationQualityMode,
} from '@nch/shared';
import {
  encodePcm16Base64ToWav,
  normalizeServerUrl,
  type ExtensionSyncedState,
  type SyncedRuntimeKeyEntry,
} from './protocol';

export interface ExtensionTextTranslateResult {
  translatedText: string;
  matchedTerms: MatchedGlossaryTerm[];
  latencyMs: number;
  providerBadge: string;
}

export interface ExtensionAudioPipelineResult {
  sourceText: string;
  translatedText: string;
  matchedTerms: MatchedGlossaryTerm[];
  latencyMs: number;
  providerBadge: string;
  sttUsed: 'groq' | 'gemini' | 'openai';
  usedGroqFallback: boolean;
}

const VIETNAMESE_DIACRITIC_RE =
  /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
const JAPANESE_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const CJK_RE = /[\u4e00-\u9fff]/;
const FRENCH_HINT_RE = /[àâçéèêëîïôûùüÿœæ]/i;

/**
 * Heuristically infers source/target direction for quick text-selection translation
 * so highlighting Vietnamese translates to English/foreign, while highlighting EN/FR/ZH/JA translates to Vietnamese.
 */
export function inferSelectionLanguages(
  text: string,
  defaultSource: LanguageCode,
  defaultTarget: LanguageCode
): { sourceLang: LanguageCode; targetLang: LanguageCode } {
  const sample = text.trim();
  if (!sample) return { sourceLang: defaultSource, targetLang: defaultTarget };

  if (JAPANESE_RE.test(sample)) {
    return { sourceLang: 'ja', targetLang: 'vi' };
  }
  if (CJK_RE.test(sample)) {
    return { sourceLang: 'zh', targetLang: 'vi' };
  }
  if (VIETNAMESE_DIACRITIC_RE.test(sample)) {
    const foreign = defaultSource !== 'vi' ? defaultSource : defaultTarget !== 'vi' ? defaultTarget : 'en';
    return { sourceLang: 'vi', targetLang: foreign };
  }
  if (FRENCH_HINT_RE.test(sample) && defaultSource === 'fr') {
    return { sourceLang: 'fr', targetLang: 'vi' };
  }
  if (defaultSource === 'vi' && defaultTarget !== 'vi') {
    return { sourceLang: defaultTarget, targetLang: 'vi' };
  }
  return { sourceLang: defaultSource, targetLang: defaultTarget };
}

function getEffectiveProviderAndCandidates(
  state: ExtensionSyncedState,
  preferred: AIProviderId
): { provider: AIProviderId; candidates: SyncedRuntimeKeyEntry[] } {
  const direct = state.standaloneKeys?.[preferred] ?? [];
  if (direct.length > 0) return { provider: preferred, candidates: direct };

  const fallbackOrder: AIProviderId[] = ['custom', 'gemini', 'claude', 'openai', 'grok', 'groq'];
  for (const p of fallbackOrder) {
    const list = state.standaloneKeys?.[p] ?? [];
    if (list.length > 0) return { provider: p, candidates: list };
  }
  return { provider: preferred, candidates: [] };
}

async function readSseStream(
  res: Response,
  onData: (dataStr: string) => void
): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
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
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload && payload !== '[DONE]') onData(payload);
    }
  } finally {
    reader.releaseLock();
  }
}

async function callExtensionDirectLlm(params: {
  creds: SyncedRuntimeKeyEntry;
  systemInstruction: string;
  userPrompt: string;
  qualityMode?: TranslationQualityMode;
  onPartial?: (partialText: string) => void;
  signal?: AbortSignal;
}): Promise<{ text: string; resolvedModel: string }> {
  const { creds, systemInstruction, userPrompt, qualityMode, onPartial, signal } = params;
  const baseModel =
    !creds.baseUrl?.trim() && creds.provider === 'gemini'
      ? normalizeGeminiModel(creds.model)
      : !creds.baseUrl?.trim() && creds.provider === 'claude'
        ? normalizeClaudeModel(creds.model)
        : creds.model;

  const model = resolveModelForQualityMode({
    provider: creds.provider,
    configuredModel: baseModel,
    baseUrl: creds.baseUrl,
    qualityMode,
  });

  const apiFormat = resolveEffectiveApiFormat({
    provider: creds.provider,
    apiKey: creds.apiKey,
    baseUrl: creds.baseUrl,
    apiFormat: creds.apiFormat,
  });

  // 1. Gemini REST / SSE
  if (apiFormat === 'gemini') {
    const endpoint = buildGeminiGenerateEndpoint(model, creds.apiKey, creds.baseUrl);
    const generationConfig: Record<string, unknown> = { maxOutputTokens: 1024 };
    if (!isGemini4TextModel(model)) {
      generationConfig.temperature = 0.15;
    }
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig,
    });

    if (onPartial) {
      try {
        const streamUrl = endpoint.url.replace(':generateContent', ':streamGenerateContent');
        const sep = streamUrl.includes('?') ? '&' : '?';
        const sRes = await fetch(`${streamUrl}${sep}alt=sse`, {
          method: 'POST',
          headers: endpoint.headers,
          body,
          credentials: 'omit',
          signal,
        });
        if (sRes.ok && sRes.body) {
          let acc = '';
          await readSseStream(sRes, (dataStr) => {
            try {
              const parsed = JSON.parse(dataStr) as {
                candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
              };
              const delta =
                parsed.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
              if (delta) {
                acc += delta;
                onPartial(acc);
              }
            } catch {
              // ignore chunk parse errors
            }
          });
          if (acc.trim()) return { text: acc.trim(), resolvedModel: model };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
      body,
      credentials: 'omit',
      signal,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gemini lỗi (${res.status}): ${txt.slice(0, 220)}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text =
      data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim() ?? '';
    return { text, resolvedModel: model };
  }

  // 2. Anthropic Messages API (/v1/messages)
  if (apiFormat === 'anthropic') {
    const url = buildAnthropicMessagesUrl(creds.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (creds.apiKey) {
      headers['x-api-key'] = creds.apiKey;
      headers.Authorization = `Bearer ${creds.apiKey}`;
    }

    if (onPartial) {
      try {
        const sRes = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            max_tokens: 1024,
            temperature: 0.15,
            stream: true,
            system: systemInstruction,
            messages: [{ role: 'user', content: userPrompt }],
          }),
          credentials: 'omit',
          signal,
        });
        if (sRes.ok && sRes.body) {
          let acc = '';
          await readSseStream(sRes, (dataStr) => {
            try {
              const parsed = JSON.parse(dataStr) as {
                type?: string;
                delta?: { type?: string; text?: string };
              };
              if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
                acc += parsed.delta.text;
                onPartial(acc);
              }
            } catch {
              // ignore malformed SSE
            }
          });
          if (acc.trim()) return { text: acc.trim(), resolvedModel: model };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        temperature: 0.15,
        system: systemInstruction,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      credentials: 'omit',
      signal,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Anthropic/Gateway lỗi (${res.status}): ${txt.slice(0, 220)}`);
    }
    const data = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
    };
    const text =
      data.content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('')
        .trim() ?? '';
    return { text, resolvedModel: model };
  }

  // 3. OpenAI-compatible Chat Completions (KingOfAPI, OpenAI, Groq, Grok, OpenRouter, Ollama)
  const url = buildOpenAIChatUrl(creds.baseUrl, creds.provider);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (creds.apiKey) {
    headers.Authorization = `Bearer ${creds.apiKey}`;
  }

  if (onPartial) {
    try {
      const sRes = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          temperature: 0.15,
          stream: true,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userPrompt },
          ],
        }),
        credentials: 'omit',
        signal,
      });
      if (sRes.ok && sRes.body) {
        let acc = '';
        await readSseStream(sRes, (dataStr) => {
          try {
            const parsed = JSON.parse(dataStr) as {
              choices?: Array<{ delta?: { content?: string } }>;
            };
            const delta = parsed.choices?.[0]?.delta?.content ?? '';
            if (delta) {
              acc += delta;
              onPartial(acc);
            }
          } catch {
            // ignore malformed SSE
          }
        });
        if (acc.trim()) return { text: acc.trim(), resolvedModel: model };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.15,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userPrompt },
      ],
    }),
    credentials: 'omit',
    signal,
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${AI_PROVIDER_CATALOG[creds.provider].name} lỗi (${res.status}): ${txt.slice(0, 220)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim() ?? '';
  return { text, resolvedModel: model };
}

async function executeWithFailover<T>(
  candidates: SyncedRuntimeKeyEntry[],
  run: (creds: SyncedRuntimeKeyEntry) => Promise<T>
): Promise<T> {
  if (candidates.length === 0) {
    throw new Error('Chưa có API Key khả dụng. Hãy mở Web NCH-AgentTranslate để đăng nhập và cấu hình API Key.');
  }
  let lastError: Error | null = null;
  for (let i = 0; i < candidates.length; i++) {
    try {
      return await run(candidates[i]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = err instanceof Error ? err : new Error(msg);
      const kind = classifyFailoverError(msg);
      if (kind && i + 1 < candidates.length) {
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new Error('Không thể kết nối tới API AI.');
}

async function callWhisperStt(params: {
  creds: SyncedRuntimeKeyEntry;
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
  form.append('file', new Blob([safeCopy], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', params.creds.sttModel || defaultModel);
  form.append('language', params.sourceLang);
  form.append('response_format', 'json');
  form.append('temperature', '0');

  const whisperPrompt = buildWhisperPrompt({
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });
  if (whisperPrompt) form.append('prompt', whisperPrompt);

  const headers: Record<string, string> = {};
  if (params.creds.apiKey) headers.Authorization = `Bearer ${params.creds.apiKey}`;

  const res = await fetch(sttUrl, {
    method: 'POST',
    headers,
    body: form,
    credentials: 'omit',
    signal: params.signal,
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${isGroq ? 'Groq Whisper' : 'OpenAI STT'} lỗi (${res.status}): ${txt.slice(0, 220)}`);
  }
  const data = (await res.json()) as { text?: string };
  return sanitizeVerbatimTranscript(data.text ?? '');
}

async function callGeminiAudioStt(params: {
  creds: SyncedRuntimeKeyEntry;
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
  const prompt = buildVerbatimTranscriptionPrompt(params.sourceLang, {
    hotwords: params.hotwords,
    recentContext: params.recentContext,
  });
  const generationConfig: Record<string, unknown> = { maxOutputTokens: 512 };
  if (!isGemini4TextModel(model)) generationConfig.temperature = 0;

  const res = await fetch(endpoint.url, {
    method: 'POST',
    headers: endpoint.headers,
    credentials: 'omit',
    signal: params.signal,
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: 'audio/wav', data: params.wavBase64 } },
          ],
        },
      ],
      generationConfig,
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gemini STT lỗi (${res.status}): ${txt.slice(0, 220)}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  return sanitizeVerbatimTranscript(raw);
}

async function callGeminiSinglePassAudio(params: {
  creds: SyncedRuntimeKeyEntry;
  wavBase64: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
  terms: GlossaryTerm[];
  signal?: AbortSignal;
}): Promise<{ sourceText: string; translatedText: string; resolvedModel: string }> {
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
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: 1024,
    responseMimeType: 'application/json',
  };
  if (!isGemini4TextModel(model)) generationConfig.temperature = 0.1;

  const res = await fetch(endpoint.url, {
    method: 'POST',
    headers: endpoint.headers,
    credentials: 'omit',
    signal: params.signal,
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: 'audio/wav', data: params.wavBase64 } },
          ],
        },
      ],
      generationConfig,
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gemini 1-lượt lỗi (${res.status}): ${txt.slice(0, 220)}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  const parsed = parseSinglePassBilingualResponse(raw);
  return {
    sourceText: sanitizeVerbatimTranscript(parsed.sourceText),
    translatedText: parsed.translatedText.trim(),
    resolvedModel: model,
  };
}

async function runHedgedStt<T>(params: {
  slowThresholdMs: number;
  primaryRun: (signal: AbortSignal) => Promise<T>;
  groqRun?: (signal: AbortSignal) => Promise<T>;
}): Promise<{ result: T; usedGroq: boolean }> {
  if (!params.groqRun) {
    const ctrl = new AbortController();
    return { result: await params.primaryRun(ctrl.signal), usedGroq: false };
  }
  const groqRun = params.groqRun;
  const primaryAbort = new AbortController();
  const groqAbort = new AbortController();

  return new Promise<{ result: T; usedGroq: boolean }>((resolve, reject) => {
    let settled = false;
    let groqLaunched = false;
    let primaryErr: unknown = null;
    let groqErr: unknown = null;
    let primaryDone = false;
    let groqDone = false;

    const timer = setTimeout(() => launchGroq(), Math.max(1500, params.slowThresholdMs));

    const finishSuccess = (result: T, usedGroq: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (usedGroq) primaryAbort.abort();
      else groqAbort.abort();
      resolve({ result, usedGroq });
    };

    const launchGroq = () => {
      if (settled || groqLaunched) return;
      groqLaunched = true;
      groqRun(groqAbort.signal).then(
        (res) => finishSuccess(res, true),
        (err) => {
          groqErr = err;
          groqDone = true;
          if (primaryDone && !settled) {
            settled = true;
            clearTimeout(timer);
            reject(primaryErr ?? groqErr);
          }
        }
      );
    };

    params.primaryRun(primaryAbort.signal).then(
      (res) => finishSuccess(res, false),
      (err) => {
        primaryErr = err;
        primaryDone = true;
        if (!groqLaunched) {
          clearTimeout(timer);
          launchGroq();
        } else if (groqDone && !settled) {
          settled = true;
          clearTimeout(timer);
          reject(primaryErr ?? groqErr);
        }
      }
    );
  });
}

/**
 * Translates medical text (used by Quick Selection Translate and Hybrid Audio Pipeline).
 * Supports both Internal NCH Server Mode (REST `/api/translate/text`) and Standalone Synced Mode (zero-CORS direct AI).
 */
export async function translateTextInExtension(params: {
  state: ExtensionSyncedState;
  text: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  recentContext?: RecentContextSegment[];
  onPartial?: (partialText: string) => void;
}): Promise<ExtensionTextTranslateResult> {
  const startedAt = Date.now();
  const cleanText = params.text.trim();
  if (!cleanText) {
    throw new Error('Không có nội dung cần dịch.');
  }
  if (!params.state.user || !params.state.authToken) {
    throw new Error(
      params.state.needsAdminSetup
        ? 'Hệ thống chưa Khởi tạo Quản trị lần đầu. Hãy mở trang Web NCH-AgentTranslate để hoàn tất thiết lập.'
        : 'Bạn chưa đăng nhập NCH-AgentTranslate. Hãy mở trang Web NCH-AgentTranslate để đăng nhập và đồng bộ.'
    );
  }

  // Path A: Internal Server Mode
  const serverBase = normalizeServerUrl(params.state.customServerUrl);
  if (params.state.runtimeMode === 'server' && serverBase) {
    const res = await fetch(`${serverBase}/api/translate/text`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.state.authToken}`,
      },
      credentials: 'omit',
      body: JSON.stringify({
        text: cleanText,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        hotwords: params.state.settings.sessionHotwords,
        recentContext: params.recentContext,
        qualityMode: params.state.settings.translationQualityMode,
      }),
    });
    if (!res.ok) {
      let msg = `Máy chủ nội bộ lỗi (${res.status})`;
      try {
        const d = (await res.json()) as { error?: string };
        if (d.error) msg = d.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const data = (await res.json()) as {
      translatedText: string;
      matchedTerms?: MatchedGlossaryTerm[];
      latencyMs?: number;
      provider?: AIProviderId;
    };
    const modelLabel =
      params.state.user.role === 'admin'
        ? resolveModelForQualityMode({
            provider: data.provider || params.state.settings.translationProvider,
            configuredModel:
              params.state.settings.providers?.[
                data.provider || params.state.settings.translationProvider
              ]?.model || '',
            baseUrl:
              params.state.settings.providers?.[
                data.provider || params.state.settings.translationProvider
              ]?.baseUrl,
            qualityMode: params.state.settings.translationQualityMode,
          })
        : 'Máy chủ NCH';
    return {
      translatedText: data.translatedText,
      matchedTerms: data.matchedTerms ?? [],
      latencyMs: data.latencyMs ?? Date.now() - startedAt,
      providerBadge: modelLabel,
    };
  }

  // Path B: Standalone Synced Mode (Direct AI via MV3 Service Worker -> ZERO CORS!)
  const { provider, candidates } = getEffectiveProviderAndCandidates(
    params.state,
    params.state.settings.translationProvider
  );
  if (candidates.length === 0) {
    throw new Error(
      `Chưa có API Key cho ${AI_PROVIDER_CATALOG[provider].name}. Hãy mở Web NCH-AgentTranslate → Cài đặt để thêm API Key.`
    );
  }

  const sys = buildMedicalSystemInstruction({
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.state.glossaryTerms,
    sourceText: cleanText,
    hotwords: params.state.settings.sessionHotwords,
    recentContext: params.recentContext,
  });
  const prompt = `Dịch chính xác nguyên nghĩa đoạn văn bản sau từ ${LANGUAGES[params.sourceLang].nameVi} sang ${LANGUAGES[params.targetLang].nameVi} (chỉ trả về bản dịch, giữ định dạng tự nhiên, không thêm lời giải thích):\n\n${cleanText}`;

  const result = await executeWithFailover(candidates, (creds) =>
    callExtensionDirectLlm({
      creds,
      systemInstruction: sys,
      userPrompt: prompt,
      qualityMode: params.state.settings.translationQualityMode,
      onPartial: params.onPartial,
    })
  );

  const matchedTerms = matchGlossaryTerms({
    sourceText: cleanText,
    translatedText: result.text,
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.state.glossaryTerms,
  });

  const providerBadge =
    params.state.user.role === 'admin' || provider !== 'custom'
      ? result.resolvedModel
      : 'AI Quản trị NCH';

  return {
    translatedText: result.text,
    matchedTerms,
    latencyMs: Date.now() - startedAt,
    providerBadge,
  };
}

/**
 * Unified Tab Audio Translation Pipeline (v1.8.0):
 * Encodes 16kHz PCM chunks collected by Smart Soft-Boundary VAD into WAV,
 * transcribes via Groq Whisper / Gemini / OpenAI (with hedged slow/error fallback to Groq Whisper),
 * and translates via KingOfAPI (Haiku 5.5 / Sonnet 5.5 / GPT 6.3 Astra) / Gemini / Claude / OpenAI / Grok
 * with Medical Glossary & Session Hotwords + SSE Streaming!
 */
export async function runExtensionAudioPipeline(params: {
  state: ExtensionSyncedState;
  pcmBase64Chunks: string[];
  sampleRate: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  recentContext?: RecentContextSegment[];
  onPartial?: (sourceText: string, translatedText: string) => void;
}): Promise<ExtensionAudioPipelineResult | null> {
  const startedAt = Date.now();
  const { wavBase64, wavBytes, rms } = encodePcm16Base64ToWav(
    params.pcmBase64Chunks,
    params.sampleRate
  );
  if (rms < 0.008) return null;

  if (!params.state.user || !params.state.authToken) {
    throw new Error('Bạn chưa đăng nhập NCH-AgentTranslate. Hãy mở trang Web để đăng nhập và đồng bộ.');
  }

  const s = params.state.settings;
  const groqCandidates = s.groqSttEnabled ? params.state.standaloneKeys?.groq ?? [] : [];
  const geminiAudioCandidates = (params.state.standaloneKeys?.gemini ?? []).filter(
    (c) =>
      c.apiKey &&
      resolveEffectiveApiFormat({
        provider: 'gemini',
        apiKey: c.apiKey,
        baseUrl: c.baseUrl,
        apiFormat: c.apiFormat,
      }) === 'gemini'
  );
  const openaiSttCandidates = (params.state.standaloneKeys?.openai ?? []).filter((c) => c.apiKey);

  let primaryStt: 'groq' | 'openai' | 'gemini' = 'gemini';
  let primarySttCandidates: SyncedRuntimeKeyEntry[] = [];

  if (s.sttProvider === 'groq' && s.groqSttEnabled && groqCandidates.length > 0) {
    primaryStt = 'groq';
    primarySttCandidates = groqCandidates;
  } else if (s.sttProvider === 'openai' && openaiSttCandidates.length > 0) {
    primaryStt = 'openai';
    primarySttCandidates = openaiSttCandidates;
  } else if (geminiAudioCandidates.length > 0) {
    primaryStt = 'gemini';
    primarySttCandidates = geminiAudioCandidates;
  } else if (s.groqSttEnabled && groqCandidates.length > 0) {
    primaryStt = 'groq';
    primarySttCandidates = groqCandidates;
  } else if (openaiSttCandidates.length > 0) {
    primaryStt = 'openai';
    primarySttCandidates = openaiSttCandidates;
  } else {
    throw new Error(
      'Chưa có API Key bộ nghe giọng nói (Groq Whisper, Google Gemini hoặc OpenAI). Hãy cấu hình trên Web NCH-AgentTranslate.'
    );
  }

  const { provider: transProvider, candidates: transCandidates } = getEffectiveProviderAndCandidates(
    params.state,
    s.translationProvider
  );
  if (transCandidates.length === 0) {
    throw new Error(
      `Chưa có API Key cho bộ dịch ${AI_PROVIDER_CATALOG[transProvider].name}. Hãy cấu hình trên Web NCH-AgentTranslate.`
    );
  }

  const canGroqFallback =
    s.groqSttEnabled &&
    s.groqSttAutoFallback &&
    primaryStt !== 'groq' &&
    groqCandidates.length > 0;

  // Fast Path: Single-Pass Gemini Audio (1 round-trip) when Gemini does both STT & Translation
  const canSinglePass =
    s.singlePassGeminiAudio &&
    primaryStt === 'gemini' &&
    transProvider === 'gemini' &&
    params.sourceLang !== params.targetLang;

  let sourceText = '';
  let translatedText = '';
  let sttUsed: 'groq' | 'gemini' | 'openai' = primaryStt;
  let usedGroqFallback = false;
  let providerBadge = '';

  if (canSinglePass) {
    const hedged = await runHedgedStt<{
      sourceText: string;
      translatedText?: string;
      modelBadge?: string;
    }>({
      slowThresholdMs: s.sttSlowThresholdMs,
      primaryRun: async (signal) => {
        const res = await executeWithFailover(primarySttCandidates, (creds) =>
          callGeminiSinglePassAudio({
            creds,
            wavBase64,
            sourceLang: params.sourceLang,
            targetLang: params.targetLang,
            hotwords: s.sessionHotwords,
            recentContext: params.recentContext,
            terms: params.state.glossaryTerms,
            signal,
          })
        );
        return {
          sourceText: res.sourceText,
          translatedText: res.translatedText,
          modelBadge: `${res.resolvedModel} (1-lượt)`,
        };
      },
      groqRun: canGroqFallback
        ? async (signal) => {
            const text = await executeWithFailover(groqCandidates, (creds) =>
              callWhisperStt({
                creds,
                wavBytes,
                sourceLang: params.sourceLang,
                hotwords: s.sessionHotwords,
                recentContext: params.recentContext,
                signal,
              })
            );
            return { sourceText: text };
          }
        : undefined,
    });

    sourceText = hedged.result.sourceText;
    if (hedged.usedGroq) {
      sttUsed = 'groq';
      usedGroqFallback = true;
    } else if (hedged.result.translatedText) {
      translatedText = hedged.result.translatedText;
      providerBadge = hedged.result.modelBadge || 'Gemini 1-lượt';
    }
  } else {
    const hedged = await runHedgedStt<string>({
      slowThresholdMs: s.sttSlowThresholdMs,
      primaryRun: (signal) =>
        executeWithFailover(primarySttCandidates, (creds) =>
          primaryStt === 'gemini'
            ? callGeminiAudioStt({
                creds,
                wavBase64,
                sourceLang: params.sourceLang,
                hotwords: s.sessionHotwords,
                recentContext: params.recentContext,
                signal,
              })
            : callWhisperStt({
                creds,
                wavBytes,
                sourceLang: params.sourceLang,
                hotwords: s.sessionHotwords,
                recentContext: params.recentContext,
                signal,
              })
        ),
      groqRun: canGroqFallback
        ? (signal) =>
            executeWithFailover(groqCandidates, (creds) =>
              callWhisperStt({
                creds,
                wavBytes,
                sourceLang: params.sourceLang,
                hotwords: s.sessionHotwords,
                recentContext: params.recentContext,
                signal,
              })
            )
        : undefined,
    });

    sourceText = hedged.result;
    if (hedged.usedGroq) {
      sttUsed = 'groq';
      usedGroqFallback = true;
    }
  }

  if (!sourceText.trim()) return null;

  if (!translatedText) {
    params.onPartial?.(sourceText, '...');
    if (params.sourceLang === params.targetLang) {
      translatedText = sourceText;
      providerBadge = sttUsed === 'groq' ? 'Groq Whisper' : sttUsed.toUpperCase();
    } else {
      const tr = await translateTextInExtension({
        state: params.state,
        text: sourceText,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        recentContext: params.recentContext,
        onPartial: params.onPartial
          ? (partial) => params.onPartial?.(sourceText, partial)
          : undefined,
      });
      translatedText = tr.translatedText;
      const sttLabel = sttUsed === 'groq' ? 'Groq' : sttUsed === 'openai' ? 'OpenAI' : 'Gemini';
      providerBadge = `${sttLabel} → ${tr.providerBadge}`;
    }
  }

  const matchedTerms = matchGlossaryTerms({
    sourceText,
    translatedText,
    sourceLang: params.sourceLang,
    targetLang: params.targetLang,
    terms: params.state.glossaryTerms,
  });

  return {
    sourceText,
    translatedText,
    matchedTerms,
    latencyMs: Date.now() - startedAt,
    providerBadge,
    sttUsed,
    usedGroqFallback,
  };
}
