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
