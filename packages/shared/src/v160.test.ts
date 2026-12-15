import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILT_IN_DISPLAY_PRESETS,
  clampSpeechTimingConfig,
  createVadUtteranceCollector,
  getNoiseSensitivityThresholds,
  hasNulByte,
  isLegacyOle2Signature,
  isZipSignature,
  MAX_GLOSSARY_FILE_BYTES,
  MAX_GLOSSARY_ROWS,
  normalizeDisplayPreferences,
  parseCsvMatrix,
  parseGlossaryMatrix,
  sanitizeCustomDisplayPresets,
  SPEECH_PACE_PRESETS,
  validateGlossaryFileEnvelope,
  validateXlsxZipSafety,
  type VadAudioMetrics,
} from './index.js';

/**
 * Helper to synthesize a minimal valid ZIP archive header + Central Directory + EOCD
 * purely with Uint8Array & DataView so we can test ZIP-bomb and Zip Slip guards deterministically.
 */
function buildSyntheticZip(entries: Array<{ name: string; compressedSize: number; uncompressedSize: number }>): Uint8Array {
  const encoder = new TextEncoder();
  const localHeader = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const cdRecords: Uint8Array[] = [];

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rec = new Uint8Array(46 + nameBytes.length);
    const view = new DataView(rec.buffer);
    view.setUint32(0, 0x02014b50, true); // Central directory file header signature
    view.setUint32(20, entry.compressedSize >>> 0, true);
    view.setUint32(24, entry.uncompressedSize >>> 0, true);
    view.setUint16(28, nameBytes.length, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    rec.set(nameBytes, 46);
    cdRecords.push(rec);
  }

  const cdOffset = localHeader.length;
  const cdSize = cdRecords.reduce((sum, r) => sum + r.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true); // End of central directory signature
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, cdOffset, true);

  const out = new Uint8Array(localHeader.length + cdSize + eocd.length);
  out.set(localHeader, 0);
  let pos = cdOffset;
  for (const r of cdRecords) {
    out.set(r, pos);
    pos += r.length;
  }
  out.set(eocd, pos);
  return out;
}

test('v1.6.0 Priority 1: clampSpeechTimingConfig validates presets, bounds, and noise sensitivity thresholds', () => {
  // Named presets
  const fast = clampSpeechTimingConfig({ speechPacePreset: 'fast' });
  assert.equal(fast.silencePauseMs, SPEECH_PACE_PRESETS.fast.silencePauseMs);
  assert.equal(fast.maxUtteranceMs, SPEECH_PACE_PRESETS.fast.maxUtteranceMs);
  assert.equal(fast.minSpeechMs, SPEECH_PACE_PRESETS.fast.minSpeechMs);

  const balanced = clampSpeechTimingConfig({ speechPacePreset: 'balanced' });
  assert.equal(balanced.silencePauseMs, 1050);
  assert.equal(balanced.maxUtteranceMs, 13000);

  const slow = clampSpeechTimingConfig({ speechPacePreset: 'slow' });
  assert.equal(slow.silencePauseMs, 1650);
  assert.equal(slow.maxUtteranceMs, 20000);

  // Out-of-range clamping & malformed values
  const lowClamped = clampSpeechTimingConfig({
    speechPacePreset: 'custom',
    silencePauseMs: 50,
    maxUtteranceMs: 1000,
    minSpeechMs: 10,
    ttsRate: 0.1,
    noiseSensitivity: 'invalid' as never,
  });
  assert.equal(lowClamped.silencePauseMs, 400);
  assert.equal(lowClamped.maxUtteranceMs, 6000);
  assert.equal(lowClamped.minSpeechMs, 200);
  assert.equal(lowClamped.ttsRate, 0.7);
  assert.equal(lowClamped.noiseSensitivity, 'normal');

  const highClamped = clampSpeechTimingConfig({
    speechPacePreset: 'custom',
    silencePauseMs: 99999,
    maxUtteranceMs: 999999,
    minSpeechMs: 9999,
    ttsRate: 4.5,
    noiseSensitivity: 'noisy',
  });
  assert.equal(highClamped.silencePauseMs, 2500);
  assert.equal(highClamped.maxUtteranceMs, 25000);
  assert.equal(highClamped.minSpeechMs, 1500);
  assert.equal(highClamped.ttsRate, 1.5);
  assert.equal(highClamped.noiseSensitivity, 'noisy');

  // Noise sensitivity thresholds increase strictly: quiet < normal < noisy
  const q = getNoiseSensitivityThresholds('quiet');
  const n = getNoiseSensitivityThresholds('normal');
  const noisy = getNoiseSensitivityThresholds('noisy');
  assert.ok(q.minOnsetRms < n.minOnsetRms && n.minOnsetRms < noisy.minOnsetRms);
  assert.ok(q.serverRmsThreshold < n.serverRmsThreshold && n.serverRmsThreshold < noisy.serverRmsThreshold);
});

