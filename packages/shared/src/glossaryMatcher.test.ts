import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAnthropicMessagesUrl,
  buildGeminiGenerateEndpoint,
  buildMedicalSystemInstruction,
  buildModelsDiscoveryUrl,
  buildOpenAIChatUrl,
  buildVerbatimTranscriptionPrompt,
  classifyFailoverError,
  hasThirdPartyGatewayConfig,
  isGemini4TextModel,
  isOfficialAiProvider,
  matchGlossaryTerms,
  neutralizeSpreadsheetFormula,
  normalizeClaudeModel,
  normalizeGeminiModel,
  resolveEffectiveApiFormat,
  sanitizeImportedSpreadsheetCell,
  sanitizeVerbatimTranscript,
  SEED_GLOSSARY_TERMS,
  selectRelevantGlossaryTerms,
  validatePasswordPolicy,
  type GlossaryTerm,
} from './index.js';

const mockTerms: GlossaryTerm[] = SEED_GLOSSARY_TERMS.map((item, idx) => ({
  ...item,
  id: `seed-${idx}`,
  createdAt: '2026-12-10T00:00:00Z',
  updatedAt: '2026-12-10T00:00:00Z',
}));

test('buildMedicalSystemInstruction injects English pediatric terms for en -> vi', () => {
  const prompt = buildMedicalSystemInstruction({
    sourceLang: 'en',
    targetLang: 'vi',
    terms: mockTerms,
  });

  assert.match(prompt, /Tetralogy of Fallot/);
  assert.match(prompt, /Tứ chứng Fallot/);
  assert.match(prompt, /ECMO/);
  assert.doesNotMatch(prompt, /法洛四联症/);
});

test('buildMedicalSystemInstruction reverses direction cleanly for vi -> ja', () => {
  const prompt = buildMedicalSystemInstruction({
    sourceLang: 'vi',
    targetLang: 'ja',
    terms: mockTerms,
  });

  assert.match(prompt, /"Tứ chứng Fallot" => "ファロー四徴症"/);
});

test('matchGlossaryTerms highlights Latin, abbreviation, and CJK medical terms', () => {
  const enMatches = matchGlossaryTerms({
    sourceText: 'The 3-month-old infant with Tetralogy of Fallot required ECMO support.',
    translatedText: 'Trẻ 3 tháng tuổi mắc Tứ chứng Fallot cần hỗ trợ ECMO.',
    sourceLang: 'en',
    targetLang: 'vi',
    terms: mockTerms,
  });

  const enNames = enMatches.map((m) => m.sourceTerm);
  assert.ok(enNames.includes('Tetralogy of Fallot'));
  assert.ok(enNames.includes('Extracorporeal Membrane Oxygenation'));

  const zhMatches = matchGlossaryTerms({
    sourceText: '患儿确诊为法洛四联症并入住儿科重症监护室。',
    translatedText: 'Bệnh nhi được chẩn đoán Tứ chứng Fallot và nhập khoa Hồi sức tích cực Nhi.',
    sourceLang: 'zh',
    targetLang: 'vi',
    terms: mockTerms,
  });

  const zhNames = zhMatches.map((m) => m.sourceTerm);
  assert.ok(zhNames.includes('法洛四联症'));
  assert.ok(zhNames.includes('儿科重症监护室'));
});

test('normalizeGeminiModel & normalizeClaudeModel upgrade retired IDs and detect Gemini 4', () => {
  assert.equal(normalizeGeminiModel('gemini-2.5-flash'), 'gemini-3.5-flash-lite');
  assert.equal(normalizeGeminiModel('models/gemini-2.5-flash'), 'gemini-3.5-flash-lite');
  assert.equal(normalizeGeminiModel('gemini-2.0-flash'), 'gemini-3.5-flash-lite');
  assert.equal(normalizeGeminiModel('gemini-3.5-flash'), 'gemini-3.6-flash');
  assert.equal(normalizeGeminiModel('gemini-4-neon'), 'gemini-4-neon');
  assert.equal(normalizeGeminiModel(''), 'gemini-3.5-flash-lite');

  assert.equal(normalizeClaudeModel('claude-sonnet-4-5'), 'claude-sonnet-4-6');
  assert.equal(normalizeClaudeModel('claude-sonnet-5-5'), 'claude-sonnet-5-5');

  assert.equal(isGemini4TextModel('gemini-4-neon'), true);
  assert.equal(isGemini4TextModel('gemini-4-live-translate'), false);
  assert.equal(isGemini4TextModel('gemini-3.5-flash-lite'), false);
});

