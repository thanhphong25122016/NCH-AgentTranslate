import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inferSelectionLanguages,
  runExtensionAudioPipeline,
  translateTextInExtension,
} from './shared/aiPipeline';
import {
  buildOriginPermissionPattern,
  buildUiSyncedState,
  createDefaultSyncedState,
  encodePcm16Base64ToWav,
  EXTENSION_VERSION,
  isAllowedProxyUrl,
  isAuthorizedWebTabUrl,
  normalizeServerUrl,
  OVERLAY_FONT_MAX,
  OVERLAY_FONT_MIN,
  sanitizeExtensionSettingsPatch,
  sanitizeOverlayPreferences,
} from './shared/protocol';

test('v1.8.0 isAuthorizedWebTabUrl strictly scopes GitHub Pages path and custom internal server origin', () => {
  assert.equal(
    isAuthorizedWebTabUrl('https://thanhphong25122016.github.io/NCH-AgentTranslate/'),
    true
  );
  assert.equal(
    isAuthorizedWebTabUrl('https://thanhphong25122016.github.io/NCH-AgentTranslate/?presenter=1'),
    true
  );
  // Different repo on the same github.io domain must be rejected!
  assert.equal(
    isAuthorizedWebTabUrl('https://thanhphong25122016.github.io/some-other-repo/'),
    false
  );
  assert.equal(isAuthorizedWebTabUrl('https://evil.example.com/NCH-AgentTranslate/'), false);
  assert.equal(isAuthorizedWebTabUrl('file:///etc/passwd'), false);
  assert.equal(isAuthorizedWebTabUrl('chrome://extensions'), false);

  // Configured internal hospital server origin is authorized
  assert.equal(
    isAuthorizedWebTabUrl(
      'https://translate.benhviennhi.org.vn/cabin',
      'https://translate.benhviennhi.org.vn'
    ),
    true
  );
  assert.equal(
    isAuthorizedWebTabUrl('http://localhost:3080/', 'http://localhost:3080'),
    true
  );
});

test('v1.8.0 isAllowedProxyUrl enforces strict AI/server allowlist and blocks SSRF/unsafe schemes', () => {
  assert.equal(
    isAllowedProxyUrl('https://api.kingofapi.store/v1/chat/completions').allowed,
    true
  );
  assert.equal(
    isAllowedProxyUrl('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent')
      .allowed,
    true
  );
  assert.equal(
    isAllowedProxyUrl('https://api.groq.com/openai/v1/audio/transcriptions').allowed,
    true
  );
  assert.equal(isAllowedProxyUrl('https://api.anthropic.com/v1/messages').allowed, true);
  assert.equal(isAllowedProxyUrl('https://api.openai.com/v1/chat/completions').allowed, true);
  assert.equal(isAllowedProxyUrl('https://api.x.ai/v1/chat/completions').allowed, true);

  // Official hosts require HTTPS
  assert.equal(isAllowedProxyUrl('http://api.kingofapi.store/v1/chat/completions').allowed, false);

  // Unsafe schemes & metadata SSRF blocked
  assert.equal(isAllowedProxyUrl('file:///etc/hosts').allowed, false);
  assert.equal(isAllowedProxyUrl('chrome://settings').allowed, false);
  assert.equal(isAllowedProxyUrl('javascript:alert(1)').allowed, false);
  assert.equal(
    isAllowedProxyUrl('http://169.254.169.254/latest/meta-data/', {
      adminGatewayUrls: ['http://169.254.169.254'],
    }).allowed,
    false
  );

  // Unlisted external site blocked
  assert.equal(isAllowedProxyUrl('https://random-untrusted-site.example/api').allowed, false);

  // Configured internal server & admin gateway allowed
  assert.equal(
    isAllowedProxyUrl('https://translate.benhviennhi.org.vn/api/settings', {
      customServerUrl: 'https://translate.benhviennhi.org.vn',
    }).allowed,
    true
  );
  assert.equal(
    isAllowedProxyUrl('https://openrouter.ai/api/v1/chat/completions', {
      adminGatewayUrls: ['https://openrouter.ai/api/v1'],
    }).allowed,
    true
  );
  assert.equal(
    isAllowedProxyUrl('https://openrouter.ai/api/v1/chat/completions', {
      adminGatewayUrls: ['https://openrouter.ai/api/v1'],
      allowAdminGateways: false,
    }).allowed,
    false
  );
});

