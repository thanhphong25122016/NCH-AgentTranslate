import {
  LANGUAGES,
  type ForeignLanguageCode,
  type GlossaryTerm,
  type LanguageCode,
  type MatchedGlossaryTerm,
} from './types.js';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isCjkTerm(term: string): boolean {
  return /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(term);
}

function containsTerm(haystack: string, needle: string): boolean {
  const cleanNeedle = needle.trim();
  if (!cleanNeedle) return false;
  if (isCjkTerm(cleanNeedle)) {
    return haystack.includes(cleanNeedle);
  }
  // Word-boundary aware match for Latin/Vietnamese terms (supports diacritics)
  const escaped = escapeRegExp(cleanNeedle);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu');
  return pattern.test(haystack);
}

function normalizeForTokenMatch(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const COMMON_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'have', 'been', 'will', 'are', 'was',
  'của', 'cho', 'với', 'các', 'những', 'được', 'trong', 'người', 'bệnh', 'này', 'đang', 'một', 'hãy',
  'tôi', 'bạn', 'khi', 'như', 'về', 'tại', 'theo', 'cần', 'dịch', 'nói', 'tiếng', 'việt', 'anh',
]);

/**
 * Selects ONLY glossary terms that actually match or meaningfully overlap with `sourceText`
 * so the LLM uses exact hospital terminology without ever hallucinating unrelated glossary items.
 */
export function selectRelevantGlossaryTerms(params: {
  sourceText: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  terms: GlossaryTerm[];
  maxTerms?: number;
}): GlossaryTerm[] {
  const { sourceText, sourceLang, targetLang, terms, maxTerms = 24 } = params;
  const cleanSource = sourceText.trim();
  if (!cleanSource || terms.length === 0) return [];

  const foreignLang: ForeignLanguageCode | null =
    sourceLang !== 'vi' ? sourceLang : targetLang !== 'vi' ? targetLang : null;
  const pool = foreignLang ? terms.filter((t) => t.language === foreignLang) : terms;

  const normSource = normalizeForTokenMatch(cleanSource);
  const sourceTokens = new Set(
    normSource
      .split(' ')
      .filter((w) => w.length >= 3 && !COMMON_STOP_WORDS.has(w))
  );

  const exactHits: GlossaryTerm[] = [];
  const partialHits: Array<{ term: GlossaryTerm; score: number }> = [];

  for (const term of pool) {
    const primary = sourceLang === 'vi' ? term.vietnameseTerm : term.sourceTerm;
    const secondary = sourceLang === 'vi' ? term.sourceTerm : term.vietnameseTerm;

    if (
      containsTerm(cleanSource, primary) ||
      containsTerm(cleanSource, secondary) ||
      (term.abbreviation ? containsTerm(cleanSource, term.abbreviation) : false)
    ) {
      exactHits.push(term);
      continue;
    }

    // For CJK source text, check substring overlap of >= 2 chars
    if (isCjkTerm(cleanSource) && isCjkTerm(primary)) {
      let overlap = 0;
      for (let i = 0; i <= primary.length - 2; i++) {
        if (cleanSource.includes(primary.slice(i, i + 2))) overlap++;
      }
      if (overlap >= 2) {
        partialHits.push({ term, score: overlap });
      }
      continue;
    }

    if (sourceTokens.size === 0) continue;
    const termTokens = normalizeForTokenMatch(`${primary} ${term.abbreviation ?? ''}`)
      .split(' ')
      .filter((w) => w.length >= 3 && !COMMON_STOP_WORDS.has(w));
    if (termTokens.length === 0) continue;

    let matchedCount = 0;
    for (const tok of termTokens) {
      if (sourceTokens.has(tok)) matchedCount++;
    }
    const coverage = matchedCount / termTokens.length;
    // Require strong coverage (>= 65% of the term's meaningful tokens, and at least 2 tokens for multi-word terms)
    // so common syllables like "hội" + "hấp" in "hội thảo ... hô hấp" never pull in unrelated ARDS terms.
    if (
      (termTokens.length >= 2 && matchedCount >= 2 && coverage >= 0.65) ||
      (termTokens.length === 1 && matchedCount === 1 && termTokens[0].length >= 4)
    ) {
      partialHits.push({ term, score: coverage + matchedCount * 0.1 });
    }
  }

  partialHits.sort((a, b) => b.score - a.score);
  const selected = [...exactHits];
  for (const item of partialHits) {
    if (selected.length >= maxTerms) break;
    selected.push(item.term);
  }
  return selected.slice(0, maxTerms);
}

