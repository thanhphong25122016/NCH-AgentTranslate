import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  AI_PROVIDER_CATALOG,
  clampSpeechTimingConfig,
  clampSttSlowThresholdMs,
  DEFAULT_DISPLAY_PREFERENCES,
  hasThirdPartyGatewayConfig,
  isValidTranslationQualityMode,
  normalizeClaudeModel,
  normalizeDisplayPreferences,
  normalizeGeminiModel,
  sanitizeCustomDisplayPresets,
  sanitizeSessionHotwords,
  SEED_GLOSSARY_CATEGORIES,
  SEED_GLOSSARY_TERMS,
  STT_SLOW_THRESHOLD_MS_DEFAULT,
  validatePasswordPolicy,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyHealthStatus,
  type ApiKeyPoolOverview,
  type ApiKeyScope,
  type AppSettings,
  type AuthSessionResponse,
  type ConferenceSession,
  type ContributionStatus,
  type DisplayPreferences,
  type DisplayPreset,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type GlossaryContribution,
  type GlossaryTerm,
  type LanguageCode,
  type ManagedApiKey,
  type MatchedGlossaryTerm,
  type NoiseSensitivity,
  type ProviderConfigStatus,
  type ProviderPoolCount,
  type SessionMode,
  type SpeechPacePreset,
  type TranscriptSegment,
  type TranslationQualityMode,
  type UserAccount,
  type UserRole,
} from '@nch/shared';
import {
  decryptSecret,
  encryptSecret,
  generateSessionToken,
  hashPassword,
  maskSecret,
  verifyPassword,
} from './crypto.js';

export const DEFAULT_ADMIN_USERNAME = 'admin';

export interface DecryptedKeyCandidate {
  id: string;
  scope: ApiKeyScope;
  label: string;
  provider: AIProviderId;
  apiKey: string;
  model: string;
  liveModel?: string;
  sttModel?: string;
  baseUrl?: string;
  apiFormat?: ApiFormat;
  status: ApiKeyHealthStatus;
  inCooldown: boolean;
}

interface DbApiKeyRow {
  id: string;
  scope: string;
  owner_user_id: string | null;
  provider: string;
  label: string;
  encrypted_key: string;
  model: string | null;
  base_url: string | null;
  api_format: string | null;
  enabled: number;
  priority: number;
  status: string;
  cooldown_until: string | null;
  last_error: string | null;
  last_used_at: string | null;
  usage_count: number;
  created_at: string;
}

interface StoredProviderSecret {
  encryptedKey?: string;
  model: string;
  liveModel?: string;
  sttModel?: string;
  baseUrl?: string;
}

interface StoredSettingsDoc {
  engineMode: AppSettings['engineMode'];
  liveProvider: AppSettings['liveProvider'];
  sttProvider: AppSettings['sttProvider'];
  groqSttEnabled: boolean;
  groqSttAutoFallback: boolean;
  sttSlowThresholdMs: number;
  translationProvider: AppSettings['translationProvider'];
  translationQualityMode: TranslationQualityMode;
  singlePassGeminiAudio: boolean;
  sessionHotwords: string;
  summaryProvider: AppSettings['summaryProvider'];
  enableTts: boolean;
  ttsVoice: string;
  ttsRate: number;
  speechPacePreset: SpeechPacePreset;
  silencePauseMs: number;
  maxUtteranceMs: number;
  noiseSensitivity: NoiseSensitivity;
  fontSizePx: number;
  ledTheme: 'dark' | 'light';
  displayPrefs: DisplayPreferences;
  customDisplayPresets: DisplayPreset[];
  saveHistoryLocally: boolean;
  allowClientKeyOverride: boolean;
  providers: Record<AIProviderId, StoredProviderSecret>;
}

interface DbUserRow {
  id: string;
  username: string;
  display_name: string;
  department: string | null;
  role: UserRole;
  password_hash: string;
  is_active: number;
  must_change_password: number;
  created_at: string;
  last_login_at: string | null;
}

function defaultSettingsDoc(): StoredSettingsDoc {
  const providers = {} as Record<AIProviderId, StoredProviderSecret>;
  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    const meta = AI_PROVIDER_CATALOG[id];
    providers[id] = {
      model: meta.defaultTextModel,
      liveModel: meta.defaultLiveModel,
      sttModel: meta.defaultSttModel,
      baseUrl: id === 'custom' ? 'https://api.kingofapi.store' : undefined,
    };
  }

  return {
    engineMode: 'live_direct',
    liveProvider: 'gemini',
    sttProvider: 'gemini',
    groqSttEnabled: false,
    groqSttAutoFallback: true,
    sttSlowThresholdMs: STT_SLOW_THRESHOLD_MS_DEFAULT,
    translationProvider: 'gemini',
    translationQualityMode: 'fast',
    singlePassGeminiAudio: true,
    sessionHotwords: '',
    summaryProvider: 'gemini',
    enableTts: false,
    ttsVoice: 'default',
    ttsRate: 1.0,
    speechPacePreset: 'balanced',
    silencePauseMs: 1050,
    maxUtteranceMs: 13000,
    noiseSensitivity: 'normal',
    fontSizePx: 26,
    ledTheme: 'dark',
    displayPrefs: { ...DEFAULT_DISPLAY_PREFERENCES },
    customDisplayPresets: [],
    saveHistoryLocally: true,
    allowClientKeyOverride: true,
    providers,
  };
}

function mapUserRow(row: DbUserRow): UserAccount {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    department: row.department ?? undefined,
    role: row.role,
    isActive: Boolean(row.is_active),
    mustChangePassword: Boolean(row.must_change_password),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at ?? undefined,
  };
}

export class TranslateDatabase {
  private readonly db: DatabaseSync;
  private readonly masterKey: Buffer;

  constructor(dbPath: string, masterKey: Buffer) {
    this.db = new DatabaseSync(dbPath);
    this.masterKey = masterKey;
    this.initSchema();
    this.seedDefaults();
  }