test('v1.8.0 buildUiSyncedState enforces RBAC and never leaks raw API keys or admin gateway details to non-admins', () => {
  const base = createDefaultSyncedState();
  base.authToken = 'tok-secret-123';
  base.settings.providers.custom = {
    provider: 'custom',
    hasServerKey: true,
    effectiveSource: 'admin',
    model: 'claude-haiku-5-5',
    baseUrl: 'https://api.kingofapi.store',
    maskedKey: 'sk-ab••••••9999',
  };
  base.standaloneKeys = {
    custom: [
      {
        provider: 'custom',
        apiKey: 'sk-super-secret-admin-key',
        model: 'claude-haiku-5-5',
        baseUrl: 'https://api.kingofapi.store',
        keyScope: 'admin',
      },
    ],
    groq: [
      {
        provider: 'groq',
        apiKey: 'gsk_secret_groq_key',
        model: 'llama-3.3-70b-versatile',
        sttModel: 'whisper-large-v3-turbo',
        keyScope: 'admin',
      },
    ],
  };

  // Non-admin (viewer): must NOT see raw secrets, custom baseUrl, maskedKey, or 'custom' provider id
  const viewerUser = {
    id: 'u-viewer',
    username: 'bacsi_nhi',
    displayName: 'BS. Nguyễn An',
    role: 'viewer' as const,
    isActive: true,
    mustChangePassword: false,
    createdAt: new Date().toISOString(),
  };
  base.user = viewerUser;
  const viewerUi = buildUiSyncedState(base);
  const viewerJson = JSON.stringify(viewerUi);
  assert.equal(viewerJson.includes('sk-super-secret-admin-key'), false);
  assert.equal(viewerJson.includes('gsk_secret_groq_key'), false);
  assert.equal(viewerJson.includes('kingofapi.store'), false);
  assert.equal(viewerUi.settings.providers.custom.baseUrl, undefined);
  assert.equal(viewerUi.settings.providers.custom.maskedKey, undefined);
  assert.equal(viewerUi.configuredProviders.includes('custom'), false);
  assert.equal(viewerUi.usingAdminDefaultPool, true);
  assert.equal(viewerUi.hasGroqKey, true);

  // Admin: retains safe metadata (baseUrl, custom listed) while raw apiKey is still excluded from UI object
  base.user = { ...viewerUser, role: 'admin' };
  const adminUi = buildUiSyncedState(base);
  assert.equal(JSON.stringify(adminUi).includes('sk-super-secret-admin-key'), false);
  assert.equal(adminUi.settings.providers.custom.baseUrl, 'https://api.kingofapi.store');
  assert.equal(adminUi.configuredProviders.includes('custom'), true);
});

test('v1.8.0 sanitizeExtensionSettingsPatch & sanitizeOverlayPreferences clamp values and strip forbidden fields', () => {
  const patch = sanitizeExtensionSettingsPatch(
    {
      translationQualityMode: 'executive',
      groqSttEnabled: true,
      sttSlowThresholdMs: 999999,
      speechPacePreset: 'fast',
      noiseSensitivity: 'noisy',
      sessionHotwords: '  Bệnh viện Nhi Trung ương\u0007\nECMO  ',
      // Forbidden fields that must be ignored
      baseUrl: 'https://evil.example.com',
      apiFormat: 'openai',
      providers: { custom: { baseUrl: 'https://evil.example.com' } },
    },
    'viewer'
  );

  assert.equal(patch.translationQualityMode, 'executive');
  assert.equal(patch.groqSttEnabled, true);
  assert.equal(patch.sttSlowThresholdMs, 10000);
  assert.equal(patch.speechPacePreset, 'fast');
  assert.equal(patch.noiseSensitivity, 'noisy');
  assert.equal(patch.sessionHotwords, 'Bệnh viện Nhi Trung ương\nECMO');
  assert.equal('baseUrl' in patch, false);
  assert.equal('apiFormat' in patch, false);
  assert.equal('providers' in patch, false);

  const prefs = sanitizeOverlayPreferences({
    fontSizePx: 200,
    opacity: 0.1,
    offsetX: -9999,
    offsetY: 5000,
    bilingual: false,
  });
  assert.equal(prefs.fontSizePx, OVERLAY_FONT_MAX);
  assert.equal(prefs.opacity, 0.55);
  assert.equal(prefs.offsetX, -1200);
  assert.equal(prefs.offsetY, 800);
  assert.equal(prefs.bilingual, false);

  const minPrefs = sanitizeOverlayPreferences({ fontSizePx: 2 });
  assert.equal(minPrefs.fontSizePx, OVERLAY_FONT_MIN);
});

