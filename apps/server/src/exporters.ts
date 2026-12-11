import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import * as XLSX from 'xlsx';
import {
  LANGUAGES,
  type ConferenceSession,
  type ForeignLanguageCode,
  type GlossaryTerm,
  type TranscriptSegment,
} from '@nch/shared';

function normalizeLanguageCode(raw: string): ForeignLanguageCode | null {
  const clean = raw.trim().toLowerCase();
  if (['en', 'eng', 'english', 'anh', 'tiếng anh', 'tieng anh'].includes(clean)) return 'en';
  if (['fr', 'fra', 'french', 'pháp', 'phap', 'tiếng pháp', 'tieng phap'].includes(clean)) return 'fr';
  if (['zh', 'cn', 'chinese', 'trung', 'trung quốc', 'tiếng trung', 'tieng trung'].includes(clean)) return 'zh';
  if (['ja', 'jp', 'japanese', 'nhật', 'nhat', 'nhật bản', 'tiếng nhật', 'tieng nhat'].includes(clean)) return 'ja';
  return null;
}

export interface ParsedGlossaryRow {
  language: ForeignLanguageCode;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation?: string;
  notes?: string;
}

/**
 * Parses uploaded .xlsx or .csv buffer into structured medical glossary rows.
 * Accepts flexible Vietnamese or English column headers.
 */
export function parseGlossarySpreadsheet(
  buffer: Buffer,
  defaultLanguage: ForeignLanguageCode = 'en'
): ParsedGlossaryRow[] {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  const results: ParsedGlossaryRow[] = [];

  for (const row of rawRows) {
    const entries = Object.entries(row).map(([k, v]) => [k.trim().toLowerCase(), String(v ?? '').trim()] as const);
    const pick = (candidates: string[]): string => {
      for (const [k, v] of entries) {
        if (candidates.some((c) => k === c || k.includes(c))) {
          if (v) return v;
        }
      }
      return '';
    };

    const langRaw = pick(['language', 'lang', 'ngôn ngữ', 'ngon ngu', 'mã ngôn ngữ']);
    const sourceTerm = pick(['sourceterm', 'source_term', 'source', 'thuật ngữ gốc', 'thuat ngu goc', 'từ gốc', 'term']);
    const vietnameseTerm = pick([
      'vietnameseterm',
      'vietnamese_term',
      'vietnamese',
      'tiếng việt',
      'tieng viet',
      'nghĩa tiếng việt',
      'bản dịch',
      'translation',
    ]);
    const abbreviation = pick(['abbreviation', 'abbr', 'viết tắt', 'viet tat']);
    const notes = pick(['notes', 'note', 'ghi chú', 'ghi chu', 'chú thích', 'mô tả']);

    if (!sourceTerm || !vietnameseTerm) continue;

    const language = (langRaw ? normalizeLanguageCode(langRaw) : null) ?? defaultLanguage;
    results.push({
      language,
      sourceTerm,
      vietnameseTerm,
      abbreviation: abbreviation || undefined,
      notes: notes || undefined,
    });
  }

  return results;
}