  close(): void {
    this.db.close();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        department TEXT,
        role TEXT NOT NULL DEFAULT 'viewer',
        password_hash TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        must_change_password INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE TABLE IF NOT EXISTS auth_sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

      CREATE TABLE IF NOT EXISTS glossary_categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        specialty TEXT NOT NULL DEFAULT 'Y khoa',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS glossary_terms (
        id TEXT PRIMARY KEY,
        category_id TEXT NOT NULL,
        language TEXT NOT NULL,
        source_term TEXT NOT NULL,
        vietnamese_term TEXT NOT NULL,
        abbreviation TEXT,
        notes TEXT,
        contributed_by_id TEXT,
        contributed_by_name TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (category_id) REFERENCES glossary_categories(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_glossary_terms_lang ON glossary_terms(language);
      CREATE INDEX IF NOT EXISTS idx_glossary_terms_cat ON glossary_terms(category_id);

      CREATE TABLE IF NOT EXISTS glossary_contributions (
        id TEXT PRIMARY KEY,
        category_id TEXT NOT NULL,
        language TEXT NOT NULL,
        source_term TEXT NOT NULL,
        vietnamese_term TEXT NOT NULL,
        abbreviation TEXT,
        notes TEXT,
        submitted_by_user_id TEXT,
        submitted_by_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        reviewed_by_user_id TEXT,
        reviewed_by_name TEXT,
        review_note TEXT,
        created_at TEXT NOT NULL,
        reviewed_at TEXT,
        FOREIGN KEY (category_id) REFERENCES glossary_categories(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_contributions_status ON glossary_contributions(status, created_at);

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        mode TEXT NOT NULL,
        source_lang TEXT NOT NULL,
        target_lang TEXT NOT NULL,
        provider TEXT NOT NULL,
        engine_mode TEXT NOT NULL,
        active_category_ids TEXT NOT NULL DEFAULT '[]',
        room_code TEXT,
        summary_markdown TEXT,
        created_at TEXT NOT NULL,
        ended_at TEXT
      );

      CREATE TABLE IF NOT EXISTS transcript_segments (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        timestamp_ms INTEGER NOT NULL,
        speaker_label TEXT,
        source_lang TEXT NOT NULL,
        target_lang TEXT NOT NULL,
        source_text TEXT NOT NULL,
        translated_text TEXT NOT NULL,
        is_final INTEGER NOT NULL DEFAULT 1,
        provider_used TEXT NOT NULL,
        latency_ms INTEGER,
        matched_terms_json TEXT NOT NULL DEFAULT '[]',
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_segments_session ON transcript_segments(session_id, sequence);

      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        owner_user_id TEXT,
        provider TEXT NOT NULL,
        label TEXT NOT NULL,
        encrypted_key TEXT NOT NULL,
        model TEXT,
        base_url TEXT,
        api_format TEXT NOT NULL DEFAULT 'auto',
        enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        cooldown_until TEXT,
        last_error TEXT,
        last_used_at TEXT,
        usage_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_api_keys_lookup
        ON api_keys(scope, owner_user_id, provider, enabled, priority);
    `);

    // Safe forward migration for existing databases
    this.ensureColumn('glossary_terms', 'contributed_by_id', 'TEXT');
    this.ensureColumn('glossary_terms', 'contributed_by_name', 'TEXT');
    this.ensureColumn('api_keys', 'api_format', "TEXT NOT NULL DEFAULT 'auto'");
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();

    // Seed initial Admin account ONLY when explicitly configured via NCH_ADMIN_PASSWORD.
    // Otherwise, the system starts in secure First-Run Admin Setup mode with no hardcoded default password.
    const userCount = this.db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
    if (userCount.c === 0) {
      const envPass = process.env.NCH_ADMIN_PASSWORD?.trim();
      if (envPass) {
        const adminUsername = (process.env.NCH_ADMIN_USERNAME || DEFAULT_ADMIN_USERNAME)
          .trim()
          .toLowerCase();
        if (!/^[a-z0-9._-]{3,32}$/.test(adminUsername)) {
          throw new Error(
            'Biến môi trường NCH_ADMIN_USERNAME không hợp lệ (chỉ gồm chữ thường, số, ., _, -, dài 3–32 ký tự).'
          );
        }
        const pwCheck = validatePasswordPolicy(envPass, { role: 'admin', username: adminUsername });
        if (!pwCheck.ok) {
          throw new Error(`Biến môi trường NCH_ADMIN_PASSWORD không đạt yêu cầu bảo mật: ${pwCheck.error}`);
        }

        this.db
          .prepare(
            `INSERT INTO users
             (id, username, display_name, department, role, password_hash, is_active, must_change_password, created_at)
             VALUES (?, ?, ?, ?, 'admin', ?, 1, 0, ?)`
          )
          .run(
            crypto.randomUUID(),
            adminUsername,
            'Quản trị viên Hệ thống',
            'Ban Quản trị NCH',
            hashPassword(envPass),
            now
          );
      }
    }

    const catCount = this.db.prepare('SELECT COUNT(*) as c FROM glossary_categories').get() as {
      c: number;
    };
    if (catCount.c === 0) {
      const insertCat = this.db.prepare(
        `INSERT INTO glossary_categories (id, name, description, specialty, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const cat of SEED_GLOSSARY_CATEGORIES) {
        insertCat.run(cat.id, cat.name, cat.description, cat.specialty, cat.enabled ? 1 : 0, now);
      }

      const insertTerm = this.db.prepare(
        `INSERT INTO glossary_terms
         (id, category_id, language, source_term, vietnamese_term, abbreviation, notes, contributed_by_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const term of SEED_GLOSSARY_TERMS) {
        insertTerm.run(
          crypto.randomUUID(),
          term.categoryId,
          term.language,
          term.sourceTerm,
          term.vietnameseTerm,
          term.abbreviation ?? null,
          term.notes ?? null,
          'Bộ mẫu Nhi khoa NCH',
          now,
          now
        );
      }
    }

    const settingsRow = this.db
      .prepare('SELECT value FROM kv_settings WHERE key = ?')
      .get('app_settings') as { value: string } | undefined;

    if (!settingsRow) {
      const doc = defaultSettingsDoc();
      const envKeys: Partial<Record<AIProviderId, string | undefined>> = {
        gemini: process.env.GEMINI_API_KEY,
        openai: process.env.OPENAI_API_KEY,
        claude: process.env.ANTHROPIC_API_KEY,
        grok: process.env.XAI_API_KEY,
        groq: process.env.GROQ_API_KEY,
      };
      for (const [provider, rawKey] of Object.entries(envKeys) as [AIProviderId, string | undefined][]) {
        if (rawKey?.trim()) {
          doc.providers[provider].encryptedKey = encryptSecret(rawKey.trim(), this.masterKey);
          if (provider === 'groq') {
            doc.groqSttEnabled = true;
          }
        }
      }
      this.saveSettingsDoc(doc);
    }

    // Migrate any legacy single server key in kv_settings into the multi-key admin pool
    const currentSettings = this.loadSettingsDoc();
    for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
      const enc = currentSettings.providers[id]?.encryptedKey;
      if (!enc) continue;
      const existingCount = this.db
        .prepare("SELECT COUNT(*) as c FROM api_keys WHERE scope = 'admin' AND provider = ?")
        .get(id) as { c: number };
      if (existingCount.c === 0) {
        this.db
          .prepare(
            `INSERT INTO api_keys
             (id, scope, owner_user_id, provider, label, encrypted_key, model, base_url, enabled, priority, status, usage_count, created_at)
             VALUES (?, 'admin', NULL, ?, ?, ?, ?, ?, 1, 0, 'active', 0, ?)`
          )
          .run(
            crypto.randomUUID(),
            id,
            `${AI_PROVIDER_CATALOG[id].name} Quản trị #1`,
            enc,
            currentSettings.providers[id].model || null,
            currentSettings.providers[id].baseUrl || null,
            now
          );
      }
    }
  }

  // ===================== AUTH & USER RBAC =====================

  needsAdminSetup(): boolean {
    const row = this.db
      .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'")
      .get() as { c: number };
    return Number(row.c) === 0;
  }

  hasDefaultAdminPendingPasswordChange(): boolean {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) as c FROM users
         WHERE role = 'admin' AND is_active = 1 AND must_change_password = 1`
      )
      .get() as { c: number };
    return Number(row.c) > 0;
  }

  setupInitialAdmin(input: {
    username: string;
    displayName?: string;
    department?: string;
    password: string;
  }): AuthSessionResponse {
    const username = input.username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      throw new Error('Tên đăng nhập chỉ gồm chữ thường, số, dấu chấm/gạch ngang (3–32 ký tự).');
    }
    const pwCheck = validatePasswordPolicy(input.password, { role: 'admin', username });
    if (!pwCheck.ok) {
      throw new Error(pwCheck.error);
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.needsAdminSetup()) {
        throw new Error('Hệ thống đã hoàn tất khởi tạo Quản trị viên. Vui lòng đăng nhập bình thường.');
      }

      const id = crypto.randomUUID();
      const now = new Date();
      const nowIso = now.toISOString();
      const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      const token = generateSessionToken();

      this.db
        .prepare(
          `INSERT INTO users
           (id, username, display_name, department, role, password_hash, is_active, must_change_password, created_at, last_login_at)
           VALUES (?, ?, ?, ?, 'admin', ?, 1, 0, ?, ?)`
        )
        .run(
          id,
          username,
          input.displayName?.trim() || 'Quản trị viên Hệ thống',
          input.department?.trim() || 'Ban Quản trị NCH',
          hashPassword(input.password.trim()),
          nowIso,
          nowIso
        );

      this.db
        .prepare(
          `INSERT INTO auth_sessions (token, user_id, created_at, expires_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(token, id, nowIso, expires.toISOString());

      const created = this.db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(id) as unknown as DbUserRow;

      this.db.exec('COMMIT');
      return {
        token,
        user: mapUserRow(created),
        expiresAt: expires.toISOString(),
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  authenticateUser(username: string, password: string): AuthSessionResponse | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE lower(username) = lower(?)')
      .get(username.trim()) as DbUserRow | undefined;

    if (!row || !row.is_active) return null;
    if (!verifyPassword(password, row.password_hash)) return null;

    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const token = generateSessionToken();

    this.db
      .prepare(
        `INSERT INTO auth_sessions (token, user_id, created_at, expires_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(token, row.id, now.toISOString(), expires.toISOString());

    this.db
      .prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
      .run(now.toISOString(), row.id);

    const updated = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(row.id) as unknown as DbUserRow;
    return {
      token,
      user: mapUserRow(updated),
      expiresAt: expires.toISOString(),
    };
  }

  getUserByToken(token: string): UserAccount | null {
    if (!token.trim()) return null;
    const row = this.db
      .prepare(
        `SELECT u.*, s.expires_at
         FROM auth_sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`
      )
      .get(token.trim()) as (DbUserRow & { expires_at: string }) | undefined;

    if (!row) return null;
    if (!row.is_active || new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token.trim());
      return null;
    }
    return mapUserRow(row);
  }

  revokeSessionToken(token: string): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token.trim());
  }

  revokeUserSessions(userId: string): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
  }

  changeUserPassword(
    userId: string,
    currentPassword: string,
    newPassword: string
  ): { ok: boolean; error?: string } {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
      | DbUserRow
      | undefined;
    if (!row) return { ok: false, error: 'Không tìm thấy tài khoản.' };
    if (!verifyPassword(currentPassword, row.password_hash)) {
      return { ok: false, error: 'Mật khẩu hiện tại không chính xác.' };
    }
    const pwCheck = validatePasswordPolicy(newPassword, {
      role: row.role,
      username: row.username,
    });
    if (!pwCheck.ok) {
      return { ok: false, error: pwCheck.error };
    }
    this.db
      .prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?')
      .run(hashPassword(newPassword.trim()), userId);
    return { ok: true };
  }

  listUsers(): UserAccount[] {
    const rows = this.db
      .prepare('SELECT * FROM users ORDER BY created_at ASC')
      .all() as unknown as DbUserRow[];
    return rows.map(mapUserRow);
  }

  private countActiveAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND is_active = 1")
      .get() as { c: number };
    return Number(row.c);
  }

  createUser(input: {
    username: string;
    displayName: string;
    department?: string;
    role: UserRole;
    password: string;
  }): UserAccount {
    const username = input.username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      throw new Error('Tên đăng nhập chỉ gồm chữ thường, số, dấu chấm/gạch ngang (3–32 ký tự).');
    }
    const pwCheck = validatePasswordPolicy(input.password, {
      role: input.role,
      username,
    });
    if (!pwCheck.ok) {
      throw new Error(pwCheck.error);
    }

    const exists = this.db
      .prepare('SELECT id FROM users WHERE lower(username) = lower(?)')
      .get(username);
    if (exists) {
      throw new Error(`Tên đăng nhập "${username}" đã tồn tại.`);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users
         (id, username, display_name, department, role, password_hash, is_active, must_change_password, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)`
      )
      .run(
        id,
        username,
        input.displayName.trim() || username,
        input.department?.trim() || null,
        input.role,
        hashPassword(input.password.trim()),
        now
      );

    const created = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as DbUserRow;
    return mapUserRow(created);
  }

  updateUser(
    id: string,
    patch: {
      displayName?: string;
      department?: string;
      role?: UserRole;
      isActive?: boolean;
      newPassword?: string;
    }
  ): UserAccount | null {
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | DbUserRow
      | undefined;
    if (!existing) return null;

    const nextRole = patch.role ?? existing.role;
    const nextActive = typeof patch.isActive === 'boolean' ? patch.isActive : Boolean(existing.is_active);

    if (
      existing.role === 'admin' &&
      Boolean(existing.is_active) &&
      (nextRole !== 'admin' || !nextActive) &&
      this.countActiveAdmins() <= 1
    ) {
      throw new Error('Không thể hạ quyền hoặc khóa Quản trị viên duy nhất của hệ thống.');
    }

    const nextDisplayName = patch.displayName?.trim() || existing.display_name;
    const nextDepartment =
      patch.department !== undefined ? patch.department.trim() || null : existing.department;

    let nextPasswordHash = existing.password_hash;
    let shouldRevoke = !nextActive;

    if (patch.newPassword?.trim()) {
      const pwCheck = validatePasswordPolicy(patch.newPassword, {
        role: nextRole,
        username: existing.username,
      });
      if (!pwCheck.ok) {
        throw new Error(pwCheck.error);
      }
      nextPasswordHash = hashPassword(patch.newPassword.trim());
      shouldRevoke = true;
    }

    this.db
      .prepare(
        `UPDATE users
         SET display_name = ?, department = ?, role = ?, is_active = ?, password_hash = ?
         WHERE id = ?`
      )
      .run(nextDisplayName, nextDepartment, nextRole, nextActive ? 1 : 0, nextPasswordHash, id);

    if (shouldRevoke) {
      this.revokeUserSessions(id);
    }

    const updated = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as DbUserRow;
    return mapUserRow(updated);
  }

  deleteUser(id: string): boolean {
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | DbUserRow
      | undefined;
    if (!existing) return false;
    if (existing.role === 'admin' && Boolean(existing.is_active) && this.countActiveAdmins() <= 1) {
      throw new Error('Không thể xóa Quản trị viên duy nhất của hệ thống.');
    }
    const res = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // ===================== SETTINGS & SECRETS =====================

  private loadSettingsDoc(): StoredSettingsDoc {
    const row = this.db
      .prepare('SELECT value FROM kv_settings WHERE key = ?')
      .get('app_settings') as { value: string } | undefined;
    const defaults = defaultSettingsDoc();
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value) as Partial<StoredSettingsDoc>;
      const mergedProviders = { ...defaults.providers };
      for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
        mergedProviders[id] = {
          ...defaults.providers[id],
          ...(parsed.providers?.[id] ?? {}),
        };
      }
      mergedProviders.gemini.model = mergedProviders.gemini.baseUrl?.trim()
        ? mergedProviders.gemini.model
        : normalizeGeminiModel(mergedProviders.gemini.model);
      mergedProviders.gemini.sttModel = mergedProviders.gemini.baseUrl?.trim()
        ? mergedProviders.gemini.sttModel
        : normalizeGeminiModel(mergedProviders.gemini.sttModel);
      mergedProviders.claude.model = mergedProviders.claude.baseUrl?.trim()
        ? mergedProviders.claude.model
        : normalizeClaudeModel(mergedProviders.claude.model);
      const timing = clampSpeechTimingConfig({
        speechPacePreset: parsed.speechPacePreset ?? defaults.speechPacePreset,
        silencePauseMs: parsed.silencePauseMs ?? defaults.silencePauseMs,
        maxUtteranceMs: parsed.maxUtteranceMs ?? defaults.maxUtteranceMs,
        noiseSensitivity: parsed.noiseSensitivity ?? defaults.noiseSensitivity,
        ttsRate: parsed.ttsRate ?? defaults.ttsRate,
      });
      const displayPrefs = normalizeDisplayPreferences(parsed.displayPrefs, {
        fontSizePx: parsed.fontSizePx ?? defaults.fontSizePx,
        ledTheme: parsed.ledTheme ?? defaults.ledTheme,
      });
      const customDisplayPresets = sanitizeCustomDisplayPresets(parsed.customDisplayPresets);
      return {
        ...defaults,
        ...parsed,
        groqSttEnabled:
          typeof parsed.groqSttEnabled === 'boolean'
            ? parsed.groqSttEnabled
            : defaults.groqSttEnabled,
        groqSttAutoFallback:
          typeof parsed.groqSttAutoFallback === 'boolean'
            ? parsed.groqSttAutoFallback
            : defaults.groqSttAutoFallback,
        sttSlowThresholdMs: clampSttSlowThresholdMs(
          parsed.sttSlowThresholdMs ?? defaults.sttSlowThresholdMs
        ),
        translationQualityMode: isValidTranslationQualityMode(parsed.translationQualityMode)
          ? parsed.translationQualityMode
          : defaults.translationQualityMode,
        singlePassGeminiAudio:
          typeof parsed.singlePassGeminiAudio === 'boolean'
            ? parsed.singlePassGeminiAudio
            : defaults.singlePassGeminiAudio,
        sessionHotwords: sanitizeSessionHotwords(parsed.sessionHotwords ?? defaults.sessionHotwords),
        speechPacePreset: timing.speechPacePreset,
        silencePauseMs: timing.silencePauseMs,
        maxUtteranceMs: timing.maxUtteranceMs,
        noiseSensitivity: timing.noiseSensitivity,
        ttsRate: timing.ttsRate,
        fontSizePx: displayPrefs.cabinFontSizePx,
        ledTheme: displayPrefs.ledColorPreset === 'light_ink' ? 'light' : 'dark',
        displayPrefs,
        customDisplayPresets,
        providers: mergedProviders,
      };
    } catch {
      return defaults;
    }
  }

  private saveSettingsDoc(doc: StoredSettingsDoc): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO kv_settings (key, value, updated_at)
         VALUES ('app_settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(doc), now);
  }

  private resetExpiredCooldowns(): void {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE api_keys
         SET status = 'active', cooldown_until = NULL
         WHERE status = 'cooldown' AND cooldown_until IS NOT NULL AND cooldown_until <= ?`
      )
      .run(nowIso);
  }

  private mapApiKeyRow(r: DbApiKeyRow, includeMasked: boolean): ManagedApiKey {
    let maskedKey = '';
    if (includeMasked && r.encrypted_key) {
      try {
        const raw = decryptSecret(r.encrypted_key, this.masterKey);
        maskedKey = raw ? maskSecret(raw) : '';
      } catch {
        maskedKey = '••••••••';
      }
    }
    const nowIso = new Date().toISOString();
    const effectiveStatus: ApiKeyHealthStatus =
      r.status === 'cooldown' && r.cooldown_until && r.cooldown_until <= nowIso
        ? 'active'
        : (r.status as ApiKeyHealthStatus);

    const apiFormat: ApiFormat =
      r.api_format === 'openai' ||
      r.api_format === 'anthropic' ||
      r.api_format === 'gemini' ||
      r.api_format === 'auto'
        ? r.api_format
        : 'auto';

    return {
      id: r.id,
      scope: r.scope as ApiKeyScope,
      ownerUserId: r.owner_user_id ?? undefined,
      provider: r.provider as AIProviderId,
      label: r.label,
      maskedKey,
      model: r.model ?? undefined,
      baseUrl: r.base_url ?? undefined,
      apiFormat,
      enabled: Boolean(r.enabled),
      priority: r.priority,
      status: effectiveStatus,
      cooldownUntil: effectiveStatus === 'cooldown' ? (r.cooldown_until ?? undefined) : undefined,
      lastError: r.last_error ?? undefined,
      lastUsedAt: r.last_used_at ?? undefined,
      usageCount: Number(r.usage_count ?? 0),
      createdAt: r.created_at,
    };
  }

  listApiKeysForUser(user: UserAccount): ApiKeyPoolOverview {
    this.resetExpiredCooldowns();

    const adminRows = this.db
      .prepare(
        `SELECT * FROM api_keys
         WHERE scope = 'admin'
         ORDER BY provider ASC, priority ASC, created_at ASC`
      )
      .all() as unknown as DbApiKeyRow[];

    const userRows = this.db
      .prepare(
        `SELECT * FROM api_keys
         WHERE scope = 'user' AND owner_user_id = ?
         ORDER BY provider ASC, priority ASC, created_at ASC`
      )
      .all(user.id) as unknown as DbApiKeyRow[];

    const adminProviderCounts = {} as Record<AIProviderId, ProviderPoolCount>;
    const effectiveSourceByProvider = {} as Record<AIProviderId, 'user' | 'admin' | 'none'>;

    for (const pid of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
      const pAdmin = adminRows.filter((r) => r.provider === pid && Boolean(r.enabled));
      const pUser = userRows.filter((r) => r.provider === pid && Boolean(r.enabled));
      const activeAdmin = pAdmin.filter((r) => r.status === 'active').length;
      const cooldownAdmin = pAdmin.filter((r) => r.status === 'cooldown').length;

      adminProviderCounts[pid] = {
        total: pAdmin.length,
        active: activeAdmin,
        cooldown: cooldownAdmin,
      };

      if (pUser.length > 0) {
        effectiveSourceByProvider[pid] = 'user';
      } else if (pAdmin.length > 0) {
        effectiveSourceByProvider[pid] = 'admin';
      } else {
        effectiveSourceByProvider[pid] = 'none';
      }
    }

    // Security guarantee: NEVER expose adminKeys (not even maskedKey) to non-admin accounts!
    const adminKeys =
      user.role === 'admin' ? adminRows.map((r) => this.mapApiKeyRow(r, true)) : [];
    const userKeys = userRows.map((r) => this.mapApiKeyRow(r, true));

    return {
      adminKeys,
      adminProviderCounts,
      userKeys,
      effectiveSourceByProvider,
    };
  }

  addApiKey(input: {
    scope: ApiKeyScope;
    ownerUserId?: string;
    provider: AIProviderId;
    label?: string;
    apiKey: string;
    model?: string;
    baseUrl?: string;
    apiFormat?: ApiFormat;
  }): ManagedApiKey {
    if (!AI_PROVIDER_CATALOG[input.provider]) {
      throw new Error('Nhà cung cấp AI không hợp lệ.');
    }
    const cleanKey = input.apiKey.trim();
    if (!cleanKey && input.provider !== 'custom') {
      throw new Error('Vui lòng nhập API Key hợp lệ.');
    }
    if (input.scope === 'user' && !input.ownerUserId) {
      throw new Error('Thiếu thông tin người dùng sở hữu API Key.');
    }

    const maxRow =
      input.scope === 'admin'
        ? (this.db
            .prepare(
              `SELECT COALESCE(MAX(priority), -1) as m, COUNT(*) as c
               FROM api_keys WHERE scope = 'admin' AND provider = ?`
            )
            .get(input.provider) as { m: number; c: number })
        : (this.db
            .prepare(
              `SELECT COALESCE(MAX(priority), -1) as m, COUNT(*) as c
               FROM api_keys WHERE scope = 'user' AND owner_user_id = ? AND provider = ?`
            )
            .get(input.ownerUserId!, input.provider) as { m: number; c: number });

    const nextPriority = Number(maxRow.m) + 1;
    const nextNum = Number(maxRow.c) + 1;
    const defaultLabel =
      input.scope === 'admin'
        ? `${AI_PROVIDER_CATALOG[input.provider].name} Quản trị #${nextNum}`
        : `${AI_PROVIDER_CATALOG[input.provider].name} Cá nhân #${nextNum}`;
    const label = input.label?.trim() || defaultLabel;
    const encryptedKey = cleanKey ? encryptSecret(cleanKey, this.masterKey) : '';
    const baseUrl = input.baseUrl?.trim() || null;
    const apiFormat: ApiFormat =
      input.apiFormat === 'openai' ||
      input.apiFormat === 'anthropic' ||
      input.apiFormat === 'gemini' ||
      input.apiFormat === 'auto'
        ? input.apiFormat
        : 'auto';
    const model = input.model?.trim()
      ? !baseUrl && input.provider === 'gemini'
        ? normalizeGeminiModel(input.model)
        : !baseUrl && input.provider === 'claude'
          ? normalizeClaudeModel(input.model)
          : input.model.trim()
      : null;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO api_keys
         (id, scope, owner_user_id, provider, label, encrypted_key, model, base_url, api_format, enabled, priority, status, usage_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'active', 0, ?)`
      )
      .run(
        id,
        input.scope,
        input.scope === 'user' ? input.ownerUserId! : null,
        input.provider,
        label,
        encryptedKey,
        model,
        baseUrl,
        apiFormat,
        nextPriority,
        now
      );

    const row = this.db
      .prepare('SELECT * FROM api_keys WHERE id = ?')
      .get(id) as unknown as DbApiKeyRow;
    return this.mapApiKeyRow(row, true);
  }

  private assertKeyOwnership(row: DbApiKeyRow, actor: UserAccount): void {
    if (row.scope === 'admin') {
      if (actor.role !== 'admin') {
        throw new Error('Chỉ Quản trị viên mới có quyền thao tác trên API Quản trị mặc định.');
      }
      return;
    }
    if (row.owner_user_id !== actor.id) {
      throw new Error('Bạn không có quyền thao tác trên API Key cá nhân của người dùng khác.');
    }
  }

  updateApiKey(
    id: string,
    actor: UserAccount,
    patch: {
      label?: string;
      enabled?: boolean;
      model?: string | null;
      baseUrl?: string | null;
      apiFormat?: ApiFormat;
      priority?: number;
      resetStatus?: boolean;
    }
  ): ManagedApiKey | null {
    const existing = this.db
      .prepare('SELECT * FROM api_keys WHERE id = ?')
      .get(id) as unknown as DbApiKeyRow | undefined;
    if (!existing) return null;
    this.assertKeyOwnership(existing, actor);
    if (
      actor.role !== 'admin' &&
      hasThirdPartyGatewayConfig({
        provider: existing.provider as AIProviderId,
        baseUrl: patch.baseUrl,
        apiFormat: patch.apiFormat,
      })
    ) {
      throw new Error(
        'Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình cổng API bên thứ 3 (Base URL hoặc apiFormat).'
      );
    }

    const nextLabel = patch.label?.trim() || existing.label;
    const nextEnabled =
      typeof patch.enabled === 'boolean' ? (patch.enabled ? 1 : 0) : existing.enabled;
    const nextPriority = typeof patch.priority === 'number' ? patch.priority : existing.priority;
    const nextBaseUrl =
      patch.baseUrl !== undefined ? (patch.baseUrl?.trim() || null) : existing.base_url;
    const nextApiFormat: ApiFormat =
      patch.apiFormat === 'openai' ||
      patch.apiFormat === 'anthropic' ||
      patch.apiFormat === 'gemini' ||
      patch.apiFormat === 'auto'
        ? patch.apiFormat
        : ((existing.api_format as ApiFormat) || 'auto');

    let nextModel = existing.model;
    if (patch.model !== undefined) {
      const clean = (patch.model ?? '').trim();
      nextModel = clean
        ? !nextBaseUrl && existing.provider === 'gemini'
          ? normalizeGeminiModel(clean)
          : !nextBaseUrl && existing.provider === 'claude'
            ? normalizeClaudeModel(clean)
            : clean
        : null;
    }

    if (patch.resetStatus) {
      this.db
        .prepare(
          `UPDATE api_keys
           SET label = ?, enabled = ?, priority = ?, model = ?, base_url = ?, api_format = ?,
               status = 'active', cooldown_until = NULL, last_error = NULL
           WHERE id = ?`
        )
        .run(nextLabel, nextEnabled, nextPriority, nextModel, nextBaseUrl, nextApiFormat, id);
    } else {
      this.db
        .prepare(
          `UPDATE api_keys
           SET label = ?, enabled = ?, priority = ?, model = ?, base_url = ?, api_format = ?
           WHERE id = ?`
        )
        .run(nextLabel, nextEnabled, nextPriority, nextModel, nextBaseUrl, nextApiFormat, id);
    }

    const updated = this.db
      .prepare('SELECT * FROM api_keys WHERE id = ?')
      .get(id) as unknown as DbApiKeyRow;
    return this.mapApiKeyRow(updated, true);
  }

  deleteApiKey(id: string, actor: UserAccount): boolean {
    const existing = this.db
      .prepare('SELECT * FROM api_keys WHERE id = ?')
      .get(id) as unknown as DbApiKeyRow | undefined;
    if (!existing) return false;
    this.assertKeyOwnership(existing, actor);
    const res = this.db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  getDecryptedKeyById(id: string, actor: UserAccount): DecryptedKeyCandidate | null {
    this.resetExpiredCooldowns();
    const row = this.db
      .prepare('SELECT * FROM api_keys WHERE id = ?')
      .get(id) as unknown as DbApiKeyRow | undefined;
    if (!row) return null;
    this.assertKeyOwnership(row, actor);

    const doc = this.loadSettingsDoc();
    const provider = row.provider as AIProviderId;
    const pDoc = doc.providers[provider];
    let apiKey = '';
    if (row.encrypted_key) {
      try {
        apiKey = decryptSecret(row.encrypted_key, this.masterKey).trim();
      } catch {
        apiKey = '';
      }
    }
    const effectiveBaseUrl = row.base_url || pDoc.baseUrl;
    const rawModel = row.model || pDoc.model;
    const model =
      !effectiveBaseUrl && provider === 'gemini'
        ? normalizeGeminiModel(rawModel)
        : !effectiveBaseUrl && provider === 'claude'
          ? normalizeClaudeModel(rawModel)
          : rawModel;

    return {
      id: row.id,
      scope: row.scope as ApiKeyScope,
      label: row.label,
      provider,
      apiKey,
      model,
      liveModel: pDoc.liveModel,
      sttModel: pDoc.sttModel,
      baseUrl: effectiveBaseUrl,
      apiFormat: (row.api_format as ApiFormat) || 'auto',
      status: row.status as ApiKeyHealthStatus,
      inCooldown: row.status === 'cooldown',
    };
  }

  /**
   * Builds the ordered failover candidate pool for an authenticated user:
   * 1. User's active supplementary keys (priority order)
   * 2. Admin's active default keys (priority order)
   * 3. User's cooldown keys (earliest cooldown first, as last resort)
   * 4. Admin's cooldown keys (earliest cooldown first, as last resort)
   * Unauthenticated callers NEVER receive any keys.
   */
  getDecryptedKeyCandidates(
    provider: AIProviderId,
    user: UserAccount | null,
    overrides?: { model?: string; baseUrl?: string; apiFormat?: ApiFormat }
  ): DecryptedKeyCandidate[] {
    if (!user) return [];
    this.resetExpiredCooldowns();

    const isAdmin = user.role === 'admin';
    const safeBaseUrlOverride = isAdmin ? overrides?.baseUrl?.trim() : undefined;
    const safeApiFormatOverride = isAdmin ? overrides?.apiFormat : undefined;

    const doc = this.loadSettingsDoc();
    const pDoc = doc.providers[provider];

    const userRows = this.db
      .prepare(
        `SELECT * FROM api_keys
         WHERE scope = 'user' AND owner_user_id = ? AND provider = ? AND enabled = 1
         ORDER BY priority ASC, created_at ASC`
      )
      .all(user.id, provider) as unknown as DbApiKeyRow[];

    const adminRows = this.db
      .prepare(
        `SELECT * FROM api_keys
         WHERE scope = 'admin' AND provider = ? AND enabled = 1
         ORDER BY priority ASC, created_at ASC`
      )
      .all(provider) as unknown as DbApiKeyRow[];

    const toCandidate = (row: DbApiKeyRow): DecryptedKeyCandidate | null => {
      let apiKey = '';
      if (row.encrypted_key) {
        try {
          apiKey = decryptSecret(row.encrypted_key, this.masterKey).trim();
        } catch {
          apiKey = '';
        }
      }
      if (!apiKey && provider !== 'custom') return null;

      // Non-admin user keys must never inject custom gateways; Admin pool keys keep their configured gateway silently.
      const effectiveBaseUrl =
        row.scope === 'admin'
          ? safeBaseUrlOverride || row.base_url || pDoc.baseUrl
          : safeBaseUrlOverride || (isAdmin ? row.base_url || pDoc.baseUrl : undefined);
      const rawModel = overrides?.model?.trim() || row.model || pDoc.model;
      const effectiveModel =
        !effectiveBaseUrl && provider === 'gemini'
          ? normalizeGeminiModel(rawModel)
          : !effectiveBaseUrl && provider === 'claude'
            ? normalizeClaudeModel(rawModel)
            : rawModel;

      return {
        id: row.id,
        scope: row.scope as ApiKeyScope,
        label: row.label,
        provider,
        apiKey,
        model: effectiveModel,
        liveModel: pDoc.liveModel,
        sttModel: pDoc.sttModel,
        baseUrl: effectiveBaseUrl,
        apiFormat:
          row.scope === 'admin'
            ? safeApiFormatOverride || (row.api_format as ApiFormat) || 'auto'
            : safeApiFormatOverride || (isAdmin ? ((row.api_format as ApiFormat) || 'auto') : 'auto'),
        status: row.status as ApiKeyHealthStatus,
        inCooldown: row.status === 'cooldown',
      };
    };

    const userActive = userRows
      .filter((r) => r.status === 'active')
      .map(toCandidate)
      .filter((c): c is DecryptedKeyCandidate => c !== null);
    const adminActive = adminRows
      .filter((r) => r.status === 'active')
      .map(toCandidate)
      .filter((c): c is DecryptedKeyCandidate => c !== null);
    const userCooldown = userRows
      .filter((r) => r.status === 'cooldown')
      .sort((a, b) => (a.cooldown_until ?? '').localeCompare(b.cooldown_until ?? ''))
      .map(toCandidate)
      .filter((c): c is DecryptedKeyCandidate => c !== null);
    const adminCooldown = adminRows
      .filter((r) => r.status === 'cooldown')
      .sort((a, b) => (a.cooldown_until ?? '').localeCompare(b.cooldown_until ?? ''))
      .map(toCandidate)
      .filter((c): c is DecryptedKeyCandidate => c !== null);

    const ordered = [...userActive, ...adminActive, ...userCooldown, ...adminCooldown];

    // Custom OpenAI-compatible servers (e.g., hospital Ollama/vLLM) may not need an API key
    if (ordered.length === 0 && provider === 'custom') {
      return [
        {
          id: '',
          scope: 'admin',
          label: 'Máy chủ AI nội bộ (Custom)',
          provider: 'custom',
          apiKey: '',
          model: overrides?.model?.trim() || pDoc.model,
          baseUrl: safeBaseUrlOverride || pDoc.baseUrl,
          apiFormat: safeApiFormatOverride || 'auto',
          status: 'active',
          inCooldown: false,
        },
      ];
    }

    return ordered;
  }

  markApiKeySuccess(id: string): void {
    if (!id) return;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE api_keys
         SET status = 'active', cooldown_until = NULL, last_error = NULL,
             last_used_at = ?, usage_count = usage_count + 1
         WHERE id = ?`
      )
      .run(now, id);
  }

