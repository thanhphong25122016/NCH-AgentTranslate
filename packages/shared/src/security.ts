import type { AIProviderId, ApiFormat, UserRole } from './types.js';

export const MIN_USER_PASSWORD_LENGTH = 8;
export const MIN_ADMIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

export const MAX_GLOSSARY_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_GLOSSARY_ROWS = 5000;
export const MAX_GLOSSARY_COLS = 30;
export const MAX_GLOSSARY_CELL_LENGTH = 500;
export const MAX_GLOSSARY_ABBR_LENGTH = 64;

export const OFFICIAL_AI_PROVIDERS: readonly AIProviderId[] = [
  'gemini',
  'openai',
  'claude',
  'grok',
  'groq',
];

const WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password123',
  'admin123',
  'admin1234',
  'admin12345',
  'admin@123',
  'admin@1234',
  'admin@2026',
  'qwerty123',
  'qwerty1234',
  'abc12345',
  'letmein123',
]);

export function isOfficialAiProvider(provider: AIProviderId): boolean {
  return (
    provider === 'gemini' ||
    provider === 'openai' ||
    provider === 'claude' ||
    provider === 'grok' ||
    provider === 'groq'
  );
}

/**
 * Returns true if an API key / gateway payload attempts to configure a third-party gateway
 * (provider === 'custom', any non-empty custom baseUrl, or an explicit custom apiFormat).
 */
export function hasThirdPartyGatewayConfig(input: {
  provider?: AIProviderId;
  baseUrl?: string | null;
  apiFormat?: ApiFormat;
}): boolean {
  if (input.provider === 'custom') return true;
  if (typeof input.baseUrl === 'string' && input.baseUrl.trim().length > 0) return true;
  if (input.apiFormat && input.apiFormat !== 'auto') return true;
  return false;
}

export interface PasswordValidationResult {
  ok: boolean;
  error?: string;
}

/**
 * Enforces minimum password policy consistently across Server, Standalone store, and Web UI:
 * - Admin accounts (and First-Run Admin Setup): >= 10 chars, must include uppercase, lowercase, and digit.
 * - Editor / Viewer accounts: >= 8 chars, must include at least one letter and one digit.
 * - Rejects common weak passwords and passwords matching the username.
 */
export function validatePasswordPolicy(
  password: string,
  options?: { role?: UserRole; username?: string }
): PasswordValidationResult {
  const raw = typeof password === 'string' ? password : '';
  const trimmed = raw.trim();
  const isAdmin = options?.role === 'admin';
  const minLen = isAdmin ? MIN_ADMIN_PASSWORD_LENGTH : MIN_USER_PASSWORD_LENGTH;

  if (!trimmed) {
    return { ok: false, error: 'Mật khẩu không được để trống.' };
  }
  if (raw.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Mật khẩu không được vượt quá ${MAX_PASSWORD_LENGTH} ký tự.`,
    };
  }
  if (trimmed.length < minLen) {
    return {
      ok: false,
      error: isAdmin
        ? `Mật khẩu Quản trị viên cần tối thiểu ${MIN_ADMIN_PASSWORD_LENGTH} ký tự (gồm chữ HOA, chữ thường và chữ số).`
        : `Mật khẩu cần tối thiểu ${MIN_USER_PASSWORD_LENGTH} ký tự (gồm chữ cái và chữ số).`,
    };
  }

  const lower = trimmed.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) {
    return {
      ok: false,
      error: 'Mật khẩu quá phổ biến và dễ đoán. Vui lòng chọn mật khẩu mạnh hơn.',
    };
  }

  const cleanUser = (options?.username ?? '').trim().toLowerCase();
  if (cleanUser && lower === cleanUser) {
    return {
      ok: false,
      error: 'Mật khẩu không được trùng với tên đăng nhập.',
    };
  }

  if (isAdmin) {
    const hasUpper = /[A-Z]/.test(trimmed);
    const hasLower = /[a-z]/.test(trimmed);
    const hasDigit = /\d/.test(trimmed);
    if (!hasUpper || !hasLower || !hasDigit) {
      return {
        ok: false,
        error:
          'Mật khẩu Quản trị viên phải có ít nhất 1 chữ HOA (A-Z), 1 chữ thường (a-z) và 1 chữ số (0-9).',
      };
    }
  } else {
    const hasLetter = /\p{L}/u.test(trimmed);
    const hasDigit = /\d/.test(trimmed);
    if (!hasLetter || !hasDigit) {
      return {
        ok: false,
        error: 'Mật khẩu cần bao gồm cả chữ cái và chữ số.',
      };
    }
  }

  return { ok: true };
}

const FORMULA_TRIGGER_RE = /^[\t\r\n ]*[=+\-@]/;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Neutralizes CSV / Excel Formula Injection (CWE-1236) on export by prefixing a single quote
 * whenever a cell begins with =, +, -, @ (or leading tab/CR followed by those triggers).
 */
export function neutralizeSpreadsheetFormula(value: string): string {
  const clean = value.replace(CONTROL_CHARS_RE, '');
  if (!clean) return '';
  if (FORMULA_TRIGGER_RE.test(clean) || /^[\t\r]/.test(clean)) {
    return `'${clean}`;
  }
  return clean;
}

/**
 * Sanitizes an imported spreadsheet cell (from .xlsx or .csv) against stored Formula Injection:
 * strips dangerous control characters and leading formula-trigger prefixes (=, +, -, @, leading tabs/CR,
 * or escaped single-quote before a formula trigger) and validates maximum cell length.
 */
export function sanitizeImportedSpreadsheetCell(
  rawValue: string,
  maxLength = MAX_GLOSSARY_CELL_LENGTH
): string {
  let clean = rawValue.replace(CONTROL_CHARS_RE, '').trim();
  if (!clean) return '';

  // Remove leading single-quote escape if followed by a formula trigger (from previously exported files)
  if (clean.startsWith("'") && FORMULA_TRIGGER_RE.test(clean.slice(1))) {
    clean = clean.slice(1).trim();
  }

  // Strip any leading formula trigger characters (=, +, -, @, tab, CR) so formulas are never stored
  while (clean.length > 0 && /^[=+\-@\t\r]/.test(clean)) {
    clean = clean.slice(1).trim();
  }

  if (clean.length > maxLength) {
    throw new Error(
      `Nội dung ô dữ liệu vượt quá giới hạn an toàn (${maxLength} ký tự). Vui lòng kiểm tra lại file nhập.`
    );
  }

  return clean;
}
