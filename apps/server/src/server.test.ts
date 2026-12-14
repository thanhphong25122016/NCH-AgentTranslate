import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppServer } from './index.js';
import { DEFAULT_ADMIN_PASSWORD, DEFAULT_ADMIN_USERNAME } from './db.js';
import {
  buildDocxExport,
  buildGlossaryExcelBuffer,
  buildGlossaryTemplateBuffer,
  buildSrtExport,
  parseGlossarySpreadsheet,
} from './exporters.js';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  maskSecret,
  verifyPassword,
} from './crypto.js';

test('AES-256-GCM secret vault and scrypt password hashing work properly', () => {
  const key = crypto.randomBytes(32);
  const raw = 'AIzaSyTestSecretKey1234567890';
  const encrypted = encryptSecret(raw, key);
  assert.notEqual(encrypted, raw);
  assert.equal(decryptSecret(encrypted, key), raw);
  assert.match(maskSecret(raw), /^AIzaS•+7890$/);

  const pwHash = hashPassword('MySecurePass@2026');
  assert.ok(pwHash.startsWith('scrypt:'));
  assert.equal(verifyPassword('MySecurePass@2026', pwHash), true);
  assert.equal(verifyPassword('WrongPass', pwHash), false);
});

test('Excel glossary template and export round-trip cleanly', () => {
  const templateBuf = buildGlossaryTemplateBuffer();
  const parsed = parseGlossarySpreadsheet(templateBuf, 'en');
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].language, 'en');
  assert.equal(parsed[0].sourceTerm, 'Tetralogy of Fallot');
  assert.equal(parsed[2].language, 'zh');
  assert.equal(parsed[3].language, 'ja');

  const reExport = buildGlossaryExcelBuffer(
    parsed.map((p, idx) => ({
      ...p,
      id: `id-${idx}`,
      categoryId: 'cat-1',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    }))
  );
  const reparsed = parseGlossarySpreadsheet(reExport, 'en');
  assert.equal(reparsed.length, 4);
});