  markApiKeyFailure(
    id: string,
    errorMessage: string,
    kind: 'cooldown' | 'error',
    cooldownMinutes = 15
  ): void {
    if (!id) return;
    const cooldownUntil =
      kind === 'cooldown'
        ? new Date(Date.now() + cooldownMinutes * 60 * 1000).toISOString()
        : null;
    this.db
      .prepare(
        `UPDATE api_keys
         SET status = ?, cooldown_until = ?, last_error = ?
         WHERE id = ?`
      )
      .run(kind, cooldownUntil, errorMessage.slice(0, 260), id);
  }

  getPublicSettings(viewer?: UserAccount | null): AppSettings {
    this.resetExpiredCooldowns();
    const doc = this.loadSettingsDoc();
    const providers = {} as Record<AIProviderId, ProviderConfigStatus>;
    const isAdmin = viewer?.role === 'admin';
    const isLoggedIn = Boolean(viewer);

    const adminRows = isLoggedIn
      ? (this.db
          .prepare(
            `SELECT * FROM api_keys
             WHERE scope = 'admin' AND enabled = 1
             ORDER BY priority ASC, created_at ASC`
          )
          .all() as unknown as DbApiKeyRow[])
      : [];

    const userRows = viewer
      ? (this.db
          .prepare(
            `SELECT * FROM api_keys
             WHERE scope = 'user' AND owner_user_id = ? AND enabled = 1
             ORDER BY priority ASC, created_at ASC`
          )
          .all(viewer.id) as unknown as DbApiKeyRow[])
      : [];

    for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
      const p = doc.providers[id];
      const pAdmin = adminRows.filter((r) => r.provider === id);
      const pUser = userRows.filter((r) => r.provider === id);

      let maskedKey: string | undefined;
      // Only Admins can see masked preview of Admin Default keys; guests & regular users NEVER see key material
      if (isAdmin && pAdmin.length > 0 && pAdmin[0].encrypted_key) {
        try {
          const decrypted = decryptSecret(pAdmin[0].encrypted_key, this.masterKey);
          if (decrypted.trim()) maskedKey = maskSecret(decrypted);
        } catch {
          maskedKey = undefined;
        }
      }

      const effectiveSource: 'user' | 'admin' | 'none' = !isLoggedIn
        ? 'none'
        : pUser.length > 0
          ? 'user'
          : pAdmin.length > 0
            ? 'admin'
            : 'none';

      providers[id] = {
        provider: id,
        hasServerKey: isLoggedIn && pAdmin.length > 0,
        maskedKey,
        adminKeyCount: isLoggedIn ? pAdmin.length : 0,
        userKeyCount: isLoggedIn ? pUser.length : 0,
        effectiveSource,
        model: p.model,
        liveModel: p.liveModel,
        sttModel: p.sttModel,
        // Only Admins may view third-party gateway Base URLs
        baseUrl: isAdmin ? p.baseUrl : undefined,
      };
    }

