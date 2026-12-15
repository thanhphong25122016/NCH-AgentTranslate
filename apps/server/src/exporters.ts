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
import { readSheet, type CellValue } from 'read-excel-file/node';
import writeXlsxFile, { type Row as WriteExcelRow } from 'write-excel-file/node';
import {
  LANGUAGES,
  MAX_GLOSSARY_ABBR_LENGTH,
  MAX_GLOSSARY_CELL_LENGTH,
  MAX_GLOSSARY_COLS,
  MAX_GLOSSARY_FILE_BYTES,
  MAX_GLOSSARY_ROWS,
  neutralizeSpreadsheetFormula,
  sanitizeImportedSpreadsheetCell,
  type ConferenceSession,
  type ForeignLanguageCode,
  type GlossaryTerm,
  type TranscriptSegment,
} from '@nch/shared';

const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 30 * 1024 * 1024;
const MAX_ZIP_COMPRESSION_RATIO = 100;

function normalizeLanguageCode(raw: string): ForeignLanguageCode | null {
  const clean = raw.trim().toLowerCase();
  if (['en', 'eng', 'english', 'anh', 'tiếng anh', 'tieng anh'].includes(clean)) return 'en';
  if (['fr', 'fra', 'french', 'pháp', 'phap', 'tiếng pháp', 'tieng phap'].includes(clean)) return 'fr';
  if (['zh', 'cn', 'chinese', 'trung', 'trung quốc', 'tiếng trung', 'tieng trung'].includes(clean)) return 'zh';
  if (['ja', 'jp', 'japanese', 'nhật', 'nhat', 'nhật bản', 'tiếng nhật', 'tieng nhat'].includes(clean)) return 'ja';
  return null;
}

function isZipSignature(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  );
}

function isLegacyOle2Signature(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1
  );
}

/**
 * Inspects the ZIP Central Directory of an .xlsx buffer before decompression
 * to block ZIP bombs (excessive entry count, uncompressed size, or ratio) and Zip Slip paths.
 */
function validateXlsxZipSafety(buffer: Buffer): void {
  const minEocdOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('File Excel (.xlsx) không hợp lệ hoặc bị hỏng cấu trúc lưu trữ.');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0 || totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(
      `File Excel (.xlsx) có cấu trúc bất thường (${totalEntries} mục nén, giới hạn an toàn ${MAX_ZIP_ENTRIES}).`
    );
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new Error('File Excel (.xlsx) bị hỏng cấu trúc mục lục nén.');
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;
  let totalCompressed = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('File Excel (.xlsx) có bản ghi nén không hợp lệ.');
    }
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buffer.length) {
      throw new Error('File Excel (.xlsx) bị lỗi độ dài tên mục nén.');
    }
    const entryName = buffer.subarray(cursor + 46, nameEnd).toString('utf8');
    if (
      entryName.includes('..') ||
      entryName.startsWith('/') ||
      entryName.startsWith('\\') ||
      entryName.includes('\0')
    ) {
      throw new Error('File Excel (.xlsx) chứa đường dẫn nội bộ không an toàn.');
    }

    if (uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error('File Excel (.xlsx) vượt quá kích thước giải nén an toàn cho phép.');
    }
    totalUncompressed += uncompressedSize;
    totalCompressed += compressedSize;
    if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('File Excel (.xlsx) vượt quá tổng dung lượng giải nén an toàn cho phép.');
    }

    cursor = nameEnd + extraLen + commentLen;
  }

  if (
    totalUncompressed > 1024 * 1024 &&
    totalCompressed > 0 &&
    totalUncompressed / totalCompressed > MAX_ZIP_COMPRESSION_RATIO
  ) {
    throw new Error('File Excel (.xlsx) có tỷ lệ nén bất thường, bị chặn để bảo vệ máy chủ.');
  }
}

function cellValueToString(val: CellValue | null | undefined): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

