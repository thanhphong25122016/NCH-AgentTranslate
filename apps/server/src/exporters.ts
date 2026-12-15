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
import { readSheet } from 'read-excel-file/node';
import writeXlsxFile, { type Row as WriteExcelRow } from 'write-excel-file/node';
import {
  cellValueToString,
  GLOSSARY_EXCEL_HEADERS,
  GLOSSARY_TEMPLATE_ROWS,
  LANGUAGES,
  MAX_GLOSSARY_COLS,
  MAX_GLOSSARY_ROWS,
  neutralizeSpreadsheetFormula,
  parseCsvMatrix,
  parseGlossaryMatrix,
  validateGlossaryFileEnvelope,
  type ConferenceSession,
  type ForeignLanguageCode,
  type GlossaryTerm,
  type ParsedGlossaryRow,
  type TranscriptSegment,
} from '@nch/shared';

export type { ParsedGlossaryRow } from '@nch/shared';

/**
 * Safely parses an uploaded .xlsx or .csv buffer into structured medical glossary rows.
 * Enforces file size, ZIP-bomb checks, row/column/cell-length limits, and Formula Injection sanitization.
 */
export async function parseGlossarySpreadsheet(
  buffer: Buffer,
  defaultLanguage: ForeignLanguageCode = 'en',
  filename?: string
): Promise<ParsedGlossaryRow[]> {
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const kind = validateGlossaryFileEnvelope(bytes, filename);

  let matrix: string[][];
  if (kind === 'xlsx') {
    const rawRows = await readSheet(buffer, 1, { worker: false });
    if (rawRows.length > MAX_GLOSSARY_ROWS + 1) {
      throw new Error(
        `File vượt quá giới hạn tối đa ${MAX_GLOSSARY_ROWS} dòng thuật ngữ mỗi lần nhập. Vui lòng chia nhỏ file.`
      );
    }
    matrix = rawRows.map((r) => r.slice(0, MAX_GLOSSARY_COLS).map(cellValueToString));
  } else {
    matrix = parseCsvMatrix(buffer.toString('utf8'));
  }

  return parseGlossaryMatrix(matrix, defaultLanguage);
}

function buildSafeGlossaryWorkbook(
  sheetName: string,
  rows: ReadonlyArray<{
    language: string;
    sourceTerm: string;
    vietnameseTerm: string;
    abbreviation: string;
    notes: string;
  }>
): Promise<Buffer> {
  const headerStyle = {
    fontWeight: 'bold' as const,
    textColor: '#FFFFFF',
    backgroundColor: '#0F766E',
  };

  const sheetData: WriteExcelRow[] = [
    GLOSSARY_EXCEL_HEADERS.map((label) => ({ type: String, value: label, ...headerStyle })),
    ...rows.map(
      (r): WriteExcelRow => [
        { type: String, value: neutralizeSpreadsheetFormula(r.language) },
        { type: String, value: neutralizeSpreadsheetFormula(r.sourceTerm) },
        { type: String, value: neutralizeSpreadsheetFormula(r.vietnameseTerm) },
        { type: String, value: neutralizeSpreadsheetFormula(r.abbreviation) },
        { type: String, value: neutralizeSpreadsheetFormula(r.notes) },
      ]
    ),
  ];

  return writeXlsxFile(sheetData, {
    sheet: sheetName,
    columns: [{ width: 22 }, { width: 36 }, { width: 42 }, { width: 16 }, { width: 48 }],
  }).toBuffer();
}

export async function buildGlossaryExcelBuffer(terms: GlossaryTerm[]): Promise<Buffer> {
  return buildSafeGlossaryWorkbook(
    'TuDienYKhoa',
    terms.map((t) => ({
      language: t.language,
      sourceTerm: t.sourceTerm,
      vietnameseTerm: t.vietnameseTerm,
      abbreviation: t.abbreviation ?? '',
      notes: t.notes ?? '',
    }))
  );
}

export async function buildGlossaryTemplateBuffer(): Promise<Buffer> {
  return buildSafeGlossaryWorkbook('Mau_TuDien_YKhoa', GLOSSARY_TEMPLATE_ROWS);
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
