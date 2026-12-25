import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_PROVIDER_CATALOG,
  buildMedicalSystemInstruction,
  buildOpenAIChatUrl,
  buildSinglePassAudioBilingualPrompt,
  buildVerbatimTranscriptionPrompt,
  buildWhisperPrompt,
  clampSttSlowThresholdMs,
  createVadUtteranceCollector,
  hasThirdPartyGatewayConfig,
  isOfficialAiProvider,
  isValidTranslationQualityMode,
  MAX_SESSION_HOTWORDS_LENGTH,
  parseSinglePassBilingualResponse,
  resolveModelForQualityMode,
  sanitizeSessionHotwords,
  SEED_GLOSSARY_TERMS,
  STT_SLOW_THRESHOLD_MS_DEFAULT,
  STT_SLOW_THRESHOLD_MS_MAX,
  STT_SLOW_THRESHOLD_MS_MIN,
  type GlossaryTerm,
} from './index.js';

const mockTerms: GlossaryTerm[] = SEED_GLOSSARY_TERMS.slice(0, 20).map((item, idx) => ({
  ...item,
  id: `seed-v17-${idx}`,
  createdAt: '2026-12-24T00:00:00Z',
  updatedAt: '2026-12-24T00:00:00Z',
}));

test('v1.7.0 Smart Soft-Boundary VAD splits cleanly on micro-pauses past 65% of maxUtteranceMs', () => {
  const emitted: Array<{ chunks: string[]; speechMs: number }> = [];
  const collector = createVadUtteranceCollector({
    silencePauseMs: 1100,
    maxUtteranceMs: 8000, // 65% soft window = 5200ms, softPauseMs = max(240, round(1100 * 0.3)) = 330ms
    minSpeechMs: 300,
    noiseSensitivity: 'normal',
    onUtteranceReady: (chunks, _peak, speechMs) => {
      emitted.push({ chunks, speechMs });
    },
  });

  // Push 5400ms of continuous speech (54 frames x 100ms) -> inside soft window (> 5200ms)
  for (let i = 0; i < 54; i++) {
    collector.pushFrame(`speech-${i}`, 0.08, 100);
  }
  assert.equal(emitted.length, 0, 'Should not emit while speaker is still speaking continuously');

  // Push 400ms natural breath micro-pause (4 frames x 100ms; well below 1100ms full silencePauseMs!)
  for (let i = 0; i < 4; i++) {
    collector.pushFrame(`pause-${i}`, 0.001, 100);
  }

  assert.equal(
    emitted.length,
    1,
    'Should emit early on 400ms micro-pause inside 65% soft window instead of waiting for 8000ms hard cap'
  );
  assert.equal(emitted[0].speechMs, 5400);
});

test('v1.7.0 Smart VAD retains ~260ms tail audio overlap when hard-cap splitting continuous speech', () => {
  const emitted: string[][] = [];
  const collector = createVadUtteranceCollector({
    silencePauseMs: 1200,
    maxUtteranceMs: 6000, // 60 frames x 100ms (minimum allowed cap is 6000ms)
    minSpeechMs: 300,
    noiseSensitivity: 'normal',
    onUtteranceReady: (chunks) => {
      emitted.push(chunks);
    },
  });

  // Push 60 frames x 100ms = 6000ms of non-stop speech -> triggers hard-cap split!
  for (let i = 0; i < 60; i++) {
    collector.pushFrame(`seg1-${i}`, 0.09, 100);
  }
  assert.equal(emitted.length, 1, 'First utterance should emit at 6000ms hard cap');
  assert.equal(emitted[0][emitted[0].length - 1], 'seg1-59');

  // Next spoken frames immediately continue: collector must prepend the ~260ms tail (3 x 100ms = 300ms: seg1-57, 58, 59)
  for (let i = 0; i < 6; i++) {
    collector.pushFrame(`seg2-${i}`, 0.09, 100);
  }
  collector.flushNow();

  assert.equal(emitted.length, 2, 'Second utterance should emit cleanly');
  assert.deepEqual(
    emitted[1].slice(0, 4),
    ['seg1-57', 'seg1-58', 'seg1-59', 'seg2-0'],
    'Hard-cap split must seed ~260ms tail overlap into preRoll so boundary syllables are not chopped'
  );
});