test('v1.6.0 Priority 1: createVadUtteranceCollector supports pause timing, maxUtterance cap, noiseSensitivity, hot updateConfig, flushNow, and audio metrics', () => {
  // 1. Pre-roll preservation + silence pause emission
  const emitted: Array<{ chunks: string[]; peakRms: number; speechMs: number }> = [];
  const states: boolean[] = [];
  let lastMetrics: VadAudioMetrics | null = null;

  const vad = createVadUtteranceCollector({
    silencePauseMs: 650,
    maxUtteranceMs: 8000,
    minSpeechMs: 300,
    noiseSensitivity: 'normal',
    onSpeechStateChange: (s) => states.push(s),
    onAudioMetrics: (m) => {
      lastMetrics = m;
    },
    onUtteranceReady: (chunks, peakRms, speechMs) => emitted.push({ chunks, peakRms, speechMs }),
  });

  // Push two quiet pre-roll frames (100ms each)
  vad.pushFrame('pre-1', 0.005, 100);
  vad.pushFrame('pre-2', 0.005, 100);
  assert.equal(emitted.length, 0);

  // Push 400ms of speech (4 frames of 100ms at rms 0.05)
  for (let i = 0; i < 4; i++) {
    vad.pushFrame(`speech-${i}`, 0.05, 100);
  }
  assert.equal(states[states.length - 1], true);
  assert.ok(lastMetrics && (lastMetrics as VadAudioMetrics).speaking === true);

  // Push 600ms of trailing silence -> still below 650ms pause
  for (let i = 0; i < 6; i++) {
    vad.pushFrame(`sil-${i}`, 0.004, 100);
  }
  assert.equal(emitted.length, 0);

  // Push 100ms more -> reaches 700ms >= 650ms -> emits with pre-roll preserved!
  vad.pushFrame('sil-6', 0.004, 100);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].chunks[0], 'pre-1');
  assert.equal(emitted[0].chunks[1], 'pre-2');
  assert.equal(emitted[0].speechMs, 400);

  // 2. Live hot updateConfig mid-utterance (tighten silencePauseMs to 400ms)
  vad.updateConfig({ silencePauseMs: 400 });
  assert.equal(vad.getConfig().silencePauseMs, 400);
  for (let i = 0; i < 4; i++) vad.pushFrame(`hot-${i}`, 0.05, 100);
  for (let i = 0; i < 4; i++) vad.pushFrame(`hot-sil-${i}`, 0.004, 100);
  assert.equal(emitted.length, 2);

  // 3. Manual flushNow() works immediately for short spoken phrases & returns false when silent
  assert.equal(vad.flushNow(), false);
  vad.pushFrame('short-1', 0.05, 100);
  vad.pushFrame('short-2', 0.05, 100);
  assert.equal(vad.flushNow(), true);
  assert.equal(emitted.length, 3);

  // 4. maxUtteranceMs safety cap forces split during continuous non-stop speech
  vad.updateConfig({ maxUtteranceMs: 6000, silencePauseMs: 2000 });
  for (let i = 0; i < 62; i++) {
    vad.pushFrame(`cont-${i}`, 0.06, 100);
  }
  assert.equal(emitted.length, 4);

  // 5. noiseSensitivity: 'noisy' filters moderate hall hum (rms 0.024) whereas 'quiet' captures soft voice (rms 0.015)
  const noisyEmitted: string[][] = [];
  const noisyVad = createVadUtteranceCollector({
    silencePauseMs: 400,
    minSpeechMs: 200,
    noiseSensitivity: 'noisy',
    onUtteranceReady: (chunks) => noisyEmitted.push(chunks),
  });
  for (let i = 0; i < 6; i++) noisyVad.pushFrame(`hum-${i}`, 0.024, 100);
  for (let i = 0; i < 5; i++) noisyVad.pushFrame(`q-${i}`, 0.004, 100);
  assert.equal(noisyEmitted.length, 0);

  const quietEmitted: string[][] = [];
  const quietVad = createVadUtteranceCollector({
    silencePauseMs: 400,
    minSpeechMs: 200,
    noiseSensitivity: 'quiet',
    onUtteranceReady: (chunks) => quietEmitted.push(chunks),
  });
  for (let i = 0; i < 4; i++) quietVad.pushFrame(`soft-${i}`, 0.015, 100);
  for (let i = 0; i < 5; i++) quietVad.pushFrame(`q-${i}`, 0.003, 100);
  assert.equal(quietEmitted.length, 1);
});

