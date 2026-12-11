import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  AI_PROVIDER_CATALOG,
  SEED_GLOSSARY_CATEGORIES,
  SEED_GLOSSARY_TERMS,
  type AIProviderId,
  type AppSettings,
  type ConferenceSession,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type GlossaryTerm,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type ProviderConfigStatus,
  type SessionMode,
  type TranscriptSegment,
} from '@nch/shared';
import { decryptSecret, encryptSecret, maskSecret } from './crypto.js';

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
  translationProvider: AppSettings['translationProvider'];
  summaryProvider: AppSettings['summaryProvider'];
  enableTts: boolean;
  ttsVoice: string;
  ttsRate: number;
  fontSizePx: number;
  ledTheme: 'dark' | 'light';
  saveHistoryLocally: boolean;
  allowClientKeyOverride: boolean;
  providers: Record<AIProviderId, StoredProviderSecret>;
}

function defaultSettingsDoc(): StoredSettingsDoc {
  const providers = {} as Record<AIProviderId, StoredProviderSecret>;
  for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
    const meta = AI_PROVIDER_CATALOG[id];
    providers[id] = {
      model: meta.defaultTextModel,
      liveModel: meta.defaultLiveModel,
      sttModel: meta.defaultSttModel,
      baseUrl: id === 'custom' ? 'http://localhost:11434/v1' : undefined,
    };
  }

  return {
    engineMode: 'live_direct',
    liveProvider: 'gemini',
    sttProvider: 'gemini',
    translationProvider: 'gemini',
    summaryProvider: 'gemini',
    enableTts: false,
    ttsVoice: 'default',
    ttsRate: 1.0,
    fontSizePx: 26,
    ledTheme: 'dark',
    saveHistoryLocally: true,
    allowClientKeyOverride: true,
    providers,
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

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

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
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (category_id) REFERENCES glossary_categories(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_glossary_terms_lang ON glossary_terms(language);
      CREATE INDEX IF NOT EXISTS idx_glossary_terms_cat ON glossary_terms(category_id);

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
    `);
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();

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
         (id, category_id, language, source_term, vietnamese_term, abbreviation, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      // Pick up optional env keys for first-run convenience
      const envKeys: Partial<Record<AIProviderId, string | undefined>> = {
        gemini: process.env.GEMINI_API_KEY,
        openai: process.env.OPENAI_API_KEY,
        claude: process.env.ANTHROPIC_API_KEY,
        grok: process.env.XAI_API_KEY,
      };
      for (const [provider, rawKey] of Object.entries(envKeys) as [AIProviderId, string | undefined][]) {
        if (rawKey?.trim()) {
          doc.providers[provider].encryptedKey = encryptSecret(rawKey.trim(), this.masterKey);
        }
      }
      this.saveSettingsDoc(doc);
    }
  }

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
      return {
        ...defaults,
        ...parsed,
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

  getPublicSettings(): AppSettings {
    const doc = this.loadSettingsDoc();
    const providers = {} as Record<AIProviderId, ProviderConfigStatus>;
    for (const id of Object.keys(AI_PROVIDER_CATALOG) as AIProviderId[]) {
      const p = doc.providers[id];
      let maskedKey: string | undefined;
      let hasServerKey = false;
      if (p.encryptedKey) {
        try {
          const decrypted = decryptSecret(p.encryptedKey, this.masterKey);
          if (decrypted.trim()) {
            hasServerKey = true;
            maskedKey = maskSecret(decrypted);
          }
        } catch {
          hasServerKey = false;
        }
      }
      providers[id] = {
        provider: id,
        hasServerKey,
        maskedKey,
        model: p.model,
        liveModel: p.liveModel,
        sttModel: p.sttModel,
        baseUrl: p.baseUrl,
      };
    }

    return {
      engineMode: doc.engineMode,
      liveProvider: doc.liveProvider,
      sttProvider: doc.sttProvider,
      translationProvider: doc.translationProvider,
      summaryProvider: doc.summaryProvider,
      enableTts: doc.enableTts,
      ttsVoice: doc.ttsVoice,
      ttsRate: doc.ttsRate,
      fontSizePx: doc.fontSizePx,
      ledTheme: doc.ledTheme,
      saveHistoryLocally: doc.saveHistoryLocally,
      allowClientKeyOverride: doc.allowClientKeyOverride,
      providers,
    };
  }

  updateSettings(patch: {
    engineMode?: AppSettings['engineMode'];
    liveProvider?: AppSettings['liveProvider'];
    sttProvider?: AppSettings['sttProvider'];
    translationProvider?: AppSettings['translationProvider'];
    summaryProvider?: AppSettings['summaryProvider'];
    enableTts?: boolean;
    ttsVoice?: string;
    ttsRate?: number;
    fontSizePx?: number;
    ledTheme?: 'dark' | 'light';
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
  }): AppSettings {
    const doc = this.loadSettingsDoc();
    if (patch.engineMode) doc.engineMode = patch.engineMode;
    if (patch.liveProvider) doc.liveProvider = patch.liveProvider;
    if (patch.sttProvider) doc.sttProvider = patch.sttProvider;
    if (patch.translationProvider) doc.translationProvider = patch.translationProvider;
    if (patch.summaryProvider) doc.summaryProvider = patch.summaryProvider;
    if (typeof patch.enableTts === 'boolean') doc.enableTts = patch.enableTts;
    if (typeof patch.ttsVoice === 'string') doc.ttsVoice = patch.ttsVoice;
    if (typeof patch.ttsRate === 'number') doc.ttsRate = patch.ttsRate;
    if (typeof patch.fontSizePx === 'number') doc.fontSizePx = patch.fontSizePx;
    if (patch.ledTheme) doc.ledTheme = patch.ledTheme;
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
        if (update.apiKey === null) {
          delete doc.providers[id].encryptedKey;
        } else if (typeof update.apiKey === 'string' && update.apiKey.trim()) {
          doc.providers[id].encryptedKey = encryptSecret(update.apiKey.trim(), this.masterKey);
        }
        if (typeof update.model === 'string' && update.model.trim()) {
          doc.providers[id].model = update.model.trim();
        }
        if (typeof update.liveModel === 'string' && update.liveModel.trim()) {
          doc.providers[id].liveModel = update.liveModel.trim();
        }
        if (typeof update.sttModel === 'string' && update.sttModel.trim()) {
          doc.providers[id].sttModel = update.sttModel.trim();
        }
        if (typeof update.baseUrl === 'string') {
          doc.providers[id].baseUrl = update.baseUrl.trim();
        }
      }
    }

    this.saveSettingsDoc(doc);
    return this.getPublicSettings();
  }

  resolveProviderCredentials(
    provider: AIProviderId,
    clientOverride?: { apiKey?: string; model?: string; baseUrl?: string }
  ): { apiKey: string; model: string; liveModel?: string; sttModel?: string; baseUrl?: string } {
    const doc = this.loadSettingsDoc();
    const p = doc.providers[provider];
    let serverKey = '';
    if (p?.encryptedKey) {
      try {
        serverKey = decryptSecret(p.encryptedKey, this.masterKey).trim();
      } catch {
        serverKey = '';
      }
    }

    const useClientKey = doc.allowClientKeyOverride && Boolean(clientOverride?.apiKey?.trim());
    return {
      apiKey: useClientKey ? clientOverride!.apiKey!.trim() : serverKey,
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
        '(t.source_term LIKE ? OR t.vietnamese_term LIKE ? OR COALESCE(t.abbreviation, \'\') LIKE ? OR COALESCE(t.notes, \'\') LIKE ?)'
      );
      params.push(like, like, like, like);
    }

    const sql = `
      SELECT t.id, t.category_id, t.language, t.source_term, t.vietnamese_term,
             t.abbreviation, t.notes, t.created_at, t.updated_at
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
  }): GlossaryTerm {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO glossary_terms
         (id, category_id, language, source_term, vietnamese_term, abbreviation, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.categoryId,
        input.language,
        input.sourceTerm.trim(),
        input.vietnameseTerm.trim(),
        input.abbreviation?.trim() || null,
        input.notes?.trim() || null,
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
    }>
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
       (id, category_id, language, source_term, vietnamese_term, abbreviation, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