test('v1.7.0 resolveModelForQualityMode supports KingOfAPI Haiku/Sonnet/GPT-Astra, Ollama preservation, and official providers', () => {
  assert.equal(isValidTranslationQualityMode('fast'), true);
  assert.equal(isValidTranslationQualityMode('academic'), true);
  assert.equal(isValidTranslationQualityMode('executive'), true);
  assert.equal(isValidTranslationQualityMode('custom_model'), true);
  assert.equal(isValidTranslationQualityMode('turbo'), false);

  // KingOfAPI (custom provider with cloud URL)
  assert.equal(
    resolveModelForQualityMode({
      provider: 'custom',
      configuredModel: 'claude-haiku-5-5',
      baseUrl: 'https://api.kingofapi.store/v1',
      qualityMode: 'fast',
    }),
    'claude-haiku-5-5'
  );
  assert.equal(
    resolveModelForQualityMode({
      provider: 'custom',
      configuredModel: 'claude-haiku-5-5',
      baseUrl: 'https://api.kingofapi.store/v1',
      qualityMode: 'academic',
    }),
    'claude-sonnet-5-5'
  );
  assert.equal(
    resolveModelForQualityMode({
      provider: 'custom',
      configuredModel: 'claude-haiku-5-5',
      baseUrl: 'https://api.kingofapi.store/v1',
      qualityMode: 'executive',
    }),
    'gpt-6.3-astra'
  );
  assert.equal(
    resolveModelForQualityMode({
      provider: 'custom',
      configuredModel: 'gpt-6-luna',
      baseUrl: 'https://api.kingofapi.store/v1',
      qualityMode: 'custom_model',
    }),
    'gpt-6-luna'
  );

  // Local Ollama custom server must keep its local model untouched even on academic/executive presets
  assert.equal(
    resolveModelForQualityMode({
      provider: 'custom',
      configuredModel: 'qwen2.5:14b',
      baseUrl: 'http://localhost:11434/v1',
      qualityMode: 'academic',
    }),
    'qwen2.5:14b'
  );

  // Official providers
  assert.equal(
    resolveModelForQualityMode({
      provider: 'claude',
      configuredModel: 'claude-sonnet-4-6',
      qualityMode: 'fast',
    }),
    'claude-haiku-5-5'
  );
  assert.equal(
    resolveModelForQualityMode({
      provider: 'openai',
      configuredModel: 'gpt-4.1-mini',
      qualityMode: 'executive',
    }),
    'gpt-4.1'
  );
  assert.equal(
    resolveModelForQualityMode({
      provider: 'gemini',
      configuredModel: 'gemini-3.5-flash-lite',
      qualityMode: 'academic',
    }),
    'gemini-4-neon'
  );
});

test('v1.7.0 Groq official security boundaries, URL builder, slow threshold clamping, and hotword sanitization', () => {
  // Security: official Groq is allowed for all signed-in users, but custom baseUrl stays admin-only!
  assert.equal(isOfficialAiProvider('groq'), true);
  assert.equal(hasThirdPartyGatewayConfig({ provider: 'groq' }), false);
  assert.equal(
    hasThirdPartyGatewayConfig({ provider: 'groq', baseUrl: 'https://my-proxy.example.com/v1' }),
    true
  );
  assert.equal(hasThirdPartyGatewayConfig({ provider: 'custom' }), true);

  assert.equal(AI_PROVIDER_CATALOG.groq.supportsStt, true);
  assert.equal(AI_PROVIDER_CATALOG.groq.defaultSttModel, 'whisper-large-v3-turbo');
  assert.equal(AI_PROVIDER_CATALOG.custom.defaultTextModel, 'claude-haiku-5-5');
  assert.equal(
    buildOpenAIChatUrl(undefined, 'groq'),
    'https://api.groq.com/openai/v1/chat/completions'
  );

  assert.equal(clampSttSlowThresholdMs(undefined), STT_SLOW_THRESHOLD_MS_DEFAULT);
  assert.equal(clampSttSlowThresholdMs(500), STT_SLOW_THRESHOLD_MS_MIN);
  assert.equal(clampSttSlowThresholdMs(99999), STT_SLOW_THRESHOLD_MS_MAX);
  assert.equal(clampSttSlowThresholdMs(4200), 4200);

  const cleaned = sanitizeSessionHotwords('  Bệnh viện Nhi Trung ương,  \n  GS. Phong  ;  ECMO  ');
  assert.equal(cleaned, 'Bệnh viện Nhi Trung ương,\nGS. Phong ; ECMO');
  assert.equal(
    sanitizeSessionHotwords('a'.repeat(MAX_SESSION_HOTWORDS_LENGTH + 200)).length,
    MAX_SESSION_HOTWORDS_LENGTH
  );
});