export interface RecentContextSegment {
  sourceText: string;
  translatedText: string;
}

/**
 * Pure verbatim Speech-to-Text prompt with optional tightly-constrained spelling hotwords
 * and recent continuity tail so proper nouns (e.g. VPBank, hospital directors) are spelled accurately
 * without ever hallucinating unspoken words or unrelated medical terms.
 */
export function buildVerbatimTranscriptionPrompt(
  sourceLang: LanguageCode,
  options?: {
    hotwords?: string;
    recentContext?: RecentContextSegment[];
  }
): string {
  const meta = LANGUAGES[sourceLang];
  const lines: string[] = [
    `Nghe đoạn âm thanh và chép lại CHÍNH XÁC NGUYÊN VĂN những gì người nói thực sự phát âm bằng ${meta.nameVi} (${meta.nativeName}).`,
    'QUY TẮC BẮT BUỘC (KHÔNG ĐƯỢC VI PHẠM):',
    '1. CHỈ chép đúng các từ bạn thực sự nghe rõ trong đoạn âm thanh. TUYỆT ĐỐI KHÔNG tự bịa thêm từ, KHÔNG đoán tiếp câu, KHÔNG thêm ví dụ, KHÔNG tự chèn thuật ngữ nếu người nói không phát âm.',
    '2. Nếu người nói nói câu ngắn hoặc thông thường (ví dụ: "xin chào", "hãy thử dịch cho tôi..."), chép nguyên văn đúng như vậy.',
    '3. Nếu đoạn âm thanh chỉ là im lặng, tiếng quạt, tiếng ồn nền, tiếng thở hoặc không có giọng nói rõ ràng, BẮT BUỘC trả về đúng chuỗi rỗng (không viết gì cả).',
    '4. KHÔNG dịch sang ngôn ngữ khác, KHÔNG thêm ngoặc kép, KHÔNG thêm giải thích hay ký hiệu như [im lặng] / (tiếng ồn).',
  ];

  const cleanHotwords = (options?.hotwords ?? '').trim().slice(0, 600);
  if (cleanHotwords) {
    lines.push(
      `5. Gợi ý chính tả tên riêng / từ khóa sự kiện (CHỈ dùng để viết đúng chính tả khi bạn THỰC SỰ nghe thấy âm tương ứng trong đoạn thu, TUYỆT ĐỐI KHÔNG tự chèn nếu người nói không đọc): ${cleanHotwords}`
    );
  }

  const recent = (options?.recentContext ?? []).slice(-2);
  if (recent.length > 0) {
    const tail = recent
      .map((r) => r.sourceText.trim())
      .filter(Boolean)
      .join(' ')
      .slice(-180);
    if (tail) {
      lines.push(
        `6. Phần câu vừa dứt ngay trước đó (CHỈ để hiểu mạch nối chữ nếu bị cắt ở đầu câu — KHÔNG lặp lại phần này trong kết quả): "...${tail}"`
      );
    }
  }

  return lines.join('\n');
}

/**
 * Compact prompt (<= ~200 chars of proper nouns + last spoken tail) specifically tuned for
 * Groq / OpenAI Whisper `prompt` parameter to dramatically boost proper-noun spelling accuracy
 * without triggering Whisper hallucinations.
 */
export function buildWhisperPrompt(options?: {
  hotwords?: string;
  recentContext?: RecentContextSegment[];
}): string {
  const parts: string[] = [];
  const cleanHotwords = (options?.hotwords ?? '').replace(/\s+/g, ' ').trim();
  if (cleanHotwords) {
    parts.push(cleanHotwords.slice(0, 260));
  }
  const lastSrc = (options?.recentContext ?? [])
    .slice(-1)
    .map((r) => r.sourceText.trim())
    .filter(Boolean)[0];
  if (lastSrc) {
    parts.push(lastSrc.slice(-140));
  }
  return parts.join('. ').trim().slice(0, 420);
}