export function buildGlossaryExcelBuffer(terms: GlossaryTerm[]): Buffer {
  const rows = terms.map((t) => ({
    'Ngôn ngữ (en/fr/zh/ja)': t.language,
    'Thuật ngữ gốc': t.sourceTerm,
    'Bản dịch Tiếng Việt': t.vietnameseTerm,
    'Viết tắt': t.abbreviation ?? '',
    'Ghi chú lâm sàng': t.notes ?? '',
  }));

  const sheet = XLSX.utils.json_to_sheet(rows);
  sheet['!cols'] = [{ wch: 20 }, { wch: 36 }, { wch: 42 }, { wch: 16 }, { wch: 48 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'TuDienYKhoa');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

export function buildGlossaryTemplateBuffer(): Buffer {
  const sampleRows = [
    {
      'Ngôn ngữ (en/fr/zh/ja)': 'en',
      'Thuật ngữ gốc': 'Tetralogy of Fallot',
      'Bản dịch Tiếng Việt': 'Tứ chứng Fallot',
      'Viết tắt': 'TOF',
      'Ghi chú lâm sàng': 'Bệnh tim bẩm sinh tím thường gặp ở trẻ em',
    },
    {
      'Ngôn ngữ (en/fr/zh/ja)': 'fr',
      'Thuật ngữ gốc': 'Réanimation pédiatrique',
      'Bản dịch Tiếng Việt': 'Hồi sức tích cực Nhi khoa (PICU)',
      'Viết tắt': 'PICU',
      'Ghi chú lâm sàng': 'Khoa hồi sức nhi',
    },
    {
      'Ngôn ngữ (en/fr/zh/ja)': 'zh',
      'Thuật ngữ gốc': '体外膜肺氧合',
      'Bản dịch Tiếng Việt': 'Trao đổi oxy qua màng ngoài cơ thể (ECMO)',
      'Viết tắt': 'ECMO',
      'Ghi chú lâm sàng': 'Hỗ trợ tim phổi nhân tạo',
    },
    {
      'Ngôn ngữ (en/fr/zh/ja)': 'ja',
      'Thuật ngữ gốc': '川崎病',
      'Bản dịch Tiếng Việt': 'Bệnh Kawasaki',
      'Viết tắt': '',
      'Ghi chú lâm sàng': 'Viêm mạch máu hệ thống cấp ở trẻ em',
    },
  ];
  const sheet = XLSX.utils.json_to_sheet(sampleRows);
  sheet['!cols'] = [{ wch: 22 }, { wch: 34 }, { wch: 42 }, { wch: 14 }, { wch: 44 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Mau_TuDien_YKhoa');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

function formatClock(ms: number): string {
  const date = new Date(ms);
  return date.toTimeString().slice(0, 8);
}

function formatSrtTime(totalMs: number): string {
  const clamped = Math.max(0, totalMs);
  const hours = Math.floor(clamped / 3600000);
  const mins = Math.floor((clamped % 3600000) / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(
    secs
  ).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function buildSrtExport(segments: TranscriptSegment[]): string {
  if (segments.length === 0) return '';
  const baseMs = segments[0].timestampMs;
  return segments
    .map((seg, idx) => {
      const start = Math.max(0, seg.timestampMs - baseMs);
      const nextStart =
        idx + 1 < segments.length ? segments[idx + 1].timestampMs - baseMs : start + 4500;
      const end = Math.max(start + 1500, Math.min(nextStart, start + 8000));
      return [
        String(idx + 1),
        `${formatSrtTime(start)} --> ${formatSrtTime(end)}`,
        seg.translatedText,
        seg.sourceText ? `(${seg.sourceText})` : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
}

export function buildTextExport(session: ConferenceSession, segments: TranscriptSegment[]): string {
  const lines: string[] = [
    '============================================================',
    `BIÊN BẢN PHIÊN DỊCH HỘI THẢO Y KHOA — NCH-AgentTranslate`,
    '============================================================',
    `Tiêu đề: ${session.title}`,
    `Thời gian: ${new Date(session.createdAt).toLocaleString('vi-VN')}`,
    `Cặp ngôn ngữ: ${LANGUAGES[session.sourceLang].nameVi} -> ${LANGUAGES[session.targetLang].nameVi}`,
    `Động cơ AI: ${session.provider.toUpperCase()} (${session.engineMode})`,
    '',
  ];

  if (session.summaryMarkdown) {
    lines.push('--- TÓM TẮT HỘI THẢO (AI) ---', session.summaryMarkdown, '');
  }

  lines.push('--- NỘI DUNG PHIÊN DỊCH SONG NGỮ ---', '');
  for (const seg of segments) {
    const speaker = seg.speakerLabel ? ` [${seg.speakerLabel}]` : '';
    lines.push(`[${formatClock(seg.timestampMs)}]${speaker}`);
    if (seg.sourceText) {
      lines.push(`  Gốc (${LANGUAGES[seg.sourceLang].shortCode}): ${seg.sourceText}`);
    }
    lines.push(`  Dịch (${LANGUAGES[seg.targetLang].shortCode}): ${seg.translatedText}`);
    if (seg.matchedTerms.length > 0) {
      const termList = seg.matchedTerms
        .map((m) => `${m.sourceTerm} = ${m.vietnameseTerm}`)
        .join('; ');
      lines.push(`  Thuật ngữ Y khoa: ${termList}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export async function buildDocxExport(
  session: ConferenceSession,
  segments: TranscriptSegment[]
): Promise<Buffer> {
  const headerRow = new TableRow({
    tableHeader: true,
    children: [
      new TableCell({
        width: { size: 12, type: WidthType.PERCENTAGE },
        shading: { fill: '0F766E', type: ShadingType.CLEAR },
        children: [
          new Paragraph({
            children: [new TextRun({ text: 'Thời gian', bold: true, color: 'FFFFFF', size: 20 })],
          }),
        ],
      }),
      new TableCell({
        width: { size: 42, type: WidthType.PERCENTAGE },
        shading: { fill: '0F766E', type: ShadingType.CLEAR },
        children: [
          new Paragraph({
            children: [
              new TextRun({
                text: `Ngôn ngữ gốc (${LANGUAGES[session.sourceLang].nameVi})`,
                bold: true,
                color: 'FFFFFF',
                size: 20,
              }),
            ],
          }),
        ],
      }),
      new TableCell({
        width: { size: 46, type: WidthType.PERCENTAGE },
        shading: { fill: '0F766E', type: ShadingType.CLEAR },
        children: [
          new Paragraph({
            children: [
              new TextRun({
                text: `Bản dịch (${LANGUAGES[session.targetLang].nameVi})`,
                bold: true,
                color: 'FFFFFF',
                size: 20,
              }),
            ],
          }),
        ],
      }),
    ],
  });

  const dataRows = segments.map(
    (seg) =>
      new TableRow({
        children: [
          new TableCell({
            children: [
              new Paragraph({
                children: [new TextRun({ text: formatClock(seg.timestampMs), size: 18, color: '475569' })],
              }),
              ...(seg.speakerLabel
                ? [
                    new Paragraph({
                      children: [new TextRun({ text: seg.speakerLabel, bold: true, size: 18, color: '0F766E' })],
                    }),
                  ]
                : []),
            ],
          }),
          new TableCell({
            children: [
              new Paragraph({
                children: [new TextRun({ text: seg.sourceText || '—', size: 20, color: '334155' })],
              }),
            ],
          }),
          new TableCell({
            children: [
              new Paragraph({
                children: [new TextRun({ text: seg.translatedText, size: 21, bold: false, color: '0F172A' })],
              }),
              ...(seg.matchedTerms.length > 0
                ? [
                    new Paragraph({
                      spacing: { before: 60 },
                      children: [
                        new TextRun({
                          text: `Thuật ngữ: ${seg.matchedTerms
                            .map((m) => `${m.sourceTerm} → ${m.vietnameseTerm}`)
                            .join(' | ')}`,
                          italics: true,
                          size: 17,
                          color: '0F766E',
                        }),
                      ],
                    }),
                  ]
                : []),
            ],
          }),
        ],
      })
  );

  const summaryParagraphs: Paragraph[] = [];
  if (session.summaryMarkdown) {
    summaryParagraphs.push(
      new Paragraph({
        text: 'Tóm tắt Hội thảo (AI)',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 120 },
      })
    );
    for (const line of session.summaryMarkdown.split('\n')) {
      if (!line.trim()) continue;
      summaryParagraphs.push(
        new Paragraph({
          spacing: { after: 80 },
          children: [new TextRun({ text: line.replace(/\*\*/g, ''), size: 21 })],
        })
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({
                text: 'BIÊN BẢN PHIÊN DỊCH HỘI THẢO Y KHOA',
                bold: true,
                size: 32,
                color: '0F766E',
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
            children: [
              new TextRun({
                text: 'Hệ thống NCH-AgentTranslate',
                italics: true,
                size: 20,
                color: '64748B',
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 80 },
            children: [
              new TextRun({ text: 'Hội thảo: ', bold: true, size: 22 }),
              new TextRun({ text: session.title, size: 22 }),
            ],
          }),
          new Paragraph({
            spacing: { after: 80 },
            children: [
              new TextRun({ text: 'Thời gian: ', bold: true, size: 20 }),
              new TextRun({ text: new Date(session.createdAt).toLocaleString('vi-VN'), size: 20 }),
              new TextRun({ text: '   |   Cặp ngôn ngữ: ', bold: true, size: 20 }),
              new TextRun({
                text: `${LANGUAGES[session.sourceLang].nameVi} ↔ ${LANGUAGES[session.targetLang].nameVi}`,
                size: 20,
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 200 },
            children: [
              new TextRun({ text: 'Động cơ AI: ', bold: true, size: 20 }),
              new TextRun({ text: `${session.provider.toUpperCase()} (${session.engineMode})`, size: 20 }),
              new TextRun({ text: `   |   Tổng số đoạn dịch: ${segments.length}`, size: 20 }),
            ],
          }),
          ...summaryParagraphs,
          new Paragraph({
            text: 'Nội dung Phiên dịch Song ngữ',
            heading: HeadingLevel.HEADING_2,
            spacing: { before: 240, after: 120 },
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders: {
              top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
              insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
              insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
            },
            rows: [headerRow, ...dataRows],
          }),
        ],
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}