test('RBAC: Admin login, Editor role grant, protected Glossary edits, and Contribution approval workflow', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-rbac-'));
  const { app, db } = await createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'test.db'),
    masterKey: crypto.randomBytes(32),
    webDistDir: path.join(tmpDir, 'nonexistent'),
  });

  try {
    const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(healthRes.statusCode, 200);
    assert.equal(healthRes.json().status, 'ok');

    // Verify pediatric categories and 150+ terms seeded automatically
    const catRes = await app.inject({ method: 'GET', url: '/api/glossary/categories' });
    const cats = catRes.json();
    assert.equal(cats.length, 4);

    const termsRes = await app.inject({ method: 'GET', url: '/api/glossary/terms' });
    const terms = termsRes.json();
    assert.ok(terms.length >= 150, `Expected >= 150 pediatric terms, got ${terms.length}`);

    // Unauthenticated guest cannot directly create glossary terms or overwrite server API keys
    const guestTermRes = await app.inject({
      method: 'POST',
      url: '/api/glossary/terms',
      payload: {
        categoryId: 'cat-picu-nicu',
        language: 'en',
        sourceTerm: 'Unauthorized Term',
        vietnameseTerm: 'Thuật ngữ trái phép',
      },
    });
    assert.equal(guestTermRes.statusCode, 401);

    const guestKeyRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { providerUpdates: { gemini: { apiKey: 'AIzaGuestAttempt' } } },
    });
    assert.equal(guestKeyRes.statusCode, 401);

    // 1. Default Admin logs in and changes password
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        username: DEFAULT_ADMIN_USERNAME,
        password: DEFAULT_ADMIN_PASSWORD,
      },
    });
    assert.equal(loginRes.statusCode, 200);
    const adminAuth = loginRes.json();
    assert.equal(adminAuth.user.role, 'admin');
    assert.equal(adminAuth.user.mustChangePassword, true);
    const adminHeaders = { authorization: `Bearer ${adminAuth.token}` };

    const changePwRes = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: adminHeaders,
      payload: {
        currentPassword: DEFAULT_ADMIN_PASSWORD,
        newPassword: 'NewHospitalAdmin#2026',
      },
    });
    assert.equal(changePwRes.statusCode, 200);

    // Admin saves encrypted server API keys
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: adminHeaders,
      payload: {
        translationProvider: 'claude',
        providerUpdates: {
          gemini: { apiKey: 'AIzaSyDemoKeyForTest9999' },
          claude: { apiKey: 'sk-ant-demo-key-8888' },
        },
      },
    });
    assert.equal(putRes.statusCode, 200);
    const updatedSettings = putRes.json();
    assert.equal(updatedSettings.translationProvider, 'claude');
    assert.equal(updatedSettings.providers.gemini.hasServerKey, true);
    assert.match(updatedSettings.providers.gemini.maskedKey, /9999$/);
    assert.equal(updatedSettings.providers.claude.hasServerKey, true);

    // 2. Admin creates a doctor account as viewer first
    const createUserRes = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: adminHeaders,
      payload: {
        username: 'bs.lan',
        displayName: 'BS. Nguyễn Thị Lan',
        department: 'Khoa Hồi sức Nhi',
        role: 'viewer',
        password: 'DoctorPassword123',
      },
    });
    assert.equal(createUserRes.statusCode, 200);
    const createdDoctor = createUserRes.json();
    assert.equal(createdDoctor.role, 'viewer');

    // Doctor logs in as viewer -> blocked (403) from direct edit, CAN propose a contribution
    const docLoginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bs.lan', password: 'DoctorPassword123' },
    });
    const docHeaders = { authorization: `Bearer ${docLoginRes.json().token}` };

    const viewerDirectRes = await app.inject({
      method: 'POST',
      url: '/api/glossary/terms',
      headers: docHeaders,
      payload: {
        categoryId: 'cat-picu-nicu',
        language: 'en',
        sourceTerm: 'High-frequency oscillatory ventilation',
        vietnameseTerm: 'Thông khí dao động tần số cao (HFOV)',
      },
    });
    assert.equal(viewerDirectRes.statusCode, 403);

    const proposeRes = await app.inject({
      method: 'POST',
      url: '/api/glossary/contributions',
      headers: docHeaders,
      payload: {
        categoryId: 'cat-picu-nicu',
        language: 'en',
        sourceTerm: 'High-frequency oscillatory ventilation',
        vietnameseTerm: 'Thông khí dao động tần số cao (HFOV)',
        abbreviation: 'HFOV',
        notes: 'Chiến lược thông khí bảo vệ phổi trong ARDS nhi nặng',
      },
    });
    assert.equal(proposeRes.statusCode, 200);
    const proposal = proposeRes.json();
    assert.equal(proposal.status, 'pending');
    assert.equal(proposal.submittedByName, 'BS. Nguyễn Thị Lan');

    // 3. Admin grants Editor role to BS. Lan
    const grantEditorRes = await app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${createdDoctor.id}`,
      headers: adminHeaders,
      payload: { role: 'editor' },
    });
    assert.equal(grantEditorRes.statusCode, 200);
    assert.equal(grantEditorRes.json().role, 'editor');

    // Now BS. Lan (as Editor) CAN directly add glossary terms & approve contributions,
    // but CANNOT access Admin user management (403)
    const editorAdminAttempt = await app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: docHeaders,
    });
    assert.equal(editorAdminAttempt.statusCode, 403);

    const editorAddRes = await app.inject({
      method: 'POST',
      url: '/api/glossary/terms',
      headers: docHeaders,
      payload: {
        categoryId: 'cat-ped-cardio',
        language: 'en',
        sourceTerm: 'Blalock-Taussig shunt',
        vietnameseTerm: 'Cầu nối chủ phổi Blalock-Taussig (BT shunt)',
        abbreviation: 'BT shunt',
      },
    });
    assert.equal(editorAddRes.statusCode, 200);
    assert.equal(editorAddRes.json().contributedByName, 'BS. Nguyễn Thị Lan');

    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/glossary/contributions/${proposal.id}/approve`,
      headers: docHeaders,
      payload: { reviewNote: 'Chuẩn thuật ngữ PICU' },
    });
    assert.equal(approveRes.statusCode, 200);
    assert.equal(approveRes.json().contribution.status, 'approved');
    assert.equal(approveRes.json().term.sourceTerm, 'High-frequency oscillatory ventilation');

    // Verify DOCX & SRT export from stored conference session
    const session = db.createSession({
      title: 'Hội nghị Nhi khoa Quốc tế 2026',
      mode: 'cabin',
      sourceLang: 'en',
      targetLang: 'vi',
      provider: 'gemini',
      engineMode: 'live_direct',
      activeCategoryIds: ['cat-picu-nicu', 'cat-ped-cardio'],
    });

    db.addSegment({
      id: crypto.randomUUID(),
      sessionId: session.id,
      sequence: 1,
      timestampMs: Date.now(),
      sourceLang: 'en',
      targetLang: 'vi',
      sourceText: 'The infant with Tetralogy of Fallot received ECMO support.',
      translatedText: 'Trẻ mắc Tứ chứng Fallot đã được hỗ trợ ECMO.',
      isFinal: true,
      providerUsed: 'gemini',
      latencyMs: 920,
      matchedTerms: [
        {
          termId: 't1',
          sourceTerm: 'Tetralogy of Fallot',
          vietnameseTerm: 'Tứ chứng Fallot',
          language: 'en',
        },
      ],
    });

    const found = db.getSession(session.id)!;
    const docxBuf = await buildDocxExport(found.session, found.segments);
    assert.ok(docxBuf.length > 1000);
    assert.equal(docxBuf.subarray(0, 2).toString('ascii'), 'PK');

    const srt = buildSrtExport(found.segments);
    assert.match(srt, /Tứ chứng Fallot/);

    const exportRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/export/docx`,
    });
    assert.equal(exportRes.statusCode, 200);
    assert.match(String(exportRes.headers['content-type']), /wordprocessingml\.document/);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2-Tier API Key Pools: strict guest lock, hidden Admin keys for users, personal user pool priority, and automatic quota failover', async () => {
  const { executeWithKeyPoolFailover } = await import('./ai/textProviders.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-keypool-'));
  const { app, db } = await createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'keypool.db'),
    masterKey: crypto.randomBytes(32),
    webDistDir: path.join(tmpDir, 'nonexistent'),
  });

  try {
    // 1. Admin logs in and adds TWO Admin Default Gemini keys
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: DEFAULT_ADMIN_USERNAME, password: DEFAULT_ADMIN_PASSWORD },
    });
    assert.equal(adminLogin.statusCode, 200);
    const adminHeaders = { authorization: `Bearer ${adminLogin.json().token}` };

    const addAdmin1 = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: adminHeaders,
      payload: {
        scope: 'admin',
        provider: 'gemini',
        label: 'Gemini Quản trị Chính',
        apiKey: 'AIzaAdminKeyPrimary1111',
      },
    });
    assert.equal(addAdmin1.statusCode, 200);
    const adminKey1 = addAdmin1.json();

    const addAdmin2 = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: adminHeaders,
      payload: {
        scope: 'admin',
        provider: 'gemini',
        label: 'Gemini Quản trị Dự phòng',
        apiKey: 'AIzaAdminKeyBackup2222',
      },
    });
    assert.equal(addAdmin2.statusCode, 200);

    // 2. Unauthenticated guest is strictly blocked from using Admin keys or adding User keys
    const guestListKeys = await app.inject({ method: 'GET', url: '/api/api-keys' });
    assert.equal(guestListKeys.statusCode, 401);

    const guestAddUserKey = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      payload: { scope: 'user', provider: 'gemini', apiKey: 'AIzaGuestShouldFail' },
    });
    assert.equal(guestAddUserKey.statusCode, 401);

    const guestTranslate = await app.inject({
      method: 'POST',
      url: '/api/translate/text',
      payload: { text: 'Hello', sourceLang: 'en', targetLang: 'vi', provider: 'gemini' },
    });
    assert.equal(guestTranslate.statusCode, 401);

    const guestSettings = await app.inject({ method: 'GET', url: '/api/settings' });
    assert.equal(guestSettings.statusCode, 200);
    assert.equal(guestSettings.json().providers.gemini.hasServerKey, false);
    assert.equal(guestSettings.json().providers.gemini.maskedKey, undefined);

    // 3. Admin creates a regular doctor user ("bs.minh") and a second user ("bs.hoa")
    const createMinh = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: adminHeaders,
      payload: {
        username: 'bs.minh',
        displayName: 'BS. Trần Minh',
        role: 'viewer',
        password: 'MinhPassword123',
      },
    });
    assert.equal(createMinh.statusCode, 200);

    const createHoa = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: adminHeaders,
      payload: {
        username: 'bs.hoa',
        displayName: 'BS. Lê Hoa',
        role: 'viewer',
        password: 'HoaPassword123',
      },
    });
    assert.equal(createHoa.statusCode, 200);

    const minhLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bs.minh', password: 'MinhPassword123' },
    });
    const minhToken = minhLogin.json().token as string;
    const minhHeaders = { authorization: `Bearer ${minhToken}` };
    const minhUser = db.getUserByToken(minhToken)!;

    const hoaLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bs.hoa', password: 'HoaPassword123' },
    });
    const hoaHeaders = { authorization: `Bearer ${hoaLogin.json().token}` };

    // 4. Logged-in user defaults to Admin keys WITHOUT ever seeing Admin key strings!
    const minhPool1 = await app.inject({ method: 'GET', url: '/api/api-keys', headers: minhHeaders });
    assert.equal(minhPool1.statusCode, 200);
    const pool1 = minhPool1.json();
    assert.equal(pool1.adminKeys.length, 0, 'Regular user must NEVER receive adminKeys array');
    assert.equal(pool1.adminProviderCounts.gemini.total, 2);
    assert.equal(pool1.effectiveSourceByProvider.gemini, 'admin');

    const minhSettings = await app.inject({ method: 'GET', url: '/api/settings', headers: minhHeaders });
    assert.equal(minhSettings.json().providers.gemini.hasServerKey, true);
    assert.equal(minhSettings.json().providers.gemini.maskedKey, undefined);

    // Regular user cannot add/modify/delete/test Admin keys (403)
    const userAddAdminAttempt = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: minhHeaders,
      payload: { scope: 'admin', provider: 'gemini', apiKey: 'AIzaUnauthorizedAdmin' },
    });
    assert.equal(userAddAdminAttempt.statusCode, 403);

    const userDeleteAdminAttempt = await app.inject({
      method: 'DELETE',
      url: `/api/api-keys/${adminKey1.id}`,
      headers: minhHeaders,
    });
    assert.equal(userDeleteAdminAttempt.statusCode, 403);

    // Backend resolution defaults to Admin pool for BS. Minh
    const defaultCandidates = db.getDecryptedKeyCandidates('gemini', minhUser);
    assert.equal(defaultCandidates.length, 2);
    assert.equal(defaultCandidates[0].scope, 'admin');
    assert.equal(defaultCandidates[0].apiKey, 'AIzaAdminKeyPrimary1111');

    // 5. User adds TWO personal supplementary Gemini keys -> prioritized over Admin pool
    const addUser1 = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: minhHeaders,
      payload: {
        scope: 'user',
        provider: 'gemini',
        label: 'Key cá nhân #1',
        apiKey: 'AIzaUserMinhKey1111',
      },
    });
    assert.equal(addUser1.statusCode, 200);
    const userKey1 = addUser1.json();

    const addUser2 = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: minhHeaders,
      payload: {
        scope: 'user',
        provider: 'gemini',
        label: 'Key cá nhân #2',
        apiKey: 'AIzaUserMinhKey2222',
      },
    });
    assert.equal(addUser2.statusCode, 200);

    // Another user (BS. Hoa) cannot see or delete BS. Minh's personal keys
    const hoaDeleteMinhKey = await app.inject({
      method: 'DELETE',
      url: `/api/api-keys/${userKey1.id}`,
      headers: hoaHeaders,
    });
    assert.equal(hoaDeleteMinhKey.statusCode, 403);

    // Priority order for BS. Minh: [User #1, User #2, Admin #1, Admin #2]
    const fullCandidates = db.getDecryptedKeyCandidates('gemini', minhUser);
    assert.deepEqual(
      fullCandidates.map((c) => c.apiKey),
      [
        'AIzaUserMinhKey1111',
        'AIzaUserMinhKey2222',
        'AIzaAdminKeyPrimary1111',
        'AIzaAdminKeyBackup2222',
      ]
    );

    // 6. Automatic Quota Failover: User #1 hits 429 -> seamlessly rotates to User #2!
    const exec1 = await executeWithKeyPoolFailover({
      candidates: fullCandidates.map((c) => ({
        provider: 'gemini',
        apiKey: c.apiKey,
        model: c.model,
        keyId: c.id,
        keyScope: c.scope,
        keyLabel: c.label,
      })),
      run: async (auth) => {
        if (auth.apiKey === 'AIzaUserMinhKey1111') {
          throw new Error('Gemini API lỗi (429): RESOURCE_EXHAUSTED quota exceeded');
        }
        return `translated-by-${auth.apiKey}`;
      },
      onSuccess: (keyId) => db.markApiKeySuccess(keyId),
      onFailover: (keyId, msg, kind) => db.markApiKeyFailure(keyId, msg, kind),
    });

    assert.equal(exec1.result, 'translated-by-AIzaUserMinhKey2222');
    assert.equal(exec1.failoverCount, 1);
    assert.equal(exec1.usedScope, 'user');

    // On subsequent request, cooled-down User #1 moves behind active keys; User #2 is selected first!
    const afterCooldownCandidates = db.getDecryptedKeyCandidates('gemini', minhUser);
    assert.equal(afterCooldownCandidates[0].apiKey, 'AIzaUserMinhKey2222');

    // If User #2 ALSO hits 429, failover seamlessly continues to Admin #1!
    const exec2 = await executeWithKeyPoolFailover({
      candidates: afterCooldownCandidates.map((c) => ({
        provider: 'gemini',
        apiKey: c.apiKey,
        model: c.model,
        keyId: c.id,
        keyScope: c.scope,
        keyLabel: c.label,
      })),
      run: async (auth) => {
        if (auth.apiKey === 'AIzaUserMinhKey2222') {
          throw new Error('Gemini API lỗi (429): rate limit exceeded');
        }
        return `translated-by-${auth.apiKey}`;
      },
      onSuccess: (keyId) => db.markApiKeySuccess(keyId),
      onFailover: (keyId, msg, kind) => db.markApiKeyFailure(keyId, msg, kind),
    });

    assert.equal(exec2.result, 'translated-by-AIzaAdminKeyPrimary1111');
    assert.equal(exec2.failoverCount, 1);
    assert.equal(exec2.usedScope, 'admin');
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Third-Party API Gateway (KingOfAPI / OpenRouter): custom baseUrl, apiFormat, Gemini 4 Neon, Claude, and model discovery', async () => {
  const http = await import('node:http');
  const receivedRequests: Array<{ url: string; auth: string; model?: string }> = [];

  const mockGateway = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const auth = String(req.headers.authorization || req.headers['x-api-key'] || '');
      if (req.method === 'GET' && req.url === '/v1/models') {
        receivedRequests.push({ url: req.url, auth });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'gemini-4-neon' },
              { id: 'claude-sonnet-4-6' },
              { id: 'claude-sonnet-5-5' },
            ],
          })
        );
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        receivedRequests.push({ url: req.url, auth, model: parsed.model });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: `Tứ chứng Fallot (qua ${parsed.model})`,
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });

  await new Promise<void>((resolve) => mockGateway.listen(0, '127.0.0.1', () => resolve()));
  const address = mockGateway.address() as { port: number };
  const gatewayBaseUrl = `http://127.0.0.1:${address.port}/v1`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-gateway-'));
  const { app } = await createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'gateway.db'),
    masterKey: crypto.randomBytes(32),
    webDistDir: path.join(tmpDir, 'nonexistent'),
  });

  try {
    // Guest cannot call model discovery
    const guestDiscover = await app.inject({
      method: 'POST',
      url: '/api/api-keys/discover-models',
      payload: { baseUrl: gatewayBaseUrl, apiKey: 'sk-king-test-1234' },
    });
    assert.equal(guestDiscover.statusCode, 401);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: DEFAULT_ADMIN_USERNAME, password: DEFAULT_ADMIN_PASSWORD },
    });
    const adminHeaders = { authorization: `Bearer ${adminLogin.json().token}` };

    // 1. Live model discovery against the third-party gateway
    const discoverRes = await app.inject({
      method: 'POST',
      url: '/api/api-keys/discover-models',
      headers: adminHeaders,
      payload: { baseUrl: gatewayBaseUrl, apiKey: 'sk-king-test-1234' },
    });
    assert.equal(discoverRes.statusCode, 200);
    const discoverJson = discoverRes.json();
    assert.equal(discoverJson.ok, true);
    assert.ok(discoverJson.models.includes('gemini-4-neon'));
    assert.ok(discoverJson.models.includes('claude-sonnet-4-6'));

    // 2. Add a third-party Gemini 4 Neon key under 'gemini' provider with custom Base URL
    const addGeminiProxy = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: adminHeaders,
      payload: {
        scope: 'admin',
        provider: 'gemini',
        label: 'KingOfAPI Gemini 4 Neon',
        apiKey: 'sk-king-gemini-neon-key',
        model: 'gemini-4-neon',
        baseUrl: gatewayBaseUrl,
        apiFormat: 'auto',
      },
    });
    assert.equal(addGeminiProxy.statusCode, 200);
    const geminiProxyKey = addGeminiProxy.json();
    assert.equal(geminiProxyKey.model, 'gemini-4-neon');
    assert.equal(geminiProxyKey.baseUrl, gatewayBaseUrl);
    assert.equal(geminiProxyKey.apiFormat, 'auto');

    // Test connection -> auto-routes third-party proxy via OpenAI /v1/chat/completions!
    const testGeminiProxy = await app.inject({
      method: 'POST',
      url: `/api/api-keys/${geminiProxyKey.id}/test`,
      headers: adminHeaders,
      payload: {},
    });
    assert.equal(testGeminiProxy.statusCode, 200);
    const testGeminiJson = testGeminiProxy.json();
    assert.equal(testGeminiJson.ok, true);
    assert.match(testGeminiJson.sampleReply, /gemini-4-neon/);

    // 3. Add a third-party Claude key under 'custom' provider
    const addCustomClaude = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: adminHeaders,
      payload: {
        scope: 'admin',
        provider: 'custom',
        label: 'KingOfAPI Claude Sonnet',
        apiKey: 'sk-king-claude-key',
        model: 'claude-sonnet-4-6',
        baseUrl: gatewayBaseUrl,
        apiFormat: 'openai',
      },
    });
    assert.equal(addCustomClaude.statusCode, 200);
    const customClaudeKey = addCustomClaude.json();
    assert.equal(customClaudeKey.apiFormat, 'openai');

    // Translate medical text via the third-party custom gateway key
    const translateRes = await app.inject({
      method: 'POST',
      url: '/api/translate/text',
      headers: adminHeaders,
      payload: {
        text: 'Tetralogy of Fallot',
        sourceLang: 'en',
        targetLang: 'vi',
        provider: 'custom',
      },
    });
    assert.equal(translateRes.statusCode, 200);
    assert.match(translateRes.json().translatedText, /claude-sonnet-4-6/);
    assert.ok(receivedRequests.some((r) => r.model === 'gemini-4-neon'));
    assert.ok(receivedRequests.some((r) => r.model === 'claude-sonnet-4-6'));
  } finally {
    await app.close();
    await new Promise<void>((resolve) => mockGateway.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