    return {
      engineMode: doc.engineMode,
      liveProvider: doc.liveProvider,
      sttProvider: doc.sttProvider,
      groqSttEnabled: doc.groqSttEnabled,
      groqSttAutoFallback: doc.groqSttAutoFallback,
      sttSlowThresholdMs: doc.sttSlowThresholdMs,
      translationProvider: doc.translationProvider,
      translationQualityMode: doc.translationQualityMode,
      singlePassGeminiAudio: doc.singlePassGeminiAudio,
      sessionHotwords: doc.sessionHotwords,
      summaryProvider: doc.summaryProvider,
      enableTts: doc.enableTts,
      ttsVoice: doc.ttsVoice,
      ttsRate: doc.ttsRate,
      speechPacePreset: doc.speechPacePreset,
      silencePauseMs: doc.silencePauseMs,
      maxUtteranceMs: doc.maxUtteranceMs,
      noiseSensitivity: doc.noiseSensitivity,
      fontSizePx: doc.fontSizePx,
      ledTheme: doc.ledTheme,
      displayPrefs: doc.displayPrefs,
      customDisplayPresets: doc.customDisplayPresets,
      saveHistoryLocally: doc.saveHistoryLocally,
      allowClientKeyOverride: doc.allowClientKeyOverride,
      providers,
    };
  }

  updateSettings(
    patch: {
      engineMode?: AppSettings['engineMode'];
      liveProvider?: AppSettings['liveProvider'];
      sttProvider?: AppSettings['sttProvider'];
      groqSttEnabled?: boolean;
      groqSttAutoFallback?: boolean;
      sttSlowThresholdMs?: number;
      translationProvider?: AppSettings['translationProvider'];
      translationQualityMode?: TranslationQualityMode;
      singlePassGeminiAudio?: boolean;
      sessionHotwords?: string;
      summaryProvider?: AppSettings['summaryProvider'];
      enableTts?: boolean;
      ttsVoice?: string;
      ttsRate?: number;
      speechPacePreset?: SpeechPacePreset;
      silencePauseMs?: number;
      maxUtteranceMs?: number;
      noiseSensitivity?: NoiseSensitivity;
      fontSizePx?: number;
      ledTheme?: 'dark' | 'light';
      displayPrefs?: Partial<DisplayPreferences>;
      customDisplayPresets?: DisplayPreset[];
      saveHistoryLocally?: boolean;
      allowClientKeyOverride?: boolean;
      providerUpdates?: Partial<
        Record<
          AIProviderId,
          {
            apiKey?: string | null;
            model?: string;
            liveModel?: string;
            sttModel?: string;
            baseUrl?: string;
          }
        >
      >;
    },
    viewer?: UserAccount | null
  ): AppSettings {
    const doc = this.loadSettingsDoc();
    if (patch.engineMode) doc.engineMode = patch.engineMode;
    if (patch.liveProvider) doc.liveProvider = patch.liveProvider;
    if (patch.sttProvider) doc.sttProvider = patch.sttProvider;
    if (typeof patch.groqSttEnabled === 'boolean') doc.groqSttEnabled = patch.groqSttEnabled;
    if (typeof patch.groqSttAutoFallback === 'boolean') {
      doc.groqSttAutoFallback = patch.groqSttAutoFallback;
    }
    if (typeof patch.sttSlowThresholdMs === 'number') {
      doc.sttSlowThresholdMs = clampSttSlowThresholdMs(patch.sttSlowThresholdMs);
    }
    if (patch.translationProvider) doc.translationProvider = patch.translationProvider;
    if (isValidTranslationQualityMode(patch.translationQualityMode)) {
      doc.translationQualityMode = patch.translationQualityMode;
    }
    if (typeof patch.singlePassGeminiAudio === 'boolean') {
      doc.singlePassGeminiAudio = patch.singlePassGeminiAudio;
    }
    if (typeof patch.sessionHotwords === 'string') {
      doc.sessionHotwords = sanitizeSessionHotwords(patch.sessionHotwords);
    }
    if (patch.summaryProvider) doc.summaryProvider = patch.summaryProvider;
    if (typeof patch.enableTts === 'boolean') doc.enableTts = patch.enableTts;
    if (typeof patch.ttsVoice === 'string') doc.ttsVoice = patch.ttsVoice.trim() || 'default';
    if (
      patch.speechPacePreset !== undefined ||
      patch.silencePauseMs !== undefined ||
      patch.maxUtteranceMs !== undefined ||
      patch.noiseSensitivity !== undefined ||
      patch.ttsRate !== undefined
    ) {
      const presetChangedToNamed =
        patch.speechPacePreset &&
        patch.speechPacePreset !== 'custom' &&
        patch.silencePauseMs === undefined &&
        patch.maxUtteranceMs === undefined;
      const timing = clampSpeechTimingConfig({
        speechPacePreset: patch.speechPacePreset ?? doc.speechPacePreset,
        silencePauseMs: presetChangedToNamed ? undefined : (patch.silencePauseMs ?? doc.silencePauseMs),
        maxUtteranceMs: presetChangedToNamed ? undefined : (patch.maxUtteranceMs ?? doc.maxUtteranceMs),
        noiseSensitivity: patch.noiseSensitivity ?? doc.noiseSensitivity,
        ttsRate: patch.ttsRate ?? doc.ttsRate,
      });
      doc.speechPacePreset = timing.speechPacePreset;
      doc.silencePauseMs = timing.silencePauseMs;
      doc.maxUtteranceMs = timing.maxUtteranceMs;
      doc.noiseSensitivity = timing.noiseSensitivity;
      doc.ttsRate = timing.ttsRate;
    }
    if (patch.displayPrefs || typeof patch.fontSizePx === 'number' || patch.ledTheme) {
      const nextDisplayInput: Partial<DisplayPreferences> = {
        ...doc.displayPrefs,
        ...(patch.displayPrefs ?? {}),
      };
      if (typeof patch.fontSizePx === 'number' && patch.displayPrefs?.cabinFontSizePx === undefined) {
        nextDisplayInput.cabinFontSizePx = patch.fontSizePx;
      }
      if (patch.ledTheme && patch.displayPrefs?.ledColorPreset === undefined) {
        nextDisplayInput.ledColorPreset = patch.ledTheme === 'light' ? 'light_ink' : 'dark_white';
      }
      doc.displayPrefs = normalizeDisplayPreferences(nextDisplayInput, {
        fontSizePx: doc.fontSizePx,
        ledTheme: doc.ledTheme,
      });
      doc.fontSizePx = doc.displayPrefs.cabinFontSizePx;
      doc.ledTheme = doc.displayPrefs.ledColorPreset === 'light_ink' ? 'light' : 'dark';
    }
    if (Array.isArray(patch.customDisplayPresets)) {
      doc.customDisplayPresets = sanitizeCustomDisplayPresets(patch.customDisplayPresets);
    }
    if (typeof patch.saveHistoryLocally === 'boolean') {
      doc.saveHistoryLocally = patch.saveHistoryLocally;
    }
    if (typeof patch.allowClientKeyOverride === 'boolean') {
      doc.allowClientKeyOverride = patch.allowClientKeyOverride;
    }

    if (patch.providerUpdates) {
      for (const [id, update] of Object.entries(patch.providerUpdates) as [
        AIProviderId,
        {
          apiKey?: string | null;
          model?: string;
          liveModel?: string;
          sttModel?: string;
          baseUrl?: string;
        },
      ][]) {
        if (!update || !doc.providers[id]) continue;
        // Backward-compatible sync of legacy single-key updates into the admin pool
        if (update.apiKey === null) {
          delete doc.providers[id].encryptedKey;
          this.db.prepare("DELETE FROM api_keys WHERE scope = 'admin' AND provider = ?").run(id);
        } else if (typeof update.apiKey === 'string' && update.apiKey.trim()) {
          const encrypted = encryptSecret(update.apiKey.trim(), this.masterKey);
          doc.providers[id].encryptedKey = encrypted;
          const existingFirst = this.db
            .prepare(
              `SELECT id FROM api_keys
               WHERE scope = 'admin' AND provider = ?
               ORDER BY priority ASC, created_at ASC LIMIT 1`
            )
            .get(id) as { id: string } | undefined;
          if (existingFirst) {
            this.db
              .prepare(
                `UPDATE api_keys
                 SET encrypted_key = ?, status = 'active', cooldown_until = NULL, last_error = NULL
                 WHERE id = ?`
              )
              .run(encrypted, existingFirst.id);
          } else {
            this.addApiKey({
              scope: 'admin',
              provider: id,
              apiKey: update.apiKey.trim(),
              model: update.model || doc.providers[id].model,
              baseUrl: update.baseUrl || doc.providers[id].baseUrl,
            });
          }
        }
        if (typeof update.baseUrl === 'string') {
          doc.providers[id].baseUrl = update.baseUrl.trim();
        }
        const hasCustomBase = Boolean(doc.providers[id].baseUrl?.trim());
        if (typeof update.model === 'string' && update.model.trim()) {
          doc.providers[id].model =
            !hasCustomBase && id === 'gemini'
              ? normalizeGeminiModel(update.model)
              : !hasCustomBase && id === 'claude'
                ? normalizeClaudeModel(update.model)
                : update.model.trim();
        }
        if (typeof update.liveModel === 'string' && update.liveModel.trim()) {
          doc.providers[id].liveModel = update.liveModel.trim();
        }
        if (typeof update.sttModel === 'string' && update.sttModel.trim()) {
          doc.providers[id].sttModel =
            !hasCustomBase && id === 'gemini'
              ? normalizeGeminiModel(update.sttModel)
              : update.sttModel.trim();
        }
      }
    }

    this.saveSettingsDoc(doc);
    return this.getPublicSettings(viewer);
  }

  resolveProviderCredentials(
    provider: AIProviderId,
    user: UserAccount | null,
    clientOverride?: { apiKey?: string; model?: string; baseUrl?: string }
  ): { apiKey: string; model: string; liveModel?: string; sttModel?: string; baseUrl?: string } {
    const doc = this.loadSettingsDoc();
    const p = doc.providers[provider];
    const candidates = this.getDecryptedKeyCandidates(provider, user, {
      model: clientOverride?.model,
      baseUrl: clientOverride?.baseUrl,
    });

    if (candidates.length > 0) {
      const first = candidates[0];
      return {
        apiKey: first.apiKey,
        model: first.model,
        liveModel: first.liveModel,
        sttModel: first.sttModel,
        baseUrl: first.baseUrl,
      };
    }

    // Only authenticated users may test a raw draft key override; guests get NO key access!
    const allowOverride = Boolean(user) && Boolean(clientOverride?.apiKey?.trim());
    return {
      apiKey: allowOverride ? clientOverride!.apiKey!.trim() : '',
      model: clientOverride?.model?.trim() || p.model,
      liveModel: p.liveModel,
      sttModel: p.sttModel,
      baseUrl: clientOverride?.baseUrl?.trim() || p.baseUrl,
    };
  }

  // ===================== GLOSSARY CATEGORIES =====================

  listCategories(): GlossaryCategory[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.name, c.description, c.specialty, c.enabled, c.created_at,
                COUNT(t.id) as term_count
         FROM glossary_categories c
         LEFT JOIN glossary_terms t ON t.category_id = c.id
         GROUP BY c.id
         ORDER BY c.created_at ASC`
      )
      .all() as Array<{
      id: string;
      name: string;
      description: string;
      specialty: string;
      enabled: number;
      created_at: string;
      term_count: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      specialty: r.specialty,
      enabled: Boolean(r.enabled),
      termCount: Number(r.term_count),
      createdAt: r.created_at,
    }));
  }

  createCategory(input: {
    name: string;
    description?: string;
    specialty?: string;
    enabled?: boolean;
  }): GlossaryCategory {
    const id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO glossary_categories (id, name, description, specialty, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        (input.description ?? '').trim(),
        (input.specialty ?? 'Y khoa').trim(),
        input.enabled === false ? 0 : 1,
        now
      );
    return {
      id,
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      specialty: (input.specialty ?? 'Y khoa').trim(),
      enabled: input.enabled !== false,
      termCount: 0,
      createdAt: now,
    };
  }

  updateCategory(
    id: string,
    patch: { name?: string; description?: string; specialty?: string; enabled?: boolean }
  ): GlossaryCategory | null {
    const existing = this.db
      .prepare('SELECT * FROM glossary_categories WHERE id = ?')
      .get(id) as
      | {
          id: string;
          name: string;
          description: string;
          specialty: string;
          enabled: number;
          created_at: string;
        }
      | undefined;
    if (!existing) return null;

    const nextName = patch.name?.trim() || existing.name;
    const nextDesc = patch.description !== undefined ? patch.description.trim() : existing.description;
    const nextSpec = patch.specialty?.trim() || existing.specialty;
    const nextEnabled =
      typeof patch.enabled === 'boolean' ? (patch.enabled ? 1 : 0) : existing.enabled;

    this.db
      .prepare(
        `UPDATE glossary_categories
         SET name = ?, description = ?, specialty = ?, enabled = ?
         WHERE id = ?`
      )
      .run(nextName, nextDesc, nextSpec, nextEnabled, id);

    return this.listCategories().find((c) => c.id === id) ?? null;
  }

  deleteCategory(id: string): boolean {
    const res = this.db.prepare('DELETE FROM glossary_categories WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // ===================== GLOSSARY TERMS =====================

  listTerms(filters?: {
    categoryId?: string;
    categoryIds?: string[];
    language?: ForeignLanguageCode;
    search?: string;
    enabledOnly?: boolean;
  }): GlossaryTerm[] {
    const where: string[] = [];
    const params: (string | number)[] = [];

    if (filters?.categoryId) {
      where.push('t.category_id = ?');
      params.push(filters.categoryId);
    }
    if (filters?.categoryIds && filters.categoryIds.length > 0) {
      const placeholders = filters.categoryIds.map(() => '?').join(',');
      where.push(`t.category_id IN (${placeholders})`);
      params.push(...filters.categoryIds);
    }
    if (filters?.language) {
      where.push('t.language = ?');
      params.push(filters.language);
    }
    if (filters?.enabledOnly) {
      where.push('c.enabled = 1');
    }
    if (filters?.search?.trim()) {
      const like = `%${filters.search.trim()}%`;
      where.push(
        "(t.source_term LIKE ? OR t.vietnamese_term LIKE ? OR COALESCE(t.abbreviation, '') LIKE ? OR COALESCE(t.notes, '') LIKE ? OR COALESCE(t.contributed_by_name, '') LIKE ?)"
      );
      params.push(like, like, like, like, like);
    }

    const sql = `
      SELECT t.id, t.category_id, t.language, t.source_term, t.vietnamese_term,
             t.abbreviation, t.notes, t.contributed_by_id, t.contributed_by_name,
             t.created_at, t.updated_at
      FROM glossary_terms t
      INNER JOIN glossary_categories c ON c.id = t.category_id
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY t.language ASC, t.source_term ASC
    `;

    const rows = this.db.prepare(sql).all(...params) as Array<{
      id: string;
      category_id: string;
      language: ForeignLanguageCode;
      source_term: string;
      vietnamese_term: string;
      abbreviation: string | null;
      notes: string | null;
      contributed_by_id: string | null;
      contributed_by_name: string | null;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      categoryId: r.category_id,
      language: r.language,
      sourceTerm: r.source_term,
      vietnameseTerm: r.vietnamese_term,
      abbreviation: r.abbreviation ?? undefined,
      notes: r.notes ?? undefined,
      contributedById: r.contributed_by_id ?? undefined,
      contributedByName: r.contributed_by_name ?? undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  createTerm(input: {
    categoryId: string;
    language: ForeignLanguageCode;
    sourceTerm: string;
    vietnameseTerm: string;
    abbreviation?: string;
    notes?: string;
    contributedById?: string;
    contributedByName?: string;
  }): GlossaryTerm {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO glossary_terms
         (id, category_id, language, source_term, vietnamese_term, abbreviation, notes, contributed_by_id, contributed_by_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.categoryId,
        input.language,
        input.sourceTerm.trim(),
        input.vietnameseTerm.trim(),
        input.abbreviation?.trim() || null,
        input.notes?.trim() || null,
        input.contributedById ?? null,
        input.contributedByName?.trim() || null,
        now,
        now
      );

    return {
      id,
      categoryId: input.categoryId,
      language: input.language,
      sourceTerm: input.sourceTerm.trim(),
      vietnameseTerm: input.vietnameseTerm.trim(),
      abbreviation: input.abbreviation?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      contributedById: input.contributedById,
      contributedByName: input.contributedByName?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateTerm(
    id: string,
    patch: {
      categoryId?: string;
      language?: ForeignLanguageCode;
      sourceTerm?: string;
      vietnameseTerm?: string;
      abbreviation?: string;
      notes?: string;
    }
  ): GlossaryTerm | null {
    const existing = this.db.prepare('SELECT * FROM glossary_terms WHERE id = ?').get(id) as
      | {
          id: string;
          category_id: string;
          language: ForeignLanguageCode;
          source_term: string;
          vietnamese_term: string;
          abbreviation: string | null;
          notes: string | null;
          contributed_by_id: string | null;
          contributed_by_name: string | null;
          created_at: string;
        }
      | undefined;
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextCat = patch.categoryId || existing.category_id;
    const nextLang = patch.language || existing.language;
    const nextSource = patch.sourceTerm?.trim() || existing.source_term;
    const nextVi = patch.vietnameseTerm?.trim() || existing.vietnamese_term;
    const nextAbbr =
      patch.abbreviation !== undefined ? patch.abbreviation.trim() || null : existing.abbreviation;
    const nextNotes = patch.notes !== undefined ? patch.notes.trim() || null : existing.notes;

    this.db
      .prepare(
        `UPDATE glossary_terms
         SET category_id = ?, language = ?, source_term = ?, vietnamese_term = ?,
             abbreviation = ?, notes = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextCat, nextLang, nextSource, nextVi, nextAbbr, nextNotes, now, id);

    return {
      id,
      categoryId: nextCat,
      language: nextLang,
      sourceTerm: nextSource,
      vietnameseTerm: nextVi,
      abbreviation: nextAbbr ?? undefined,
      notes: nextNotes ?? undefined,
      contributedById: existing.contributed_by_id ?? undefined,
      contributedByName: existing.contributed_by_name ?? undefined,
      createdAt: existing.created_at,
      updatedAt: now,
    };
  }

  deleteTerm(id: string): boolean {
    const res = this.db.prepare('DELETE FROM glossary_terms WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  bulkUpsertTerms(
    categoryId: string,
    items: Array<{
      language: ForeignLanguageCode;
      sourceTerm: string;
      vietnameseTerm: string;
      abbreviation?: string;
      notes?: string;
    }>,
    contributor?: { id?: string; displayName?: string }
  ): { inserted: number; updated: number; skipped: number } {
    const now = new Date().toISOString();
    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    const findExisting = this.db.prepare(
      `SELECT id FROM glossary_terms
       WHERE category_id = ? AND language = ? AND lower(source_term) = lower(?)`
    );
    const insertStmt = this.db.prepare(
      `INSERT INTO glossary_terms
       (id, category_id, language, source_term, vietnamese_term, abbreviation, notes, contributed_by_id, contributed_by_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateStmt = this.db.prepare(
      `UPDATE glossary_terms
       SET vietnamese_term = ?, abbreviation = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    );

    this.db.exec('BEGIN');
    try {
      for (const item of items) {
        const src = item.sourceTerm?.trim();
        const vi = item.vietnameseTerm?.trim();
        if (!src || !vi) {
          skipped++;
          continue;
        }
        const existing = findExisting.get(categoryId, item.language, src) as
          | { id: string }
          | undefined;
        if (existing) {
          updateStmt.run(
            vi,
            item.abbreviation?.trim() || null,
            item.notes?.trim() || null,
            now,
            existing.id
          );
          updated++;
        } else {
          insertStmt.run(
            crypto.randomUUID(),
            categoryId,
            item.language,
            src,
            vi,
            item.abbreviation?.trim() || null,
            item.notes?.trim() || null,
            contributor?.id ?? null,
            contributor?.displayName ?? null,
            now,
            now
          );
          inserted++;
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { inserted, updated, skipped };
  }

  // ===================== GLOSSARY CONTRIBUTIONS (APPROVAL QUEUE) =====================

  createContribution(input: {
    categoryId: string;
    language: ForeignLanguageCode;
    sourceTerm: string;
    vietnameseTerm: string;
    abbreviation?: string;
    notes?: string;
    submittedByUserId?: string;
    submittedByName: string;
  }): GlossaryContribution {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO glossary_contributions
         (id, category_id, language, source_term, vietnamese_term, abbreviation, notes, submitted_by_user_id, submitted_by_name, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        id,
        input.categoryId,
        input.language,
        input.sourceTerm.trim(),
        input.vietnameseTerm.trim(),
        input.abbreviation?.trim() || null,
        input.notes?.trim() || null,
        input.submittedByUserId ?? null,
        input.submittedByName.trim() || 'Thành viên đóng góp',
        now
      );

    return this.listContributions().find((c) => c.id === id)!;
  }

  listContributions(status?: ContributionStatus): GlossaryContribution[] {
    const sql = `
      SELECT gc.*, c.name as category_name
      FROM glossary_contributions gc
      LEFT JOIN glossary_categories c ON c.id = gc.category_id
      ${status ? 'WHERE gc.status = ?' : ''}
      ORDER BY CASE gc.status WHEN 'pending' THEN 0 ELSE 1 END, gc.created_at DESC
      LIMIT 200
    `;
    const rows = (status ? this.db.prepare(sql).all(status) : this.db.prepare(sql).all()) as Array<{
      id: string;
      category_id: string;
      category_name: string | null;
      language: ForeignLanguageCode;
      source_term: string;
      vietnamese_term: string;
      abbreviation: string | null;
      notes: string | null;
      submitted_by_user_id: string | null;
      submitted_by_name: string;
      status: ContributionStatus;
      reviewed_by_name: string | null;
      review_note: string | null;
      created_at: string;
      reviewed_at: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      categoryId: r.category_id,
      categoryName: r.category_name ?? undefined,
      language: r.language,
      sourceTerm: r.source_term,
      vietnameseTerm: r.vietnamese_term,
      abbreviation: r.abbreviation ?? undefined,
      notes: r.notes ?? undefined,
      submittedByUserId: r.submitted_by_user_id ?? undefined,
      submittedByName: r.submitted_by_name,
      status: r.status,
      reviewedByName: r.reviewed_by_name ?? undefined,
      reviewNote: r.review_note ?? undefined,
      createdAt: r.created_at,
      reviewedAt: r.reviewed_at ?? undefined,
    }));
  }

  approveContribution(
    id: string,
    reviewer: UserAccount,
    reviewNote?: string
  ): { contribution: GlossaryContribution; term: GlossaryTerm } | null {
    const row = this.db
      .prepare('SELECT * FROM glossary_contributions WHERE id = ?')
      .get(id) as
      | {
          id: string;
          category_id: string;
          language: ForeignLanguageCode;
          source_term: string;
          vietnamese_term: string;
          abbreviation: string | null;
          notes: string | null;
          submitted_by_user_id: string | null;
          submitted_by_name: string;
          status: ContributionStatus;
        }
      | undefined;
    if (!row) return null;

    const term = this.createTerm({
      categoryId: row.category_id,
      language: row.language,
      sourceTerm: row.source_term,
      vietnameseTerm: row.vietnamese_term,
      abbreviation: row.abbreviation ?? undefined,
      notes: row.notes ?? undefined,
      contributedById: row.submitted_by_user_id ?? reviewer.id,
      contributedByName: row.submitted_by_name,
    });

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE glossary_contributions
         SET status = 'approved', reviewed_by_user_id = ?, reviewed_by_name = ?, review_note = ?, reviewed_at = ?
         WHERE id = ?`
      )
      .run(reviewer.id, reviewer.displayName, reviewNote?.trim() || null, now, id);

    const updated = this.listContributions().find((c) => c.id === id)!;
    return { contribution: updated, term };
  }

  rejectContribution(
    id: string,
    reviewer: UserAccount,
    reviewNote?: string
  ): GlossaryContribution | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE glossary_contributions
         SET status = 'rejected', reviewed_by_user_id = ?, reviewed_by_name = ?, review_note = ?, reviewed_at = ?
         WHERE id = ?`
      )
      .run(reviewer.id, reviewer.displayName, reviewNote?.trim() || null, now, id);

    if (Number(res.changes) === 0) return null;
    return this.listContributions().find((c) => c.id === id) ?? null;
  }

  // ===================== SESSIONS & TRANSCRIPTS =====================

  createSession(input: {
    id?: string;
    title: string;
    mode: SessionMode;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
    provider: AIProviderId;
    engineMode: AppSettings['engineMode'];
    activeCategoryIds: string[];
    roomCode?: string;
  }): ConferenceSession {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions
         (id, title, mode, source_lang, target_lang, provider, engine_mode, active_category_ids, room_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.title.trim() || 'Phiên dịch Hội thảo Y khoa',
        input.mode,
        input.sourceLang,
        input.targetLang,
        input.provider,
        input.engineMode,
        JSON.stringify(input.activeCategoryIds),
        input.roomCode ?? null,
        now
      );

    return {
      id,
      title: input.title.trim() || 'Phiên dịch Hội thảo Y khoa',
      mode: input.mode,
      sourceLang: input.sourceLang,
      targetLang: input.targetLang,
      provider: input.provider,
      engineMode: input.engineMode,
      activeCategoryIds: input.activeCategoryIds,
      roomCode: input.roomCode,
      createdAt: now,
      segmentCount: 0,
    };
  }

  endSession(id: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(now, id);
  }

  updateSessionSummary(id: string, summaryMarkdown: string): void {
    this.db
      .prepare('UPDATE sessions SET summary_markdown = ? WHERE id = ?')
      .run(summaryMarkdown, id);
  }

  updateSessionTitle(id: string, title: string): void {
    this.db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title.trim(), id);
  }

  listSessions(limit = 50): ConferenceSession[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, COUNT(t.id) as segment_count
         FROM sessions s
         LEFT JOIN transcript_segments t ON t.session_id = s.id
         GROUP BY s.id
         ORDER BY s.created_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      title: string;
      mode: SessionMode;
      source_lang: LanguageCode;
      target_lang: LanguageCode;
      provider: AIProviderId;
      engine_mode: AppSettings['engineMode'];
      active_category_ids: string;
      room_code: string | null;
      summary_markdown: string | null;
      created_at: string;
      ended_at: string | null;
      segment_count: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      mode: r.mode,
      sourceLang: r.source_lang,
      targetLang: r.target_lang,
      provider: r.provider,
      engineMode: r.engine_mode,
      activeCategoryIds: JSON.parse(r.active_category_ids || '[]') as string[],
      roomCode: r.room_code ?? undefined,
      summaryMarkdown: r.summary_markdown ?? undefined,
      createdAt: r.created_at,
      endedAt: r.ended_at ?? undefined,
      segmentCount: Number(r.segment_count),
    }));
  }

  getSession(id: string): { session: ConferenceSession; segments: TranscriptSegment[] } | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as
      | {
          id: string;
          title: string;
          mode: SessionMode;
          source_lang: LanguageCode;
          target_lang: LanguageCode;
          provider: AIProviderId;
          engine_mode: AppSettings['engineMode'];
          active_category_ids: string;
          room_code: string | null;
          summary_markdown: string | null;
          created_at: string;
          ended_at: string | null;
        }
      | undefined;

    if (!row) return null;

    const segRows = this.db
      .prepare(
        `SELECT * FROM transcript_segments
         WHERE session_id = ?
         ORDER BY sequence ASC, timestamp_ms ASC`
      )
      .all(id) as Array<{
      id: string;
      session_id: string;
      sequence: number;
      timestamp_ms: number;
      speaker_label: string | null;
      source_lang: LanguageCode;
      target_lang: LanguageCode;
      source_text: string;
      translated_text: string;
      is_final: number;
      provider_used: AIProviderId;
      latency_ms: number | null;
      matched_terms_json: string;
    }>;

    const segments: TranscriptSegment[] = segRows.map((s) => ({
      id: s.id,
      sessionId: s.session_id,
      sequence: s.sequence,
      timestampMs: s.timestamp_ms,
      speakerLabel: s.speaker_label ?? undefined,
      sourceLang: s.source_lang,
      targetLang: s.target_lang,
      sourceText: s.source_text,
      translatedText: s.translated_text,
      isFinal: Boolean(s.is_final),
      providerUsed: s.provider_used,
      latencyMs: s.latency_ms ?? undefined,
      matchedTerms: JSON.parse(s.matched_terms_json || '[]') as MatchedGlossaryTerm[],
    }));

    return {
      session: {
        id: row.id,
        title: row.title,
        mode: row.mode,
        sourceLang: row.source_lang,
        targetLang: row.target_lang,
        provider: row.provider,
        engineMode: row.engine_mode,
        activeCategoryIds: JSON.parse(row.active_category_ids || '[]') as string[],
        roomCode: row.room_code ?? undefined,
        summaryMarkdown: row.summary_markdown ?? undefined,
        createdAt: row.created_at,
        endedAt: row.ended_at ?? undefined,
        segmentCount: segments.length,
      },
      segments,
    };
  }

  deleteSession(id: string): boolean {
    const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  addSegment(segment: TranscriptSegment): void {
    this.db
      .prepare(
        `INSERT INTO transcript_segments
         (id, session_id, sequence, timestamp_ms, speaker_label, source_lang, target_lang,
          source_text, translated_text, is_final, provider_used, latency_ms, matched_terms_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        segment.id,
        segment.sessionId,
        segment.sequence,
        segment.timestampMs,
        segment.speakerLabel ?? null,
        segment.sourceLang,
        segment.targetLang,
        segment.sourceText,
        segment.translatedText,
        segment.isFinal ? 1 : 0,
        segment.providerUsed,
        segment.latencyMs ?? null,
        JSON.stringify(segment.matchedTerms ?? [])
      );
  }
}