test('v1.6.0 Priority 2: DisplayPreferences normalization, v1.5.0 migration, built-in presets, and custom preset sanitization', () => {
  // Backward compatibility from v1.5.0 settings without displayPrefs
  const migrated = normalizeDisplayPreferences(undefined, { fontSizePx: 34, ledTheme: 'light' });
  assert.equal(migrated.cabinFontSizePx, 34);
  assert.equal(migrated.ledColorPreset, 'light_ink');
  assert.equal(migrated.layout, 'three_col');

  // Clamping out-of-range display values
  const clamped = normalizeDisplayPreferences({
    layout: 'lower_third',
    cabinFontSizePx: 120,
    ledFontSizePx: 5,
    lineHeight: 4.5,
    fontWeight: 'normal',
    textAlign: 'center',
    order: 'newest_top',
    ledMaxSegments: 99,
    ledColorPreset: 'chroma_green',
    lowerThirdBg: 'chroma_green',
  });
  assert.equal(clamped.layout, 'lower_third');
  assert.equal(clamped.cabinFontSizePx, 48);
  assert.equal(clamped.ledFontSizePx, 24);
  assert.equal(clamped.lineHeight, 2.0);
  assert.equal(clamped.fontWeight, 'normal');
  assert.equal(clamped.textAlign, 'center');
  assert.equal(clamped.order, 'newest_top');
  assert.equal(clamped.ledMaxSegments, 5);
  assert.equal(clamped.ledColorPreset, 'chroma_green');
  assert.equal(clamped.lowerThirdBg, 'chroma_green');

  // Verify 3 built-in presets exist and OBS preset uses lower_third + chroma_green
  assert.equal(BUILT_IN_DISPLAY_PRESETS.length, 3);
  const obsPreset = BUILT_IN_DISPLAY_PRESETS.find((p) => p.id === 'obs_lower_third');
  assert.ok(obsPreset);
  assert.equal(obsPreset.prefs.layout, 'lower_third');
  assert.equal(obsPreset.prefs.ledColorPreset, 'chroma_green');

  // Custom preset sanitization (deduplication, invalid entries dropped, capped at 10)
  const rawPresets = Array.from({ length: 14 }, (_, idx) => ({
    id: idx === 1 ? 'p-0' : `p-${idx}`, // duplicate p-0
    name: `Preset #${idx}`,
    prefs: { cabinFontSizePx: 30, layout: 'two_col' },
  }));
  const sanitized = sanitizeCustomDisplayPresets([...rawPresets, { id: '', name: 'Bad' }, null]);
  assert.equal(sanitized.length, 10);
  assert.equal(sanitized[0].id, 'p-0');
  assert.equal(sanitized[1].id, 'p-2');
});