test('classifyFailoverError distinguishes quota/rate-limit vs invalid key vs normal errors', () => {
  assert.equal(classifyFailoverError('Gemini API lỗi (429): RESOURCE_EXHAUSTED quota exceeded'), 'cooldown');
  assert.equal(classifyFailoverError('OPENAI API lỗi (429): You exceeded your current quota'), 'cooldown');
  assert.equal(classifyFailoverError('Gemini API lỗi (401): API key not valid'), 'error');
  assert.equal(classifyFailoverError('CLAUDE API lỗi (403): invalid_api_key'), 'error');
  assert.equal(classifyFailoverError('Network timeout DNS failed'), null);
});

test('third-party API gateway URL builders and protocol auto-detection work cleanly', () => {
  assert.equal(buildOpenAIChatUrl('kingofapi.store'), 'https://kingofapi.store/v1/chat/completions');
  assert.equal(buildOpenAIChatUrl('https://api.kingofapi.store'), 'https://api.kingofapi.store/v1/chat/completions');
  assert.equal(buildOpenAIChatUrl('https://api.kingofapi.store/v1'), 'https://api.kingofapi.store/v1/chat/completions');
  assert.equal(
    buildOpenAIChatUrl('https://api.kingofapi.store/v1/chat/completions'),
    'https://api.kingofapi.store/v1/chat/completions'
  );

  assert.equal(buildAnthropicMessagesUrl('https://api.kingofapi.store'), 'https://api.kingofapi.store/v1/messages');
  assert.equal(buildAnthropicMessagesUrl('https://api.kingofapi.store/v1'), 'https://api.kingofapi.store/v1/messages');

  const gemCustom = buildGeminiGenerateEndpoint('gemini-4-neon', 'sk-king-123', 'https://api.kingofapi.store');
  assert.equal(gemCustom.isCustomProxy, true);
  assert.equal(
    gemCustom.url,
    'https://api.kingofapi.store/v1beta/models/gemini-4-neon:generateContent?key=sk-king-123'
  );
  assert.equal(gemCustom.headers.Authorization, 'Bearer sk-king-123');

  assert.equal(buildModelsDiscoveryUrl('https://api.kingofapi.store/v1'), 'https://api.kingofapi.store/v1/models');
  assert.equal(buildModelsDiscoveryUrl('https://api.kingofapi.store'), 'https://api.kingofapi.store/v1/models');

  // Auto-detection for third-party sk-* Gemini key vs official AIza* key
  assert.equal(
    resolveEffectiveApiFormat({ provider: 'gemini', apiKey: 'sk-king123', baseUrl: 'https://api.kingofapi.store/v1' }),
    'openai'
  );
  assert.equal(
    resolveEffectiveApiFormat({ provider: 'gemini', apiKey: 'AIzaSyOfficial123' }),
    'gemini'
  );
  assert.equal(
    resolveEffectiveApiFormat({ provider: 'claude', apiKey: 'sk-ant-123' }),
    'anthropic'
  );
  assert.equal(
    resolveEffectiveApiFormat({ provider: 'claude', apiKey: 'sk-king123', baseUrl: 'https://api.kingofapi.store/v1' }),
    'openai'
  );
});