/**
 * Filters out silence markers, noise placeholders, or punctuation-only transcripts.
 */
export function sanitizeVerbatimTranscript(raw: string): string {
  const cleaned = raw
    .replace(/^["'「『]+|["'」』]+$/g, '')
    .replace(/\[(?:silence|im lặng|tiếng ồn|noise|music|inaudible|unintelligible|blank_audio)[^\]]*\]/gi, '')
    .replace(/\((?:silence|im lặng|tiếng ồn|noise|music|inaudible|không có giọng nói)[^)]*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  // Reject outputs containing only punctuation or non-letter noise
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return '';
  // Reject common refusal / empty-audio commentary echoes
  if (
    /^(không có giọng nói|không nghe thấy|chỉ có tạp âm|im lặng|no speech|silence|empty|n\/a|none)\.?$/i.test(
      cleaned
    )
  ) {
    return '';
  }
  return cleaned;
}

/**
 * Layer 1: Builds a structured medical interpreter system instruction.
 * Supports relevant glossary injection, conference session hotwords, and a 2-sentence rolling context
 * so segmented speeches stay coherent, keep proper nouns consistent, and clean up spoken disfluencies.
 */
export function buildMedicalSystemInstruction(params: {
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  terms: GlossaryTerm[];
  sourceText?: string;
  maxTerms?: number;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
}): string {
  const {
    sourceLang,
    targetLang,
    terms,
    sourceText,
    maxTerms = 180,
    hotwords,
    recentContext,
  } = params;
  const sourceMeta = LANGUAGES[sourceLang];
  const targetMeta = LANGUAGES[targetLang];

  const foreignLang: ForeignLanguageCode | null =
    sourceLang !== 'vi' ? sourceLang : targetLang !== 'vi' ? targetLang : null;

  const relevantTerms =
    typeof sourceText === 'string'
      ? selectRelevantGlossaryTerms({
          sourceText,
          sourceLang,
          targetLang,
          terms,
          maxTerms: Math.min(maxTerms, 24),
        })
      : foreignLang
        ? terms.filter((t) => t.language === foreignLang).slice(0, maxTerms)
        : terms.slice(0, maxTerms);

  const directionArrow =
    sourceLang === 'vi'
      ? `Tiếng Việt → ${targetMeta.nameVi}`
      : `${sourceMeta.nameVi} → ${targetMeta.nameVi}`;

  const lines: string[] = [
    'Bạn là phiên dịch viên hội thảo Y khoa & sự kiện quốc tế chuyên nghiệp (chuyên sâu Nhi khoa, Hồi sức và Quản trị bệnh viện).',
    `Nhiệm vụ: Dịch CHÍNH XÁC, TRUNG THÀNH NGUYÊN NGHĨA và TỰ NHIÊN theo chiều: ${directionArrow}.`,
    'Quy tắc bắt buộc:',
    '1. Chỉ trả về đúng bản dịch của câu hiện tại — KHÔNG giải thích, KHÔNG bình luận, KHÔNG thêm lời chào, KHÔNG lặp lại câu trước trong phần ngữ cảnh.',
    '2. TUYỆT ĐỐI KHÔNG tự bịa thêm ý mới, KHÔNG thêm ví dụ hay thuật ngữ nếu câu gốc không nhắc tới.',
    '3. Giữ nguyên đơn vị đo lâm sàng (mg/kg, ml/kg/h, mmHg, SpO2, FiO2, cmH2O), tên thuốc quốc tế và chỉ số xét nghiệm nếu có trong câu gốc.',
    '4. Tự động làm gọn các từ lặp ngập ngừng vô nghĩa của văn nói (như "ờ", "à", "cái cái", "bước bước", "kính kính chúc") để câu dịch tự nhiên, chuyên nghiệp nhưng giữ đủ 100% nội dung.',
    '5. Giữ mạch văn liền lạc với câu liền trước (nếu câu trước bị ngắt dở, hãy nối đúng chủ ngữ/tân ngữ đang nói tới) và thống nhất một cách dịch tên cơ quan/nhân vật xuyên suốt phiên.',
    '6. Nếu câu gốc có từ bị nhận diện hơi méo âm do micro (nhưng khớp rõ với ngữ cảnh hội thảo hoặc danh sách tên riêng bên dưới), hãy hiểu đúng nghĩa thực tế trong hội thảo thay vì dịch máy móc từng chữ vô nghĩa.',
  ];

  const cleanHotwords = (hotwords ?? '').trim().slice(0, 600);
  if (cleanHotwords) {
    lines.push('--- TÊN RIÊNG & NGỮ CẢNH BUỔI HỘI THẢO ---');
    lines.push(cleanHotwords);
    lines.push('--- HẾT NGỮ CẢNH ---');
  }

  const recent = (recentContext ?? []).slice(-2).filter((r) => r.sourceText.trim() || r.translatedText.trim());
  if (recent.length > 0) {
    lines.push('--- NGỮ CẢNH 1-2 CÂU LIỀN TRƯỚC (CHỈ ĐỂ THAM CHIẾU MẠCH VĂN, KHÔNG DỊCH LẠI) ---');
    for (const seg of recent) {
      lines.push(`Gốc trước: ${seg.sourceText.trim().slice(-220)}`);
      if (seg.translatedText.trim()) {
        lines.push(`Dịch trước: ${seg.translatedText.trim().slice(-220)}`);
      }
    }
    lines.push('--- HẾT NGỮ CẢNH TRƯỚC ---');
  }

  if (relevantTerms.length > 0) {
    lines.push(
      '7. Nếu (và CHỈ NẾU) câu gốc thực sự có nhắc tới thuật ngữ dưới đây, hãy dùng đúng bản dịch tương ứng:'
    );
    lines.push('--- TỪ ĐIỂN THAM CHIẾU ---');
    for (const term of relevantTerms) {
      const abbr = term.abbreviation ? ` [${term.abbreviation}]` : '';
      if (sourceLang === 'vi') {
        lines.push(`- "${term.vietnameseTerm}" => "${term.sourceTerm}"${abbr}`);
      } else {
        lines.push(`- "${term.sourceTerm}"${abbr} => "${term.vietnameseTerm}"`);
      }
    }
    lines.push('--- HẾT TỪ ĐIỂN ---');
  }

  return lines.join('\n');
}

/**
 * Single-pass Audio -> Bilingual JSON prompt for low-latency Gemini audio mode:
 * Cuts round-trip network latency nearly in half by transcribing verbatim AND translating
 * in a single structured response while maintaining strict anti-hallucination guards.
 */
export function buildSinglePassAudioBilingualPrompt(params: {
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  hotwords?: string;
  recentContext?: RecentContextSegment[];
}): string {
  const srcMeta = LANGUAGES[params.sourceLang];
  const dstMeta = LANGUAGES[params.targetLang];
  const lines: string[] = [
    `Nghe đoạn âm thanh bằng ${srcMeta.nameVi} (${srcMeta.nativeName}) và thực hiện ĐỒNG THỜI 2 việc rồi trả về ĐÚNG 1 đối tượng JSON duy nhất: {"sourceText": "...", "translatedText": "..."}.`,
    'QUY TẮC BẮT BUỘC:',
    `1. "sourceText": Chép chính xác những gì người nói thực sự phát âm bằng ${srcMeta.nameVi}. KHÔNG bịa thêm từ, KHÔNG lặp lại câu trước.`,
    `2. "translatedText": Dịch chuẩn xác, tự nhiên, trang trọng sang ${dstMeta.nameVi} (${dstMeta.nativeName}), tự lược từ ngập ngừng lặp vô nghĩa ("ờ", "à", "cái cái") và nối đúng mạch ngữ cảnh với câu liền trước (nếu câu trước bị ngắt dở).`,
    '3. Nếu đoạn âm thanh chỉ là im lặng, tiếng quạt, tiếng ồn nền hoặc không có giọng nói rõ ràng, BẮT BUỘC trả về đúng: {"sourceText": "", "translatedText": ""}.',
    '4. CHỈ trả về JSON hợp lệ, KHÔNG bọc markdown ```json, KHÔNG giải thích thêm.',
  ];

  const cleanHotwords = (params.hotwords ?? '').trim().slice(0, 600);
  if (cleanHotwords) {
    lines.push(
      `5. Gợi ý tên riêng / thuật ngữ sự kiện (CHỈ dùng để viết đúng chính tả và dịch thống nhất khi thực sự nghe thấy, tuyệt đối không tự bịa): ${cleanHotwords}`
    );
  }

  const recent = (params.recentContext ?? []).slice(-2).filter((r) => r.sourceText.trim());
  if (recent.length > 0) {
    lines.push('6. Ngữ cảnh 1-2 câu vừa nói trước đó (CHỈ để nối mạch câu & thống nhất tên riêng, KHÔNG lặp lại):');
    for (const seg of recent) {
      lines.push(`- Gốc trước: ${seg.sourceText.trim().slice(-200)}`);
      if (seg.translatedText.trim()) {
        lines.push(`- Dịch trước: ${seg.translatedText.trim().slice(-200)}`);
      }
    }
  }

  return lines.join('\n');
}

/**
 * Safely parses single-pass JSON bilingual output (tolerates accidental markdown fences).
 */
export function parseSinglePassBilingualResponse(raw: string): {
  sourceText: string;
  translatedText: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { sourceText: '', translatedText: '' };

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const startIdx = unfenced.indexOf('{');
  const endIdx = unfenced.lastIndexOf('}');
  const jsonCandidate =
    startIdx >= 0 && endIdx > startIdx ? unfenced.slice(startIdx, endIdx + 1) : unfenced;

  try {
    const parsed = JSON.parse(jsonCandidate) as {
      sourceText?: unknown;
      translatedText?: unknown;
      source?: unknown;
      translation?: unknown;
    };
    const rawSource =
      typeof parsed.sourceText === 'string'
        ? parsed.sourceText
        : typeof parsed.source === 'string'
          ? parsed.source
          : '';
    const rawTranslated =
      typeof parsed.translatedText === 'string'
        ? parsed.translatedText
        : typeof parsed.translation === 'string'
          ? parsed.translation
          : '';
    const sourceText = sanitizeVerbatimTranscript(rawSource);
    if (!sourceText) {
      return { sourceText: '', translatedText: '' };
    }
    const translatedText = sanitizeVerbatimTranscript(rawTranslated) || rawTranslated.trim();
    return { sourceText, translatedText };
  } catch {
    return { sourceText: '', translatedText: '' };
  }
}

/**
 * Layer 2: Detects medical glossary terms appearing in either source or translated text
 * so the UI can highlight them and display instant reference cards.
 */
export function matchGlossaryTerms(params: {
  sourceText: string;
  translatedText: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  terms: GlossaryTerm[];
}): MatchedGlossaryTerm[] {
  const { sourceText, translatedText, sourceLang, targetLang, terms } = params;
  if (!sourceText.trim() && !translatedText.trim()) return [];

  const foreignLang: ForeignLanguageCode | null =
    sourceLang !== 'vi' ? sourceLang : targetLang !== 'vi' ? targetLang : null;

  const candidates = foreignLang ? terms.filter((t) => t.language === foreignLang) : terms;
  const matched: MatchedGlossaryTerm[] = [];
  const seen = new Set<string>();

  for (const term of candidates) {
    if (seen.has(term.id)) continue;

    const hitSource =
      containsTerm(sourceText, term.sourceTerm) ||
      (term.abbreviation ? containsTerm(sourceText, term.abbreviation) : false) ||
      containsTerm(sourceText, term.vietnameseTerm);

    const hitTarget =
      containsTerm(translatedText, term.vietnameseTerm) ||
      containsTerm(translatedText, term.sourceTerm) ||
      (term.abbreviation ? containsTerm(translatedText, term.abbreviation) : false);

    if (hitSource || hitTarget) {
      seen.add(term.id);
      matched.push({
        termId: term.id,
        sourceTerm: term.sourceTerm,
        vietnameseTerm: term.vietnameseTerm,
        abbreviation: term.abbreviation,
        notes: term.notes,
        language: term.language,
      });
    }
  }

  // Sort longer terms first for clean non-overlapping UI highlighting
  return matched.sort((a, b) => b.sourceTerm.length - a.sourceTerm.length);
}