test('v1.6.0 Priority 3: shared Uint8Array/DataView spreadsheetSafety blocks ZIP-bombs, Zip Slip, legacy .xls, and Formula Injection', () => {
  // Signatures
  assert.equal(isZipSignature(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), true);
  assert.equal(isLegacyOle2Signature(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), true);
  assert.equal(hasNulByte(new Uint8Array([0x61, 0x00, 0x62])), true);
  assert.equal(hasNulByte(new Uint8Array([0x61, 0x62])), false);

  // Valid minimal ZIP passes safety check
  const safeZip = buildSyntheticZip([
    { name: 'xl/workbook.xml', compressedSize: 400, uncompressedSize: 1200 },
    { name: 'xl/worksheets/sheet1.xml', compressedSize: 800, uncompressedSize: 2400 },
  ]);
  assert.doesNotThrow(() => validateXlsxZipSafety(safeZip));
  assert.equal(validateGlossaryFileEnvelope(safeZip, 'glossary.xlsx'), 'xlsx');

  // Zip Slip / path traversal blocked
  const zipSlipRelative = buildSyntheticZip([
    { name: '../../etc/passwd', compressedSize: 100, uncompressedSize: 200 },
  ]);
  assert.throws(() => validateXlsxZipSafety(zipSlipRelative), /đường dẫn nội bộ không an toàn/);

  const zipSlipAbsolute = buildSyntheticZip([
    { name: '/abs/evil.xml', compressedSize: 100, uncompressedSize: 200 },
  ]);
  assert.throws(() => validateXlsxZipSafety(zipSlipAbsolute), /đường dẫn nội bộ không an toàn/);

  // ZIP-bomb: too many entries (> 200)
  const manyEntries = buildSyntheticZip(
    Array.from({ length: 205 }, (_, i) => ({
      name: `xl/item${i}.xml`,
      compressedSize: 10,
      uncompressedSize: 20,
    }))
  );
  assert.throws(() => validateXlsxZipSafety(manyEntries), /giới hạn an toàn 200/);

  // ZIP-bomb: single entry uncompressed > 15 MB
  const giantEntry = buildSyntheticZip([
    { name: 'xl/worksheets/sheet1.xml', compressedSize: 100000, uncompressedSize: 20 * 1024 * 1024 },
  ]);
  assert.throws(() => validateXlsxZipSafety(giantEntry), /kích thước giải nén an toàn/);

  // ZIP-bomb: compression ratio > 100x with > 1 MB uncompressed
  const ratioBomb = buildSyntheticZip([
    { name: 'xl/worksheets/sheet1.xml', compressedSize: 1024, uncompressedSize: 5 * 1024 * 1024 },
  ]);
  assert.throws(() => validateXlsxZipSafety(ratioBomb), /tỷ lệ nén bất thường/);

  // Envelope checks: empty, > 5 MB, legacy .xls, fake .xlsx, binary CSV
  assert.throws(() => validateGlossaryFileEnvelope(new Uint8Array(0), 'empty.xlsx'));
  assert.throws(() =>
    validateGlossaryFileEnvelope(new Uint8Array(MAX_GLOSSARY_FILE_BYTES + 1), 'huge.csv')
  );
  assert.throws(() =>
    validateGlossaryFileEnvelope(
      new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      'legacy.xls'
    )
  );
  assert.throws(() =>
    validateGlossaryFileEnvelope(new TextEncoder().encode('plain text'), 'spoofed.xlsx')
  );
  assert.throws(() =>
    validateGlossaryFileEnvelope(new Uint8Array([0x61, 0x2c, 0x62, 0x00]), 'binary.csv')
  );

  // CSV matrix & glossary matrix sanitization (semicolon delimiter, BOM, Formula Injection, row limit)
  const csv = [
    '\uFEFFNgôn ngữ;Thuật ngữ gốc;Bản dịch Tiếng Việt;Viết tắt;Ghi chú',
    'en;"=CMD|calc";"Thông liên thất; bẩm sinh";@VSD;-note',
    'ja;川崎病;Bệnh Kawasaki;;Viêm mạch',
  ].join('\n');
  const matrix = parseCsvMatrix(csv);
  const parsed = parseGlossaryMatrix(matrix, 'en');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].sourceTerm, 'CMD|calc');
  assert.equal(parsed[0].vietnameseTerm, 'Thông liên thất; bẩm sinh');
  assert.equal(parsed[0].abbreviation, 'VSD');
  assert.equal(parsed[0].notes, 'note');
  assert.equal(parsed[1].language, 'ja');

  // Row limit enforcement (> 5000 rows)
  const hugeCsv = ['language,sourceTerm,vietnameseTerm'];
  for (let i = 0; i <= MAX_GLOSSARY_ROWS; i++) {
    hugeCsv.push(`en,T${i},V${i}`);
  }
  assert.throws(() => parseCsvMatrix(hugeCsv.join('\n')), /giới hạn tối đa 5000/);
});