/**
 * RFC 4180 compliant CSV parser supporting UTF-8 BOM, quoted fields (with embedded commas/newlines),
 * and comma or semicolon delimiters, with strict row and column limits.
 */
function parseCsvMatrix(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const delimiter = semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  const pushCell = () => {
    if (row.length < MAX_GLOSSARY_COLS) {
      row.push(cell);
    }
    cell = '';
  };

  const pushRow = () => {
    pushCell();
    if (row.some((c) => c.trim().length > 0)) {
      rows.push(row);
      if (rows.length > MAX_GLOSSARY_ROWS + 1) {
        throw new Error(
          `File vượt quá giới hạn tối đa ${MAX_GLOSSARY_ROWS} dòng thuật ngữ mỗi lần nhập. Vui lòng chia nhỏ file.`
        );
      }
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      pushRow();
    } else if (ch === '\n') {
      pushRow();
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    pushRow();
  }

  return rows;
}

export interface ParsedGlossaryRow {
  language: ForeignLanguageCode;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation?: string;
  notes?: string;
}

/**
 * Safely parses an uploaded .xlsx or .csv buffer into structured medical glossary rows.
 * Enforces file size, ZIP-bomb checks, row/column/cell-length limits, and Formula Injection sanitization.
 */
export async function parseGlossarySpreadsheet(
  buffer: Buffer,
  defaultLanguage: ForeignLanguageCode = 'en',
  filename?: string
): Promise<ParsedGlossaryRow[]> {
  if (!buffer || buffer.length === 0) {
    throw new Error('File tải lên trống, không có dữ liệu thuật ngữ.');
  }
  if (buffer.length > MAX_GLOSSARY_FILE_BYTES) {
    throw new Error(
      `File từ điển vượt quá giới hạn dung lượng an toàn (tối đa ${Math.round(
        MAX_GLOSSARY_FILE_BYTES / (1024 * 1024)
      )} MB).`
    );
  }

  const lowerName = (filename ?? '').trim().toLowerCase();
  if (lowerName.endsWith('.xls') || isLegacyOle2Signature(buffer)) {
    throw new Error(
      'Định dạng Excel cũ (.xls) không được hỗ trợ để đảm bảo an toàn bảo mật. Vui lòng lưu lại dưới dạng Excel (.xlsx) hoặc CSV (UTF-8).'
    );
  }

  let matrix: string[][];
  if (isZipSignature(buffer)) {
    validateXlsxZipSafety(buffer);
    const rawRows = await readSheet(buffer, 1, { worker: false });
    if (rawRows.length > MAX_GLOSSARY_ROWS + 1) {
      throw new Error(
        `File vượt quá giới hạn tối đa ${MAX_GLOSSARY_ROWS} dòng thuật ngữ mỗi lần nhập. Vui lòng chia nhỏ file.`
      );
    }
    matrix = rawRows.map((r) => r.slice(0, MAX_GLOSSARY_COLS).map(cellValueToString));
  } else {
    if (lowerName.endsWith('.xlsx')) {
      throw new Error('File .xlsx không đúng định dạng Excel hợp lệ hoặc đã bị hỏng.');
    }
    if (buffer.includes(0x00)) {
      throw new Error('File tải lên không phải định dạng Excel (.xlsx) hoặc CSV (UTF-8) hợp lệ.');
    }
    matrix = parseCsvMatrix(buffer.toString('utf8'));
  }

  if (matrix.length < 2) return [];

  const headerRow = matrix[0].slice(0, MAX_GLOSSARY_COLS).map((h) => h.trim().toLowerCase());
  const dataRows = matrix.slice(1).filter((r) => r.some((c) => c.trim().length > 0));
  if (dataRows.length > MAX_GLOSSARY_ROWS) {
    throw new Error(
      `File vượt quá giới hạn tối đa ${MAX_GLOSSARY_ROWS} dòng thuật ngữ mỗi lần nhập. Vui lòng chia nhỏ file.`
    );
  }

  const findCol = (candidates: string[]): number =>
    headerRow.findIndex((h) => candidates.some((c) => h === c || h.includes(c)));

  const langIdx = findCol(['language', 'lang', 'ngôn ngữ', 'ngon ngu', 'mã ngôn ngữ']);
  const sourceIdx = findCol([
    'sourceterm',
    'source_term',
    'source',
    'thuật ngữ gốc',
    'thuat ngu goc',
    'từ gốc',
    'term',
  ]);
  const viIdx = findCol([
    'vietnameseterm',
    'vietnamese_term',
    'vietnamese',
    'tiếng việt',
    'tieng viet',
    'nghĩa tiếng việt',
    'bản dịch',
    'translation',
  ]);
  const abbrIdx = findCol(['abbreviation', 'abbr', 'viết tắt', 'viet tat']);
  const notesIdx = findCol(['notes', 'note', 'ghi chú', 'ghi chu', 'chú thích', 'mô tả']);

  if (sourceIdx < 0 || viIdx < 0) {
    return [];
  }

  const results: ParsedGlossaryRow[] = [];

  for (const row of dataRows) {
    const langRaw =
      langIdx >= 0
        ? sanitizeImportedSpreadsheetCell(row[langIdx] ?? '', 64)
        : '';
    const sourceTerm = sanitizeImportedSpreadsheetCell(
      row[sourceIdx] ?? '',
      MAX_GLOSSARY_CELL_LENGTH
    );
    const vietnameseTerm = sanitizeImportedSpreadsheetCell(
      row[viIdx] ?? '',
      MAX_GLOSSARY_CELL_LENGTH
    );
    const abbreviation =
      abbrIdx >= 0
        ? sanitizeImportedSpreadsheetCell(row[abbrIdx] ?? '', MAX_GLOSSARY_ABBR_LENGTH)
        : '';
    const notes =
      notesIdx >= 0
        ? sanitizeImportedSpreadsheetCell(row[notesIdx] ?? '', MAX_GLOSSARY_CELL_LENGTH)
        : '';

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

function buildSafeGlossaryWorkbook(
  sheetName: string,
  rows: Array<{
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
    [
      { type: String, value: 'Ngôn ngữ (en/fr/zh/ja)', ...headerStyle },
      { type: String, value: 'Thuật ngữ gốc', ...headerStyle },
      { type: String, value: 'Bản dịch Tiếng Việt', ...headerStyle },
      { type: String, value: 'Viết tắt', ...headerStyle },
      { type: String, value: 'Ghi chú lâm sàng', ...headerStyle },
    ],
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
  return buildSafeGlossaryWorkbook('Mau_TuDien_YKhoa', [
    {
      language: 'en',
      sourceTerm: 'Tetralogy of Fallot',
      vietnameseTerm: 'Tứ chứng Fallot',
      abbreviation: 'TOF',
      notes: 'Bệnh tim bẩm sinh tím thường gặp ở trẻ em',
    },
    {
      language: 'fr',
      sourceTerm: 'Réanimation pédiatrique',
      vietnameseTerm: 'Hồi sức tích cực Nhi khoa (PICU)',
      abbreviation: 'PICU',
      notes: 'Khoa hồi sức nhi',
    },
    {
      language: 'zh',
      sourceTerm: '体外膜肺氧合',
      vietnameseTerm: 'Trao đổi oxy qua màng ngoài cơ thể (ECMO)',
      abbreviation: 'ECMO',
      notes: 'Hỗ trợ tim phổi nhân tạo',
    },
    {
      language: 'ja',
      sourceTerm: '川崎病',
      vietnameseTerm: 'Bệnh Kawasaki',
      abbreviation: '',
      notes: 'Viêm mạch máu hệ thống cấp ở trẻ em',
    },
  ]);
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
