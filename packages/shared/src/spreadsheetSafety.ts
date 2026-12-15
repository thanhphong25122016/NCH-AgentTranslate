import {
  MAX_GLOSSARY_ABBR_LENGTH,
  MAX_GLOSSARY_CELL_LENGTH,
  MAX_GLOSSARY_COLS,
  MAX_GLOSSARY_FILE_BYTES,
  MAX_GLOSSARY_ROWS,
  sanitizeImportedSpreadsheetCell,
} from './security.js';
import type { ForeignLanguageCode } from './types.js';

export const MAX_ZIP_ENTRIES = 200;
export const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 30 * 1024 * 1024;
export const MAX_ZIP_COMPRESSION_RATIO = 100;

export interface ParsedGlossaryRow {
  language: ForeignLanguageCode;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation?: string;
  notes?: string;
}

export const GLOSSARY_EXCEL_HEADERS = [
  'Ngôn ngữ (en/fr/zh/ja)',
  'Thuật ngữ gốc',
  'Bản dịch Tiếng Việt',
  'Viết tắt',
  'Ghi chú lâm sàng',
] as const;

export const GLOSSARY_TEMPLATE_ROWS: ReadonlyArray<{
  language: ForeignLanguageCode;
  sourceTerm: string;
  vietnameseTerm: string;
  abbreviation: string;
  notes: string;
}> = [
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
];

export function normalizeSpreadsheetLanguageCode(raw: string): ForeignLanguageCode | null {
  const clean = raw.trim().toLowerCase();
  if (['en', 'eng', 'english', 'anh', 'tiếng anh', 'tieng anh'].includes(clean)) return 'en';
  if (['fr', 'fra', 'french', 'pháp', 'phap', 'tiếng pháp', 'tieng phap'].includes(clean)) return 'fr';
  if (['zh', 'cn', 'chinese', 'trung', 'trung quốc', 'tiếng trung', 'tieng trung'].includes(clean)) return 'zh';
  if (['ja', 'jp', 'japanese', 'nhật', 'nhat', 'nhật bản', 'tiếng nhật', 'tieng nhat'].includes(clean)) return 'ja';
  return null;
}

export function isZipSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

export function isLegacyOle2Signature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

export function hasNulByte(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x00) return true;
  }
  return false;
}

/**
 * Pure Uint8Array / DataView ZIP Central Directory inspector (works identically in Node.js and Browsers).
 * Blocks ZIP bombs (excessive entry count, uncompressed size, or ratio) and Zip Slip path traversal
 * BEFORE any .xlsx decompression library touches the archive.
 */
export function validateXlsxZipSafety(bytes: Uint8Array): void {
  if (bytes.length < 22) {
    throw new Error('File Excel (.xlsx) không hợp lệ hoặc bị hỏng cấu trúc lưu trữ.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const minEocdOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;

  for (let i = bytes.length - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('File Excel (.xlsx) không hợp lệ hoặc bị hỏng cấu trúc lưu trữ.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries === 0 || totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(
      `File Excel (.xlsx) có cấu trúc bất thường (${totalEntries} mục nén, giới hạn an toàn ${MAX_ZIP_ENTRIES}).`
    );
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new Error('File Excel (.xlsx) bị hỏng cấu trúc mục lục nén.');
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;
  let totalCompressed = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('File Excel (.xlsx) có bản ghi nén không hợp lệ.');
    }
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > bytes.length) {
      throw new Error('File Excel (.xlsx) bị lỗi độ dài tên mục nén.');
    }
    const entryName = decoder.decode(bytes.subarray(cursor + 46, nameEnd));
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
    throw new Error('File Excel (.xlsx) có tỷ lệ nén bất thường, bị chặn để bảo vệ hệ thống.');
  }
}

/**
 * Validates raw file bytes before parsing as .xlsx or .csv:
 * enforces non-empty check, 5 MB file limit, legacy .xls / OLE2 block,
 * ZIP-bomb / Zip-Slip inspection for .xlsx, and binary NUL byte rejection for .csv.
 */
export function validateGlossaryFileEnvelope(
  bytes: Uint8Array,
  filename?: string
): 'xlsx' | 'csv' {
  if (!bytes || bytes.length === 0) {
    throw new Error('File tải lên trống, không có dữ liệu thuật ngữ.');
  }
  if (bytes.length > MAX_GLOSSARY_FILE_BYTES) {
    throw new Error(
      `File từ điển vượt quá giới hạn dung lượng an toàn (tối đa ${Math.round(
        MAX_GLOSSARY_FILE_BYTES / (1024 * 1024)
      )} MB).`
    );
  }

  const lowerName = (filename ?? '').trim().toLowerCase();
  if (lowerName.endsWith('.xls') || isLegacyOle2Signature(bytes)) {
    throw new Error(
      'Định dạng Excel cũ (.xls) không được hỗ trợ để đảm bảo an toàn bảo mật. Vui lòng lưu lại dưới dạng Excel (.xlsx) hoặc CSV (UTF-8).'
    );
  }

  if (isZipSignature(bytes)) {
    validateXlsxZipSafety(bytes);
    return 'xlsx';
  }

  if (lowerName.endsWith('.xlsx')) {
    throw new Error('File .xlsx không đúng định dạng Excel hợp lệ hoặc đã bị hỏng.');
  }
  if (hasNulByte(bytes)) {
    throw new Error('File tải lên không phải định dạng Excel (.xlsx) hoặc CSV (UTF-8) hợp lệ.');
  }
  return 'csv';
}

export function cellValueToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

/**
 * RFC 4180 compliant CSV parser supporting UTF-8 BOM, quoted fields (with embedded commas/newlines),
 * and comma or semicolon delimiters, with strict row and column limits.
 */
export function parseCsvMatrix(csvText: string): string[][] {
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

/**
 * Converts a normalized 2D string matrix (from .xlsx or .csv) into sanitized ParsedGlossaryRow items.
 * Enforces row/column/cell-length caps and strips Formula Injection payloads cleanly.
 */
export function parseGlossaryMatrix(
  matrix: string[][],
  defaultLanguage: ForeignLanguageCode = 'en'
): ParsedGlossaryRow[] {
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
      langIdx >= 0 ? sanitizeImportedSpreadsheetCell(row[langIdx] ?? '', 64) : '';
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

    const language = (langRaw ? normalizeSpreadsheetLanguageCode(langRaw) : null) ?? defaultLanguage;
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
