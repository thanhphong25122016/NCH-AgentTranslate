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

/**
 * Layer 1: Builds a structured medical interpreter system instruction
 * injecting active specialty glossary terms for Gemini Live / OpenAI / Claude / Grok.
 */
export function buildMedicalSystemInstruction(params: {
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  terms: GlossaryTerm[];
  maxTerms?: number;
}): string {
  const { sourceLang, targetLang, terms, maxTerms = 180 } = params;
  const sourceMeta = LANGUAGES[sourceLang];
  const targetMeta = LANGUAGES[targetLang];

  // Filter glossary terms relevant to the active foreign language pair
  const foreignLang: ForeignLanguageCode | null =
    sourceLang !== 'vi' ? sourceLang : targetLang !== 'vi' ? targetLang : null;

  const relevantTerms = foreignLang
    ? terms.filter((t) => t.language === foreignLang).slice(0, maxTerms)
    : terms.slice(0, maxTerms);

  const directionArrow =
    sourceLang === 'vi'
      ? `${targetMeta.nameVi} ↔ Tiếng Việt (dịch từ Tiếng Việt sang ${targetMeta.nameVi})`
      : `${sourceMeta.nameVi} → ${targetMeta.nameVi}`;

  const lines: string[] = [
    'Bạn là một phiên dịch viên hội thảo Y khoa chuyên nghiệp (đặc biệt chuyên sâu Nhi khoa và Hồi sức cấp cứu).',
    `Nhiệm vụ: Phiên dịch chính xác, mạch lạc, văn phong học thuật y học theo chiều: ${directionArrow}.`,
    'Quy tắc bắt buộc:',
    '1. Chỉ trả về bản dịch chính xác — KHÔNG giải thích thừa, KHÔNG bình luận, KHÔNG thêm lời chào.',
    '2. Giữ nguyên đơn vị đo lâm sàng (mg/kg, ml/kg/h, mmHg, SpO2, FiO2, cmH2O), tên thuốc quốc tế và chỉ số xét nghiệm.',
    '3. Tuân thủ nghiêm ngặt bảng thuật ngữ chuyên môn Y khoa dưới đây khi gặp từ tương ứng:',
  ];

  if (relevantTerms.length > 0) {
    lines.push('--- BẢNG THUẬT NGỮ Y KHOA ĐANG ÁP DỤNG ---');
    for (const term of relevantTerms) {
      const abbr = term.abbreviation ? ` [${term.abbreviation}]` : '';
      if (sourceLang === 'vi') {
        lines.push(`- "${term.vietnameseTerm}" => "${term.sourceTerm}"${abbr}`);
      } else {
        lines.push(`- "${term.sourceTerm}"${abbr} => "${term.vietnameseTerm}"`);
      }
    }
    lines.push('--- HẾT BẢNG THUẬT NGỮ ---');
  } else {
    lines.push('(Chưa có thuật ngữ tùy chỉnh bổ sung — sử dụng chuẩn thuật ngữ Y khoa quốc tế và Bộ Y tế Việt Nam.)');
  }

  return lines.join('\n');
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