test('v1.8.0 normalizeServerUrl, buildOriginPermissionPattern, and inferSelectionLanguages', () => {
  assert.equal(
    normalizeServerUrl('translate.benhviennhi.org.vn/'),
    'https://translate.benhviennhi.org.vn'
  );
  assert.equal(normalizeServerUrl('localhost:3080/'), 'http://localhost:3080');
  assert.equal(
    buildOriginPermissionPattern('https://translate.benhviennhi.org.vn/app'),
    'https://translate.benhviennhi.org.vn/*'
  );

  assert.deepEqual(inferSelectionLanguages('Tetralogy of Fallot in PICU', 'en', 'vi'), {
    sourceLang: 'en',
    targetLang: 'vi',
  });
  assert.deepEqual(
    inferSelectionLanguages('Bệnh nhi mắc tứ chứng Fallot cần hỗ trợ ECMO', 'en', 'vi'),
    {
      sourceLang: 'vi',
      targetLang: 'en',
    }
  );
  assert.deepEqual(inferSelectionLanguages('小児集中治療室のファロー四徴症', 'en', 'vi'), {
    sourceLang: 'ja',
    targetLang: 'vi',
  });
  assert.deepEqual(inferSelectionLanguages('法洛四联症患儿需要体外膜肺氧合', 'en', 'vi'), {
    sourceLang: 'zh',
    targetLang: 'vi',
  });
});

test('v1.8.0 encodePcm16Base64ToWav produces valid RIFF WAVE header and computes RMS loudness', () => {
  const sampleCount = 1600; // 100ms @ 16kHz
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16000) * 16384);
  }
  const b64 = Buffer.from(pcm.buffer).toString('base64');
  const { wavBytes, wavBase64, rms } = encodePcm16Base64ToWav([b64], 16000);

  assert.equal(Buffer.from(wavBytes.slice(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(wavBytes.slice(8, 12)).toString('ascii'), 'WAVE');
  assert.equal(wavBytes.length, 44 + sampleCount * 2);
  assert.ok(wavBase64.length > 100);
  assert.ok(rms > 0.3 && rms < 0.4, `Expected sine wave RMS ~0.35, got ${rms}`);
});