test('v1.7.0 Rolling context, hotwords prompts, Whisper prompt, and Single-Pass bilingual JSON parser', () => {
  const hotwords = 'Bệnh viện Nhi Trung ương, Khoa Hồi sức tích cực, Bác sĩ Phong';
  const recentContext = [
    {
      sourceText: 'Xin chào quý vị đại biểu tại Bệnh viện Nhi Trung ương.',
      translatedText: 'Welcome esteemed delegates to the National Children\'s Hospital.',
    },
  ];

  const sttPrompt = buildVerbatimTranscriptionPrompt('vi', { hotwords, recentContext });
  assert.match(sttPrompt, /Bệnh viện Nhi Trung ương/);
  assert.match(sttPrompt, /Xin chào quý vị đại biểu/);
  assert.match(sttPrompt, /KHÔNG lặp lại/);

  const whisperPrompt = buildWhisperPrompt({ hotwords, recentContext });
  assert.ok(whisperPrompt.includes('Bệnh viện Nhi Trung ương'));
  assert.ok(whisperPrompt.length <= 420);

  const transPrompt = buildMedicalSystemInstruction({
    sourceLang: 'vi',
    targetLang: 'en',
    terms: mockTerms,
    hotwords,
    recentContext,
  });
  assert.match(transPrompt, /Bác sĩ Phong/);
  assert.match(transPrompt, /Welcome esteemed delegates/);
  assert.match(transPrompt, /từ lặp ngập ngừng|"ờ", "à"/i);

  const singlePassPrompt = buildSinglePassAudioBilingualPrompt({
    sourceLang: 'vi',
    targetLang: 'en',
    hotwords,
    recentContext,
  });
  assert.match(singlePassPrompt, /sourceText/);
  assert.match(singlePassPrompt, /translatedText/);
  assert.match(singlePassPrompt, /Bác sĩ Phong/);

  // JSON parsing: valid JSON, fenced JSON, silence JSON, malformed non-JSON safety rejection
  const ok1 = parseSinglePassBilingualResponse(
    '{"sourceText":"Hội thảo Y khoa toàn quốc","translatedText":"National Medical Conference"}'
  );
  assert.equal(ok1.sourceText, 'Hội thảo Y khoa toàn quốc');
  assert.equal(ok1.translatedText, 'National Medical Conference');

  const ok2 = parseSinglePassBilingualResponse(
    '```json\n{"sourceText": "Xin chào các bác sĩ", "translatedText": "Hello doctors"}\n```'
  );
  assert.equal(ok2.sourceText, 'Xin chào các bác sĩ');
  assert.equal(ok2.translatedText, 'Hello doctors');

  const silent = parseSinglePassBilingualResponse('{"sourceText":"[im lặng]","translatedText":""}');
  assert.equal(silent.sourceText, '');
  assert.equal(silent.translatedText, '');

  const malformed = parseSinglePassBilingualResponse('Sorry, I could not hear anything clearly.');
  assert.equal(malformed.sourceText, '');
  assert.equal(malformed.translatedText, '');
});
