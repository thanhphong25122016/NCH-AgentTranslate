import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readSheet } from 'read-excel-file/node';
import { MAX_GLOSSARY_FILE_BYTES, MAX_GLOSSARY_ROWS } from '@nch/shared';
import { createAppServer } from './index.js';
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
import { runWithHedgedGroqFallback } from './ai/textProviders.js';

const TEST_ADMIN_USER = 'admin.nch';
const TEST_ADMIN_PASS = 'HospitalOwner#2026';

async function bootstrapAdmin(
  app: Awaited<ReturnType<typeof createAppServer>>['app'],
  username = TEST_ADMIN_USER,
  password = TEST_ADMIN_PASS
): Promise<{ token: string; headers: { authorization: string } }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup-admin',
    payload: {
      username,
      displayName: 'Quản trị viên Hệ thống',
      department: 'Ban Quản trị NCH',
      password,
    },
  });
  assert.equal(res.statusCode, 200, `Expected setup-admin 200, got ${res.statusCode}: ${res.body}`);
  const data = res.json();
  return {
    token: data.token as string,
    headers: { authorization: `Bearer ${data.token as string}` },
  };
}

function buildMultipartPayload(filename: string, contentType: string, content: Buffer) {
  const boundary = `----NCHTestBoundary${crypto.randomBytes(6).toString('hex')}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    payload: Buffer.concat([head, content, tail]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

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

test('Safe Excel/CSV glossary importer & exporter: round-trip, Formula Injection protection, and size/row/cell limits', async () => {
  // 1. Template .xlsx round-trip
  const templateBuf = await buildGlossaryTemplateBuffer();
  assert.equal(templateBuf.subarray(0, 2).toString('ascii'), 'PK');
  const parsed = await parseGlossarySpreadsheet(templateBuf, 'en', 'NCH-Mau-TuDien-YKhoa.xlsx');
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].language, 'en');
  assert.equal(parsed[0].sourceTerm, 'Tetralogy of Fallot');
  assert.equal(parsed[0].abbreviation, 'TOF');
  assert.equal(parsed[1].language, 'fr');
  assert.equal(parsed[2].language, 'zh');
  assert.equal(parsed[3].language, 'ja');

  // 2. Export .xlsx round-trip + Formula Injection neutralization on export AND import
  const reExport = await buildGlossaryExcelBuffer([
    ...parsed.map((p, idx) => ({
      ...p,
      id: `id-${idx}`,
      categoryId: 'cat-1',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    })),
    {
      id: 'formula-1',
      categoryId: 'cat-1',
      language: 'en',
      sourceTerm: '=CMD|\'/C calc\'!A0',
      vietnameseTerm: '+HYPERLINK("http://evil.example","Click")',
      abbreviation: '@SUM',
      notes: '-2+3 dangerous note',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    },
  ]);

  // Verify raw exported .xlsx neutralizes formulas with leading single-quote (CWE-1236)
  const rawSheet = await readSheet(reExport, 1, { worker: false });
  assert.equal(rawSheet.length, 6); // header + 5 rows
  const formulaRow = rawSheet[5];
  assert.equal(formulaRow[1], "'=CMD|'/C calc'!A0");
  assert.equal(formulaRow[2], "'+HYPERLINK(\"http://evil.example\",\"Click\")");
  assert.equal(formulaRow[3], "'@SUM");
  assert.equal(formulaRow[4], "'-2+3 dangerous note");

  // Re-importing strips leading formula characters cleanly
  const reparsed = await parseGlossarySpreadsheet(reExport, 'en', 'exported.xlsx');
  assert.equal(reparsed.length, 5);
  assert.equal(reparsed[4].sourceTerm.startsWith('='), false);
  assert.equal(reparsed[4].vietnameseTerm.startsWith('+'), false);
  assert.equal(reparsed[4].abbreviation?.startsWith('@'), false);
  assert.equal(reparsed[4].notes?.startsWith('-'), false);

  // 3. CSV import with BOM, quotes, and Formula Injection payloads
  const csvSample = [
    '\uFEFFNgôn ngữ,Thuật ngữ gốc,Bản dịch Tiếng Việt,Viết tắt,Ghi chú',
    'en,"Ventricular Septal Defect","Thông liên thất, tim bẩm sinh",VSD,"=HYPERLINK(""http://evil"")"',
    'fr,=SUM(A1:A5),+2+3,@TEST,-alert',
  ].join('\r\n');
  const csvParsed = await parseGlossarySpreadsheet(Buffer.from(csvSample, 'utf8'), 'en', 'terms.csv');
  assert.equal(csvParsed.length, 2);
  assert.equal(csvParsed[0].sourceTerm, 'Ventricular Septal Defect');
  assert.equal(csvParsed[0].vietnameseTerm, 'Thông liên thất, tim bẩm sinh');
  assert.equal(csvParsed[0].notes?.startsWith('='), false);
  assert.equal(csvParsed[1].sourceTerm, 'SUM(A1:A5)');
  assert.equal(csvParsed[1].vietnameseTerm, '2+3');
  assert.equal(csvParsed[1].abbreviation, 'TEST');
  assert.equal(csvParsed[1].notes, 'alert');

  // 4. Security guards: empty file, oversize file, legacy .xls, binary NUL, too many rows, oversize cell
  await assert.rejects(() => parseGlossarySpreadsheet(Buffer.alloc(0), 'en', 'empty.csv'));
  await assert.rejects(() =>
    parseGlossarySpreadsheet(Buffer.alloc(MAX_GLOSSARY_FILE_BYTES + 1, 0x41), 'en', 'huge.csv')
  );
  await assert.rejects(() =>
    parseGlossarySpreadsheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'en', 'old.xls')
  );
  await assert.rejects(() =>
    parseGlossarySpreadsheet(Buffer.from('not-a-zip-file', 'utf8'), 'en', 'fake.xlsx')
  );
  await assert.rejects(() =>
    parseGlossarySpreadsheet(Buffer.from('a,b\n\0binary', 'utf8'), 'en', 'bad.csv')
  );

  const tooManyLines = ['language,sourceTerm,vietnameseTerm'];
  for (let i = 0; i <= MAX_GLOSSARY_ROWS; i++) {
    tooManyLines.push(`en,Term${i},Nghia${i}`);
  }
  await assert.rejects(() =>
    parseGlossarySpreadsheet(Buffer.from(tooManyLines.join('\n'), 'utf8'), 'en', 'many.csv')
  );

  const longCellCsv = `language,sourceTerm,vietnameseTerm\nen,${'A'.repeat(501)},Nghia`;
  await assert.rejects(() =>
    parseGlossarySpreadsheet(Buffer.from(longCellCsv, 'utf8'), 'en', 'long.csv')
  );
});

test('First-Run Admin Setup: zero public default password, env seeding, and upgrade persistence', async () => {
  const prevUser = process.env.NCH_ADMIN_USERNAME;
  const prevPass = process.env.NCH_ADMIN_PASSWORD;
  delete process.env.NCH_ADMIN_USERNAME;
  delete process.env.NCH_ADMIN_PASSWORD;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-firstrun-'));
  const dbPath = path.join(tmpDir, 'firstrun.db');
  const masterKey = crypto.randomBytes(32);

  try {
    // 1. Fresh install without env vars starts in First-Run Admin Setup mode
    const srv1 = await createAppServer({
      dataDir: tmpDir,
      dbPath,
      masterKey,
      webDistDir: path.join(tmpDir, 'nonexistent'),
    });

    try {
      const meBefore = await srv1.app.inject({ method: 'GET', url: '/api/auth/me' });
      assert.equal(meBefore.statusCode, 200);
      assert.equal(meBefore.json().needsAdminSetup, true);
      assert.equal(meBefore.json().authenticated, false);

      // Login before setup is rejected with 409
      const earlyLogin = await srv1.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'AnyPassword123' },
      });
      assert.equal(earlyLogin.statusCode, 409);

      // Weak password in setup-admin is rejected with 400
      const weakSetup = await srv1.app.inject({
        method: 'POST',
        url: '/api/auth/setup-admin',
        payload: { username: 'owner.nch', password: 'weak' },
      });
      assert.equal(weakSetup.statusCode, 400);

      // Strong password succeeds and auto-logs in
      const goodSetup = await srv1.app.inject({
        method: 'POST',
        url: '/api/auth/setup-admin',
        payload: {
          username: 'owner.nch',
          displayName: 'Trưởng khoa CNTT',
          password: 'StrongOwnerPass#2026',
        },
      });
      assert.equal(goodSetup.statusCode, 200);
      assert.equal(goodSetup.json().user.role, 'admin');
      assert.equal(goodSetup.json().user.username, 'owner.nch');
      assert.equal(goodSetup.json().user.mustChangePassword, false);

      // Running setup-admin a second time is strictly blocked (409)
      const secondSetup = await srv1.app.inject({
        method: 'POST',
        url: '/api/auth/setup-admin',
        payload: { username: 'attacker', password: 'AttackerPass#2026' },
      });
      assert.equal(secondSetup.statusCode, 409);
    } finally {
      await srv1.app.close();
    }

    // 2. Restarting with existing DB preserves the created admin (upgrade compatibility)
    const srv2 = await createAppServer({
      dataDir: tmpDir,
      dbPath,
      masterKey,
      webDistDir: path.join(tmpDir, 'nonexistent'),
    });
    try {
      const meAfter = await srv2.app.inject({ method: 'GET', url: '/api/auth/me' });
      assert.equal(meAfter.json().needsAdminSetup, false);

      const loginOk = await srv2.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'owner.nch', password: 'StrongOwnerPass#2026' },
      });
      assert.equal(loginOk.statusCode, 200);
      assert.equal(loginOk.json().user.username, 'owner.nch');
    } finally {
      await srv2.app.close();
    }

    // 3. Fresh install WITH NCH_ADMIN_USERNAME & NCH_ADMIN_PASSWORD env vars seeds admin directly
    process.env.NCH_ADMIN_USERNAME = 'sysadmin';
    process.env.NCH_ADMIN_PASSWORD = 'EnvSeededAdmin#2026';
    const envDbPath = path.join(tmpDir, 'env-seeded.db');
    const srv3 = await createAppServer({
      dataDir: tmpDir,
      dbPath: envDbPath,
      masterKey,
      webDistDir: path.join(tmpDir, 'nonexistent'),
    });
    try {
      const meEnv = await srv3.app.inject({ method: 'GET', url: '/api/auth/me' });
      assert.equal(meEnv.json().needsAdminSetup, false);
      const envLogin = await srv3.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'sysadmin', password: 'EnvSeededAdmin#2026' },
      });
      assert.equal(envLogin.statusCode, 200);
      assert.equal(envLogin.json().user.role, 'admin');
    } finally {
      await srv3.app.close();
    }
  } finally {
    if (prevUser !== undefined) process.env.NCH_ADMIN_USERNAME = prevUser;
    else delete process.env.NCH_ADMIN_USERNAME;
    if (prevPass !== undefined) process.env.NCH_ADMIN_PASSWORD = prevPass;
    else delete process.env.NCH_ADMIN_PASSWORD;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RBAC: Admin setup, Editor role grant, protected Glossary edits, Excel upload/export, and Contribution approval workflow', async () => {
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
    assert.equal(healthRes.json().version, '1.7.0');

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

    // 1. Initial Admin setup and password change
    const { headers: adminHeaders } = await bootstrapAdmin(app);

    const changePwRes = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: adminHeaders,
      payload: {
        currentPassword: TEST_ADMIN_PASS,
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

    // Verify HTTP template download, export download, and multipart .xlsx import
    const tplRes = await app.inject({ method: 'GET', url: '/api/glossary/template' });
    assert.equal(tplRes.statusCode, 200);
    assert.equal(tplRes.rawPayload.subarray(0, 2).toString('ascii'), 'PK');

    const expRes = await app.inject({ method: 'GET', url: '/api/glossary/export' });
    assert.equal(expRes.statusCode, 200);
    assert.equal(expRes.rawPayload.subarray(0, 2).toString('ascii'), 'PK');

    const mp = buildMultipartPayload(
      'NCH-Mau-TuDien-YKhoa.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      tplRes.rawPayload
    );
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/glossary/import?categoryId=cat-picu-nicu&defaultLanguage=en',
      headers: { ...adminHeaders, ...mp.headers },
      payload: mp.payload,
    });
    assert.equal(importRes.statusCode, 200);
    assert.equal(importRes.json().ok, true);
    assert.equal(importRes.json().totalParsed, 4);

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
    // 1. Admin initializes and adds TWO Admin Default Gemini keys
    const { headers: adminHeaders } = await bootstrapAdmin(app);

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

test('Third-Party API Gateway RBAC: Admin-only configuration (403 for viewer/editor), while non-admins silently use Admin default pool', async () => {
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

    const { headers: adminHeaders } = await bootstrapAdmin(app);

    // 1. Admin CAN call live model discovery against the third-party gateway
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

    // 2. Admin CAN add third-party Gemini 4 Neon & Custom Claude keys in Admin pool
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
    assert.equal(addCustomClaude.json().apiFormat, 'openai');

    // Admin sets default translation provider to custom gateway
    const adminSetCustom = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: adminHeaders,
      payload: {
        translationProvider: 'custom',
        providerUpdates: {
          custom: { baseUrl: gatewayBaseUrl, model: 'claude-sonnet-4-6' },
        },
      },
    });
    assert.equal(adminSetCustom.statusCode, 200);
    assert.equal(adminSetCustom.json().providers.custom.baseUrl, gatewayBaseUrl);

    // 3. Create both a Viewer and an Editor account
    for (const acc of [
      { username: 'bs.viewer', displayName: 'BS. Viewer', role: 'viewer', password: 'ViewerPass2026' },
      { username: 'bs.editor', displayName: 'BS. Editor', role: 'editor', password: 'EditorPass2026' },
    ]) {
      const created = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: adminHeaders,
        payload: acc,
      });
      assert.equal(created.statusCode, 200);

      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: acc.username, password: acc.password },
      });
      assert.equal(login.statusCode, 200);
      const userHeaders = { authorization: `Bearer ${login.json().token}` };

      // 3a. Settings MUST hide Admin's third-party baseUrl and maskedKey from viewer/editor
      const uSettings = await app.inject({ method: 'GET', url: '/api/settings', headers: userHeaders });
      assert.equal(uSettings.statusCode, 200);
      assert.equal(uSettings.json().providers.custom.baseUrl, undefined);
      assert.equal(uSettings.json().providers.gemini.baseUrl, undefined);
      assert.equal(uSettings.json().providers.custom.maskedKey, undefined);

      // 3b. Adding provider: 'custom' -> 403
      const blockCustom = await app.inject({
        method: 'POST',
        url: '/api/api-keys',
        headers: userHeaders,
        payload: {
          scope: 'user',
          provider: 'custom',
          apiKey: 'sk-user-custom',
          baseUrl: gatewayBaseUrl,
        },
      });
      assert.equal(blockCustom.statusCode, 403, `${acc.role} must be blocked (403) from provider: custom`);

      // 3c. Adding official provider with custom baseUrl -> 403
      const blockBaseUrl = await app.inject({
        method: 'POST',
        url: '/api/api-keys',
        headers: userHeaders,
        payload: {
          scope: 'user',
          provider: 'gemini',
          apiKey: 'sk-user-relay',
          baseUrl: 'https://api.kingofapi.store',
        },
      });
      assert.equal(blockBaseUrl.statusCode, 403, `${acc.role} must be blocked (403) from custom baseUrl`);

      // 3d. Adding official provider with custom apiFormat -> 403
      const blockApiFormat = await app.inject({
        method: 'POST',
        url: '/api/api-keys',
        headers: userHeaders,
        payload: {
          scope: 'user',
          provider: 'openai',
          apiKey: 'sk-user-openai',
          apiFormat: 'openai',
        },
      });
      assert.equal(blockApiFormat.statusCode, 403, `${acc.role} must be blocked (403) from custom apiFormat`);

      // 3e. Calling /api/api-keys/discover-models -> 403
      const blockDiscover = await app.inject({
        method: 'POST',
        url: '/api/api-keys/discover-models',
        headers: userHeaders,
        payload: { baseUrl: gatewayBaseUrl, apiKey: 'sk-user-probe' },
      });
      assert.equal(blockDiscover.statusCode, 403, `${acc.role} must be blocked (403) from model discovery`);

      // 3f. Calling /api/settings/test-provider with custom / baseUrl / apiFormat -> 403
      const blockTestCustom = await app.inject({
        method: 'POST',
        url: '/api/settings/test-provider',
        headers: userHeaders,
        payload: { provider: 'custom', apiKey: 'sk-test', baseUrl: gatewayBaseUrl },
      });
      assert.equal(blockTestCustom.statusCode, 403);

      // 3g. Calling PUT /api/settings with providerUpdates.custom or baseUrl -> 403
      const blockSettingsBaseUrl = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: userHeaders,
        payload: { providerUpdates: { gemini: { baseUrl: gatewayBaseUrl } } },
      });
      assert.equal(blockSettingsBaseUrl.statusCode, 403);

      // 3h. Viewer/Editor CAN add their own official provider key (no baseUrl / default apiFormat)
      const addOfficialOk = await app.inject({
        method: 'POST',
        url: '/api/api-keys',
        headers: userHeaders,
        payload: {
          scope: 'user',
          provider: 'openai',
          label: `${acc.username} OpenAI Official`,
          apiKey: 'sk-official-user-key-1234',
        },
      });
      assert.equal(addOfficialOk.statusCode, 200);
      const userKeyId = addOfficialOk.json().id as string;

      // 3i. PATCHing their own key to inject baseUrl or custom apiFormat -> 403
      const blockPatchBase = await app.inject({
        method: 'PATCH',
        url: `/api/api-keys/${userKeyId}`,
        headers: userHeaders,
        payload: { baseUrl: gatewayBaseUrl },
      });
      assert.equal(blockPatchBase.statusCode, 403);

      const blockPatchFormat = await app.inject({
        method: 'PATCH',
        url: `/api/api-keys/${userKeyId}`,
        headers: userHeaders,
        payload: { apiFormat: 'anthropic' },
      });
      assert.equal(blockPatchFormat.statusCode, 403);

      // 3j. Viewer/Editor CAN still silently use Admin's third-party gateway for translation!
      const translateAsUser = await app.inject({
        method: 'POST',
        url: '/api/translate/text',
        headers: userHeaders,
        payload: {
          text: 'Tetralogy of Fallot',
          sourceLang: 'en',
          targetLang: 'vi',
        },
      });
      assert.equal(translateAsUser.statusCode, 200);
      assert.equal(translateAsUser.json().keySource, 'admin');
      assert.match(translateAsUser.json().translatedText, /claude-sonnet-4-6/);
    }

    assert.ok(receivedRequests.some((r) => r.model === 'gemini-4-neon'));
    assert.ok(receivedRequests.some((r) => r.model === 'claude-sonnet-4-6'));
  } finally {
    await app.close();
    await new Promise<void>((resolve) => mockGateway.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.6.0 Server Settings & Live WebSocket: VAD/noise/TTS/DisplayPreferences persistence, clamping, and session.update_audio_config', async () => {
  const { WebSocket } = await import('ws');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-v160-'));
  const { app } = await createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'v160.db'),
    masterKey: crypto.randomBytes(32),
    webDistDir: path.join(tmpDir, 'nonexistent'),
  });

  try {
    const { token: adminToken, headers: adminHeaders } = await bootstrapAdmin(app);

    // 1. Default settings contain v1.6.0 VAD & DisplayPreferences fields
    const initialRes = await app.inject({ method: 'GET', url: '/api/settings', headers: adminHeaders });
    assert.equal(initialRes.statusCode, 200);
    const initial = initialRes.json();
    assert.equal(initial.speechPacePreset, 'balanced');
    assert.equal(initial.silencePauseMs, 1050);
    assert.equal(initial.maxUtteranceMs, 13000);
    assert.equal(initial.noiseSensitivity, 'normal');
    assert.equal(initial.displayPrefs.layout, 'three_col');
    assert.equal(initial.displayPrefs.cabinFontSizePx, 26);

    // 2. PUT /api/settings clamps out-of-range VAD/TTS/Display values and syncs fontSizePx & ledTheme
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: adminHeaders,
      payload: {
        speechPacePreset: 'custom',
        silencePauseMs: 50, // clamped -> 400
        maxUtteranceMs: 99999, // clamped -> 25000
        noiseSensitivity: 'noisy',
        ttsRate: 3.0, // clamped -> 1.5
        ttsVoice: 'Google Tiếng Việt',
        displayPrefs: {
          layout: 'lower_third',
          cabinFontSizePx: 32,
          ledFontSizePx: 60,
          lineHeight: 1.7,
          fontWeight: 'normal',
          textAlign: 'center',
          order: 'newest_top',
          ledMaxSegments: 2,
          ledColorPreset: 'chroma_green',
          lowerThirdBg: 'chroma_green',
        },
        customDisplayPresets: [
          {
            id: 'hall-obs-1',
            name: 'Hội trường A · OBS',
            prefs: {
              layout: 'lower_third',
              cabinFontSizePx: 32,
              ledFontSizePx: 60,
              ledColorPreset: 'chroma_green',
            },
          },
        ],
      },
    });
    assert.equal(putRes.statusCode, 200);
    const updated = putRes.json();
    assert.equal(updated.silencePauseMs, 400);
    assert.equal(updated.maxUtteranceMs, 25000);
    assert.equal(updated.noiseSensitivity, 'noisy');
    assert.equal(updated.ttsRate, 1.5);
    assert.equal(updated.ttsVoice, 'Google Tiếng Việt');
    assert.equal(updated.fontSizePx, 32);
    assert.equal(updated.ledTheme, 'dark');
    assert.equal(updated.displayPrefs.layout, 'lower_third');
    assert.equal(updated.displayPrefs.order, 'newest_top');
    assert.equal(updated.displayPrefs.ledColorPreset, 'chroma_green');
    assert.equal(updated.customDisplayPresets.length, 1);
    assert.equal(updated.customDisplayPresets[0].name, 'Hội trường A · OBS');

    // 3. Live WebSocket session.start + session.update_audio_config + audio.commit
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address() as { port: number };
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);

    const received: Array<{ type: string; message?: string; sessionId?: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket test timeout')), 5000);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'session.start',
            authToken: adminToken,
            mode: 'cabin',
            sourceLang: 'en',
            targetLang: 'vi',
            engineMode: 'expert_pipeline',
            activeCategoryIds: [],
            enableTts: false,
            silencePauseMs: 650,
            maxUtteranceMs: 8000,
            noiseSensitivity: 'noisy',
          })
        );
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string; message?: string; sessionId?: string };
        received.push(msg);
        if (msg.type === 'session.ready') {
          ws.send(
            JSON.stringify({
              type: 'session.update_audio_config',
              silencePauseMs: 1650,
              maxUtteranceMs: 20000,
              noiseSensitivity: 'quiet',
            })
          );
          ws.send(JSON.stringify({ type: 'audio.commit' }));
        }
        if (msg.type === 'status' && msg.message?.includes('1.65s') && msg.message?.includes('Phòng kín')) {
          clearTimeout(timer);
          ws.send(JSON.stringify({ type: 'session.stop' }));
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.close();
    assert.ok(received.some((m) => m.type === 'session.ready'));
    assert.ok(
      received.some(
        (m) =>
          m.type === 'status' &&
          m.message?.includes('1.65s') &&
          m.message?.includes('20s') &&
          m.message?.includes('Phòng kín')
      )
    );
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.7.0 runWithHedgedGroqFallback: fast primary, error failover, and slow-threshold parallel hedge with abort', async () => {
  // 1. Fast primary wins cleanly without calling Groq at all
  let groqCalled = false;
  const fast = await runWithHedgedGroqFallback({
    slowThresholdMs: 250,
    primaryRun: async () => {
      await new Promise((r) => setTimeout(r, 20));
      return 'gemini-fast-ok';
    },
    groqRun: async () => {
      groqCalled = true;
      return 'groq-unused';
    },
  });
  assert.equal(fast.result, 'gemini-fast-ok');
  assert.equal(fast.usedGroqFallback, false);
  assert.equal(fast.fallbackReason, undefined);
  assert.equal(groqCalled, false);

  // 2. Failing primary (429 / overload) immediately falls back to Groq Whisper
  const onError = await runWithHedgedGroqFallback({
    slowThresholdMs: 500,
    primaryRun: async () => {
      throw new Error('Gemini API lỗi (429): RESOURCE_EXHAUSTED');
    },
    groqRun: async () => 'groq-rescued-error',
  });
  assert.equal(onError.result, 'groq-rescued-error');
  assert.equal(onError.usedGroqFallback, true);
  assert.equal(onError.fallbackReason, 'error');

  // 3. Slow primary exceeding threshold launches Groq in parallel; Groq wins and aborts slow primary!
  //    Note: clampSttSlowThresholdMs enforces a 1500ms minimum threshold, so a 3500ms slow primary
  //    gets hedged at 1500ms and aborted cleanly as soon as Groq finishes (~1525ms).
  let primaryAborted = false;
  const startedAt = Date.now();
  const onSlow = await runWithHedgedGroqFallback({
    slowThresholdMs: 1500,
    primaryRun: async (signal) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => resolve('gemini-too-late'), 3500);
        signal.addEventListener(
          'abort',
          () => {
            primaryAborted = true;
            clearTimeout(timer);
            reject(new Error('aborted'));
          },
          { once: true }
        );
      }),
    groqRun: async () => {
      await new Promise((r) => setTimeout(r, 25));
      return 'groq-hedged-winner';
    },
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(onSlow.result, 'groq-hedged-winner');
  assert.equal(onSlow.usedGroqFallback, true);
  assert.equal(onSlow.fallbackReason, 'slow');
  assert.equal(primaryAborted, true, 'Slow primary signal must be aborted once Groq wins');
  assert.ok(elapsed >= 1450 && elapsed < 2500, `Expected hedged race around 1525ms, took ${elapsed}ms`);
});

test('v1.7.0 Settings persistence, Groq official RBAC policy, and live WS session.update_runtime_config hot-switching', async () => {
  const { WebSocket } = await import('ws');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-v170-'));
  const { app } = await createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'test.db'),
    masterKey: crypto.randomBytes(32),
    webDistDir: path.join(tmpDir, 'nonexistent'),
  });

  try {
    const { token: adminToken, headers: adminHeaders } = await bootstrapAdmin(app);

    // 1. Verify v1.7.0 defaults on GET /api/settings (Groq toggle starts OFF unless enabled or GROQ_API_KEY env is set)
    const initRes = await app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: adminHeaders,
    });
    assert.equal(initRes.statusCode, 200);
    const initSettings = initRes.json();
    assert.equal(initSettings.groqSttEnabled, false);
    assert.equal(initSettings.groqSttAutoFallback, true);
    assert.equal(initSettings.sttSlowThresholdMs, 3500);
    assert.equal(initSettings.translationQualityMode, 'fast');
    assert.equal(initSettings.singlePassGeminiAudio, true);
    assert.equal(initSettings.providers.custom.model, 'claude-haiku-5-5');
    assert.equal(initSettings.providers.groq.sttModel, 'whisper-large-v3-turbo');

    // 2. Persist & clamp v1.7.0 settings via PUT /api/settings
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: adminHeaders,
      payload: {
        sttProvider: 'groq',
        groqSttEnabled: true,
        groqSttAutoFallback: true,
        sttSlowThresholdMs: 99999, // clamped -> 10000
        translationProvider: 'custom',
        translationQualityMode: 'executive',
        singlePassGeminiAudio: false,
        sessionHotwords: '  Bệnh viện Nhi Trung ương,   GS. Phong \n ECMO  ',
      },
    });
    assert.equal(putRes.statusCode, 200);
    const saved = putRes.json();
    assert.equal(saved.sttProvider, 'groq');
    assert.equal(saved.groqSttEnabled, true);
    assert.equal(saved.sttSlowThresholdMs, 10000);
    assert.equal(saved.translationQualityMode, 'executive');
    assert.equal(saved.singlePassGeminiAudio, false);
    assert.equal(saved.sessionHotwords, 'Bệnh viện Nhi Trung ương, GS. Phong\nECMO');

    // 3. RBAC Security Check: non-admin can add official Groq key (no custom baseUrl),
    //    but MUST receive HTTP 403 when trying custom provider or custom baseUrl on groq!
    const createdViewer = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: adminHeaders,
      payload: {
        username: 'dr.test170',
        displayName: 'BS Kiểm thử v1.7',
        department: 'Khoa Nhi',
        role: 'viewer',
        password: 'DoctorPass170',
      },
    });
    assert.equal(createdViewer.statusCode, 200);

    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'dr.test170', password: 'DoctorPass170' },
    });
    assert.equal(viewerLogin.statusCode, 200);
    const viewerHeaders = { authorization: `Bearer ${viewerLogin.json().token}` };

    const officialGroqKeyRes = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: viewerHeaders,
      payload: {
        scope: 'user',
        provider: 'groq',
        label: 'Groq cá nhân chính hãng',
        apiKey: 'gsk_official_user_test_key_123456',
      },
    });
    assert.equal(officialGroqKeyRes.statusCode, 200);

    const forbiddenCustomKeyRes = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: viewerHeaders,
      payload: {
        scope: 'user',
        provider: 'custom',
        label: 'KingOfAPI trái phép',
        apiKey: 'sk-king-forbidden',
        baseUrl: 'https://api.kingofapi.store/v1',
      },
    });
    assert.equal(forbiddenCustomKeyRes.statusCode, 403);

    const forbiddenGroqProxyRes = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: viewerHeaders,
      payload: {
        scope: 'user',
        provider: 'groq',
        label: 'Groq proxy trái phép',
        apiKey: 'gsk_proxy_forbidden',
        baseUrl: 'https://evil-relay.example.com/v1',
      },
    });
    assert.equal(forbiddenGroqProxyRes.statusCode, 403);

    // 4. Live WebSocket hot-switch: session.update_runtime_config switches fast -> academic -> executive & updates hotwords
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address() as { port: number };
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);

    const received: Array<{ type: string; message?: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS v1.7.0 runtime test timeout')), 5000);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'session.start',
            authToken: adminToken,
            mode: 'cabin',
            sourceLang: 'vi',
            targetLang: 'en',
            engineMode: 'expert_pipeline',
            sttProvider: 'gemini',
            groqSttEnabled: true,
            groqSttAutoFallback: true,
            sttSlowThresholdMs: 3500,
            translationProvider: 'custom',
            translationQualityMode: 'fast',
            sessionHotwords: 'Bệnh viện Nhi Trung ương',
            activeCategoryIds: [],
            enableTts: false,
          })
        );
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string; message?: string };
        received.push(msg);
        if (msg.type === 'session.ready') {
          ws.send(
            JSON.stringify({
              type: 'session.update_runtime_config',
              sttProvider: 'groq',
              groqSttEnabled: true,
              translationQualityMode: 'academic',
              sessionHotwords: 'Bệnh viện Nhi Trung ương, GS. Phong, Hội thảo Y khoa',
            })
          );
          ws.send(
            JSON.stringify({
              type: 'session.update_runtime_config',
              translationQualityMode: 'executive',
            })
          );
        }
        if (msg.type === 'status' && msg.message?.includes('GPT 6.3 Astra')) {
          clearTimeout(timer);
          ws.send(JSON.stringify({ type: 'session.stop' }));
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.close();
    assert.ok(
      received.some(
        (m) =>
          m.type === 'status' &&
          m.message?.includes('STT: GROQ') &&
          m.message?.includes('Sonnet 5.5') &&
          m.message?.includes('từ khóa')
      )
    );
    assert.ok(
      received.some((m) => m.type === 'status' && m.message?.includes('GPT 6.3 Astra'))
    );
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