test('v1.8.0 translateTextInExtension enforces auth, applies medical glossary, KingOfAPI quality modes, and server mode', async () => {
  const state = createDefaultSyncedState();

  // 1. Unauthenticated guests are blocked (preserves First-Run Admin Setup / auth)
  await assert.rejects(
    () =>
      translateTextInExtension({
        state,
        text: 'Tetralogy of Fallot',
        sourceLang: 'en',
        targetLang: 'vi',
      }),
    /chưa đăng nhập|Khởi tạo Quản trị/i
  );

  // 2. Standalone mode with KingOfAPI (claude-sonnet-5-5 for academic mode)
  state.user = {
    id: 'u-admin',
    username: 'admin',
    displayName: 'Admin NCH',
    role: 'admin',
    isActive: true,
    mustChangePassword: false,
    createdAt: new Date().toISOString(),
  };
  state.authToken = 'local-tok';
  state.runtimeMode = 'standalone';
  state.settings.translationProvider = 'custom';
  state.settings.translationQualityMode = 'academic';
  state.settings.sessionHotwords = 'Bệnh viện Nhi Trung ương';
  state.standaloneKeys = {
    custom: [
      {
        provider: 'custom',
        apiKey: 'sk-test-king',
        model: 'claude-haiku-5-5',
        baseUrl: 'https://api.kingofapi.store',
        apiFormat: 'openai',
        keyScope: 'admin',
      },
    ],
  };

  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};
  let capturedCredentials: RequestCredentials | undefined;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedCredentials = init?.credentials;
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                'Bệnh nhi mắc Tứ chứng Fallot cần hỗ trợ ECMO tại Bệnh viện Nhi Trung ương.',
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const res = await translateTextInExtension({
      state,
      text: 'Infant with Tetralogy of Fallot requiring ECMO.',
      sourceLang: 'en',
      targetLang: 'vi',
    });

    assert.equal(capturedUrl, 'https://api.kingofapi.store/v1/chat/completions');
    assert.equal(capturedCredentials, 'omit');
    assert.equal(capturedBody.model, 'claude-sonnet-5-5');
    assert.match(res.translatedText, /Tứ chứng Fallot/);
    assert.ok(res.matchedTerms.length >= 1);
    assert.equal(res.providerBadge, 'claude-sonnet-5-5');

    // 3. Internal Server mode calls POST /api/translate/text with Bearer token
    state.runtimeMode = 'server';
    state.customServerUrl = 'https://translate.benhviennhi.org.vn';
    let serverAuthHeader = '';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      const hdrs = init?.headers as Record<string, string>;
      serverAuthHeader = hdrs?.Authorization || '';
      return new Response(
        JSON.stringify({
          translatedText: 'Bản dịch từ máy chủ nội bộ.',
          matchedTerms: [],
          latencyMs: 120,
          provider: 'custom',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const srvRes = await translateTextInExtension({
      state,
      text: 'Pediatric ICU',
      sourceLang: 'en',
      targetLang: 'vi',
    });
    assert.equal(capturedUrl, 'https://translate.benhviennhi.org.vn/api/translate/text');
    assert.equal(serverAuthHeader, 'Bearer local-tok');
    assert.equal(srvRes.translatedText, 'Bản dịch từ máy chủ nội bộ.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v1.8.0 runExtensionAudioPipeline runs Groq Whisper -> KingOfAPI Haiku 5.5 hybrid pipeline', async () => {
  const state = createDefaultSyncedState();
  state.user = {
    id: 'u-admin',
    username: 'admin',
    displayName: 'Admin',
    role: 'admin',
    isActive: true,
    mustChangePassword: false,
    createdAt: new Date().toISOString(),
  };
  state.authToken = 'tok-1';
  state.runtimeMode = 'standalone';
  state.settings.sttProvider = 'groq';
  state.settings.groqSttEnabled = true;
  state.settings.translationProvider = 'custom';
  state.settings.translationQualityMode = 'fast';
  state.standaloneKeys = {
    groq: [
      {
        provider: 'groq',
        apiKey: 'gsk_test_123',
        model: 'llama-3.3-70b-versatile',
        sttModel: 'whisper-large-v3-turbo',
        keyScope: 'admin',
      },
    ],
    custom: [
      {
        provider: 'custom',
        apiKey: 'sk-king-123',
        model: 'claude-haiku-5-5',
        baseUrl: 'https://api.kingofapi.store',
        apiFormat: 'openai',
        keyScope: 'admin',
      },
    ],
  };

  // Silent PCM should be filtered cleanly (returns null)
  const silentPcm = Buffer.from(new Int16Array(1600).buffer).toString('base64');
  const silentRes = await runExtensionAudioPipeline({
    state,
    pcmBase64Chunks: [silentPcm],
    sampleRate: 16000,
    sourceLang: 'en',
    targetLang: 'vi',
  });
  assert.equal(silentRes, null);

  // Voiced PCM should call Groq Whisper then KingOfAPI Haiku 5.5
  const voiced = new Int16Array(3200);
  for (let i = 0; i < voiced.length; i++) {
    voiced[i] = Math.round(Math.sin((2 * Math.PI * 300 * i) / 16000) * 12000);
  }
  const voicedB64 = Buffer.from(voiced.buffer).toString('base64');

  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calledUrls.push(url);
    if (url.includes('/audio/transcriptions')) {
      return new Response(JSON.stringify({ text: 'We started ECMO in the PICU.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'Chúng tôi đã khởi động ECMO tại khoa Hồi sức tích cực Nhi.' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const res = await runExtensionAudioPipeline({
      state,
      pcmBase64Chunks: [voicedB64],
      sampleRate: 16000,
      sourceLang: 'en',
      targetLang: 'vi',
    });
    assert.ok(res);
    assert.equal(res.sttUsed, 'groq');
    assert.equal(res.sourceText, 'We started ECMO in the PICU.');
    assert.match(res.translatedText, /ECMO/);
    assert.equal(res.providerBadge, 'Groq → claude-haiku-5-5');
    assert.equal(calledUrls.length, 2);
    assert.match(calledUrls[0], /api\.groq\.com\/openai\/v1\/audio\/transcriptions/);
    assert.match(calledUrls[1], /api\.kingofapi\.store\/v1\/chat\/completions/);
    assert.equal(EXTENSION_VERSION, '1.8.0');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v1.8.0 SSE streaming partial translation updates work with KingOfAPI GPT 6.3 Astra executive mode', async () => {
  const state = createDefaultSyncedState();
  state.user = {
    id: 'u-admin',
    username: 'admin',
    displayName: 'Admin',
    role: 'admin',
    isActive: true,
    mustChangePassword: false,
    createdAt: new Date().toISOString(),
  };
  state.authToken = 'tok-sse';
  state.runtimeMode = 'standalone';
  state.settings.translationProvider = 'custom';
  state.settings.translationQualityMode = 'executive';
  state.standaloneKeys = {
    custom: [
      {
        provider: 'custom',
        apiKey: 'sk-king-sse',
        model: 'claude-haiku-5-5',
        baseUrl: 'https://api.kingofapi.store',
        apiFormat: 'openai',
        keyScope: 'admin',
      },
    ],
  };

  const originalFetch = globalThis.fetch;
  const partials: string[] = [];
  let requestedModel = '';

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as { model?: string; stream?: boolean };
    requestedModel = body.model || '';
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"Kính thưa "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"quý vị đại biểu."}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    return new Response(ssePayload, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }) as typeof fetch;

  try {
    const res = await translateTextInExtension({
      state,
      text: 'Distinguished delegates.',
      sourceLang: 'en',
      targetLang: 'vi',
      onPartial: (p) => partials.push(p),
    });
    assert.equal(requestedModel, 'gpt-6.3-astra');
    assert.deepEqual(partials, ['Kính thưa ', 'Kính thưa quý vị đại biểu.']);
    assert.equal(res.translatedText, 'Kính thưa quý vị đại biểu.');
    assert.equal(res.providerBadge, 'gpt-6.3-astra');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
