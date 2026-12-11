import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppServer } from './index.js';
import {
  buildDocxExport,
  buildGlossaryExcelBuffer,
  buildGlossaryTemplateBuffer,
  buildSrtExport,
  parseGlossarySpreadsheet,
} from './exporters.js';
import { decryptSecret, encryptSecret, maskSecret } from './crypto.js';

test('AES-256-GCM secret vault encrypts, decrypts, and masks keys properly', () => {
  const key = crypto.randomBytes(32);
  const raw = 'AIzaSyTestSecretKey1234567890';
  const encrypted = encryptSecret(raw, key);
  assert.notEqual(encrypted, raw);
  assert.equal(decryptSecret(encrypted, key), raw);
  assert.match(maskSecret(raw), /^AIzaS•+7890$/);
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

test('Server REST API seeds pediatric glossary, saves encrypted API keys, and exports DOCX/SRT', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-test-'));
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

    // Verify encrypted provider key save & masked public read
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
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
    assert.equal(docxBuf.subarray(0, 2).toString('ascii'), 'PK'); // Valid ZIP/DOCX magic header

    const srt = buildSrtExport(found.segments);
    assert.match(srt, /Tứ chứng Fallot/);

    const exportRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${session.id}/export/docx`,
    });
    assert.equal(exportRes.statusCode, 200);
    assert.match(
      String(exportRes.headers['content-type']),
      /wordprocessingml\.document/
    );
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