test('selectRelevantGlossaryTerms and sanitizeVerbatimTranscript prevent PICU term hallucinations', () => {
  const relevant = selectRelevantGlossaryTerms({
    sourceText: 'hãy thử dịch cho tôi hội thảo chuyên ngành hô hấp',
    sourceLang: 'vi',
    targetLang: 'en',
    terms: mockTerms,
  });
  // Unrelated terms (Tetralogy of Fallot, ARDS, ECMO, PICU) must NOT be injected!
  assert.equal(relevant.length, 0);

  const relevantMedical = selectRelevantGlossaryTerms({
    sourceText: 'Bệnh nhi mắc Tứ chứng Fallot cần hỗ trợ ECMO tại PICU',
    sourceLang: 'vi',
    targetLang: 'en',
    terms: mockTerms,
  });
  assert.ok(relevantMedical.some((t) => t.sourceTerm === 'Tetralogy of Fallot'));
  assert.ok(relevantMedical.some((t) => t.abbreviation === 'ECMO'));

  const sttPrompt = buildVerbatimTranscriptionPrompt('vi');
  assert.match(sttPrompt, /NGUYÊN VĂN/);
  assert.ok(!sttPrompt.includes('Tetralogy of Fallot'));

  assert.equal(sanitizeVerbatimTranscript('[im lặng]'), '');
  assert.equal(sanitizeVerbatimTranscript('...'), '');
  assert.equal(sanitizeVerbatimTranscript('Không có giọng nói.'), '');
  assert.equal(
    sanitizeVerbatimTranscript('"Hãy thử dịch cho tôi hội thảo chuyên ngành hô hấp"'),
    'Hãy thử dịch cho tôi hội thảo chuyên ngành hô hấp'
  );
});

test('v1.5.0 security helpers: password policy, third-party gateway detection, and formula injection guards', () => {
  // Admin password policy (>= 10 chars, upper, lower, digit)
  assert.equal(validatePasswordPolicy('Short1A', { role: 'admin' }).ok, false);
  assert.equal(validatePasswordPolicy('lowercase1234', { role: 'admin' }).ok, false);
  assert.equal(validatePasswordPolicy('NoDigitsHere!', { role: 'admin' }).ok, false);
  assert.equal(validatePasswordPolicy('Admin@2026', { role: 'admin' }).ok, false); // weak denylist
  assert.equal(validatePasswordPolicy('HospitalOwner#2026', { role: 'admin', username: 'admin' }).ok, true);

  // User password policy (>= 8 chars, letter + digit)
  assert.equal(validatePasswordPolicy('Doc123', { role: 'viewer' }).ok, false);
  assert.equal(validatePasswordPolicy('OnlyLetters', { role: 'viewer' }).ok, false);
  assert.equal(validatePasswordPolicy('Doctor2026', { role: 'viewer', username: 'bs.lan' }).ok, true);

  // Third-party gateway detection
  assert.equal(isOfficialAiProvider('gemini'), true);
  assert.equal(isOfficialAiProvider('openai'), true);
  assert.equal(isOfficialAiProvider('claude'), true);
  assert.equal(isOfficialAiProvider('grok'), true);
  assert.equal(isOfficialAiProvider('custom'), false);

  assert.equal(hasThirdPartyGatewayConfig({ provider: 'custom' }), true);
  assert.equal(
    hasThirdPartyGatewayConfig({ provider: 'gemini', baseUrl: 'https://api.kingofapi.store' }),
    true
  );
  assert.equal(hasThirdPartyGatewayConfig({ provider: 'openai', apiFormat: 'openai' }), true);
  assert.equal(
    hasThirdPartyGatewayConfig({ provider: 'gemini', baseUrl: '', apiFormat: 'auto' }),
    false
  );

  // Formula injection neutralization on export & sanitization on import
  assert.equal(neutralizeSpreadsheetFormula('=CMD|"/C calc"!A0'), '\'=CMD|"/C calc"!A0');
  assert.equal(neutralizeSpreadsheetFormula('+1+1'), "'+1+1");
  assert.equal(neutralizeSpreadsheetFormula('-2+3'), "'-2+3");
  assert.equal(neutralizeSpreadsheetFormula('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(neutralizeSpreadsheetFormula('\t=HYPERLINK("http://x")'), '\'\t=HYPERLINK("http://x")');
  assert.equal(neutralizeSpreadsheetFormula('Tetralogy of Fallot'), 'Tetralogy of Fallot');

  assert.equal(sanitizeImportedSpreadsheetCell('=HYPERLINK("http://evil","x")'), 'HYPERLINK("http://evil","x")');
  assert.equal(sanitizeImportedSpreadsheetCell("'+1+1"), '1+1');
  assert.equal(sanitizeImportedSpreadsheetCell('-2+3'), '2+3');
  assert.equal(sanitizeImportedSpreadsheetCell('@SUM(A1)'), 'SUM(A1)');
  assert.equal(sanitizeImportedSpreadsheetCell('beta-blocker'), 'beta-blocker');
  assert.throws(() => sanitizeImportedSpreadsheetCell('a'.repeat(501), 500));
});
