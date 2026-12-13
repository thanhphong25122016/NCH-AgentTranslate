import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMedicalSystemInstruction,
  classifyFailoverError,
  matchGlossaryTerms,
  normalizeGeminiModel,
  SEED_GLOSSARY_TERMS,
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

test('normalizeGeminiModel upgrades retired Gemini 2.x/3.5-flash IDs to active models', () => {
  assert.equal(normalizeGeminiModel('gemini-2.5-flash'), 'gemini-3.5-flash-lite');
  assert.equal(normalizeGeminiModel('models/gemini-2.5-flash'), 'gemini-3.5-flash-lite');
  assert.equal(normalizeGeminiModel('gemini-2.0-flash'), 'gemini-3.5-flash-lite');
  assert.equal(normalizeGeminiModel('gemini-3.5-flash'), 'gemini-3.6-flash');
  assert.equal(normalizeGeminiModel('gemini-3.8-flash'), 'gemini-3.8-flash');
  assert.equal(normalizeGeminiModel(''), 'gemini-3.5-flash-lite');
});

test('classifyFailoverError distinguishes quota/rate-limit vs invalid key vs normal errors', () => {
  assert.equal(classifyFailoverError('Gemini API lỗi (429): RESOURCE_EXHAUSTED quota exceeded'), 'cooldown');
  assert.equal(classifyFailoverError('OPENAI API lỗi (429): You exceeded your current quota'), 'cooldown');
  assert.equal(classifyFailoverError('Gemini API lỗi (401): API key not valid'), 'error');
  assert.equal(classifyFailoverError('CLAUDE API lỗi (403): invalid_api_key'), 'error');
  assert.equal(classifyFailoverError('Network timeout DNS failed'), null);
});
