import type { FastifyInstance } from 'fastify';
import {
  AI_PROVIDER_CATALOG,
  LANGUAGES,
  matchGlossaryTerms,
  type AIProviderId,
  type ForeignLanguageCode,
  type LanguageCode,
} from '@nch/shared';
import {
  summarizeConferenceSession,
  testProviderConnection,
  translateMedicalText,
} from './ai/textProviders.js';
import type { TranslateDatabase } from './db.js';
import {
  buildDocxExport,
  buildGlossaryExcelBuffer,
  buildGlossaryTemplateBuffer,
  buildSrtExport,
  buildTextExport,
  parseGlossarySpreadsheet,
} from './exporters.js';
import type { LiveRoomManager } from './rooms.js';

export function registerApiRoutes(
  app: FastifyInstance,
  db: TranslateDatabase,
  roomManager: LiveRoomManager
): void {
  // Health & system metadata
  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'NCH-AgentTranslate',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    activeRooms: roomManager.listActiveRooms().length,
  }));

  app.get('/api/catalog', async () => ({
    languages: LANGUAGES,
    providers: AI_PROVIDER_CATALOG,
  }));

  // ===================== SETTINGS & AI PROVIDERS =====================

  app.get('/api/settings', async () => db.getPublicSettings());

  app.put('/api/settings', async (req) => {
    const body = (req.body ?? {}) as Parameters<TranslateDatabase['updateSettings']>[0];
    return db.updateSettings(body);
  });

  app.post('/api/settings/test-provider', async (req, reply) => {
    const body = (req.body ?? {}) as {
      provider: AIProviderId;
      apiKey?: string;
      model?: string;
      baseUrl?: string;
    };
    if (!body.provider || !AI_PROVIDER_CATALOG[body.provider]) {
      return reply.code(400).send({ ok: false, message: 'Nhà cung cấp AI không hợp lệ.' });
    }

    const creds = db.resolveProviderCredentials(body.provider, {
      apiKey: body.apiKey,
      model: body.model,
      baseUrl: body.baseUrl,
    });

    if (!creds.apiKey && body.provider !== 'custom') {
      return {
        ok: false,
        latencyMs: 0,
        message: `Chưa có API Key cho ${AI_PROVIDER_CATALOG[body.provider].name}.`,
      };
    }

    return testProviderConnection({
      provider: body.provider,
      apiKey: creds.apiKey,
      model: creds.model,
      baseUrl: creds.baseUrl,
    });
  });

  // One-off HTTP text translation (helpful for quick testing & mobile fallback)
  app.post('/api/translate/text', async (req, reply) => {
    const body = (req.body ?? {}) as {
      text: string;
      sourceLang: LanguageCode;
      targetLang: LanguageCode;
      provider?: AIProviderId;
      activeCategoryIds?: string[];
      clientApiKey?: string;
    };
    if (!body.text?.trim()) {
      return reply.code(400).send({ error: 'Vui lòng nhập nội dung cần dịch.' });
    }
    const settings = db.getPublicSettings();
    const provider = body.provider || settings.translationProvider;
    const creds = db.resolveProviderCredentials(provider, { apiKey: body.clientApiKey });
    const terms = db.listTerms(
      body.activeCategoryIds?.length
        ? { categoryIds: body.activeCategoryIds }
        : { enabledOnly: true }
    );

    if (!creds.apiKey && provider !== 'custom') {
      return reply
        .code(400)
        .send({ error: `Chưa cấu hình API Key cho ${AI_PROVIDER_CATALOG[provider].name}.` });
    }

    const result = await translateMedicalText({
      auth: {
        provider,
        apiKey: creds.apiKey,
        model: creds.model,
        baseUrl: creds.baseUrl,
      },
      text: body.text,
      sourceLang: body.sourceLang,
      targetLang: body.targetLang,
      glossaryTerms: terms,
    });

    const matchedTerms = matchGlossaryTerms({
      sourceText: body.text,
      translatedText: result.translatedText,
      sourceLang: body.sourceLang,
      targetLang: body.targetLang,
      terms,
    });

    return {
      sourceText: body.text,
      translatedText: result.translatedText,
      latencyMs: result.latencyMs,
      provider,
      matchedTerms,
    };
  });

  // ===================== GLOSSARY CATEGORIES =====================

  app.get('/api/glossary/categories', async () => db.listCategories());

  app.post('/api/glossary/categories', async (req, reply) => {
    const body = (req.body ?? {}) as {
      name: string;
      description?: string;
      specialty?: string;
      enabled?: boolean;
    };
    if (!body.name?.trim()) {
      return reply.code(400).send({ error: 'Tên bộ từ điển không được để trống.' });
    }
    return db.createCategory(body);
  });

  app.patch('/api/glossary/categories/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      name?: string;
      description?: string;
      specialty?: string;
      enabled?: boolean;
    };
    const updated = db.updateCategory(id, body);
    if (!updated) return reply.code(404).send({ error: 'Không tìm thấy bộ từ điển.' });
    return updated;
  });

  app.delete('/api/glossary/categories/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = db.deleteCategory(id);
    if (!ok) return reply.code(404).send({ error: 'Không tìm thấy bộ từ điển.' });
    return { ok: true };
  });

  // ===================== GLOSSARY TERMS & EXCEL IMPORT/EXPORT =====================

  app.get('/api/glossary/terms', async (req) => {
    const q = (req.query ?? {}) as {
      categoryId?: string;
      language?: ForeignLanguageCode;
      search?: string;
      enabledOnly?: string;
    };
    return db.listTerms({
      categoryId: q.categoryId || undefined,
      language: q.language || undefined,
      search: q.search || undefined,
      enabledOnly: q.enabledOnly === 'true',
    });
  });

  app.post('/api/glossary/terms', async (req, reply) => {
    const body = (req.body ?? {}) as {
      categoryId: string;
      language: ForeignLanguageCode;
      sourceTerm: string;
      vietnameseTerm: string;
      abbreviation?: string;
      notes?: string;
    };
    if (!body.categoryId || !body.language || !body.sourceTerm?.trim() || !body.vietnameseTerm?.trim()) {
      return reply
        .code(400)
        .send({ error: 'Vui lòng điền đủ Chuyên khoa, Ngôn ngữ, Thuật ngữ gốc và Nghĩa Tiếng Việt.' });
    }
    return db.createTerm(body);
  });

  app.patch('/api/glossary/terms/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      categoryId?: string;
      language?: ForeignLanguageCode;
      sourceTerm?: string;
      vietnameseTerm?: string;
      abbreviation?: string;
      notes?: string;
    };
    const updated = db.updateTerm(id, body);
    if (!updated) return reply.code(404).send({ error: 'Không tìm thấy thuật ngữ.' });
    return updated;
  });

  app.delete('/api/glossary/terms/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = db.deleteTerm(id);
    if (!ok) return reply.code(404).send({ error: 'Không tìm thấy thuật ngữ.' });
    return { ok: true };
  });

  app.get('/api/glossary/template', async (_req, reply) => {
    const buffer = buildGlossaryTemplateBuffer();
    reply.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    reply.header('Content-Disposition', 'attachment; filename="NCH-Mau-TuDien-YKhoa.xlsx"');
    return reply.send(buffer);
  });

  app.get('/api/glossary/export', async (req, reply) => {
    const q = (req.query ?? {}) as { categoryId?: string; language?: ForeignLanguageCode };
    const terms = db.listTerms({
      categoryId: q.categoryId || undefined,
      language: q.language || undefined,
    });
    const buffer = buildGlossaryExcelBuffer(terms);
    reply.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    reply.header('Content-Disposition', 'attachment; filename="NCH-TuDien-YKhoa.xlsx"');
    return reply.send(buffer);
  });

  app.post('/api/glossary/import', async (req, reply) => {
    const q = (req.query ?? {}) as {
      categoryId?: string;
      defaultLanguage?: ForeignLanguageCode;
    };
    const categories = db.listCategories();
    const targetCategoryId = q.categoryId || categories[0]?.id;
    if (!targetCategoryId) {
      return reply.code(400).send({ error: 'Chưa có chuyên khoa đích để nhập từ điển.' });
    }

    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'Vui lòng chọn file Excel (.xlsx) hoặc CSV (.csv).' });
    }

    const buffer = await file.toBuffer();
    const parsed = parseGlossarySpreadsheet(buffer, q.defaultLanguage || 'en');
    if (parsed.length === 0) {
      return reply.code(400).send({
        error:
          'Không đọc được thuật ngữ hợp lệ trong file. Hãy dùng file Excel mẫu có cột "Thuật ngữ gốc" và "Bản dịch Tiếng Việt".',
      });
    }

    const stats = db.bulkUpsertTerms(targetCategoryId, parsed);
    return { ok: true, totalParsed: parsed.length, ...stats };
  });

  // ===================== SESSIONS, HISTORY, SUMMARY & EXPORTS =====================

  app.get('/api/sessions', async () => db.listSessions(60));

  app.get('/api/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const found = db.getSession(id);
    if (!found) return reply.code(404).send({ error: 'Không tìm thấy phiên hội thảo.' });
    return found;
  });

  app.patch('/api/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { title?: string };
    if (!body.title?.trim()) {
      return reply.code(400).send({ error: 'Tiêu đề không được để trống.' });
    }
    db.updateSessionTitle(id, body.title);
    const updated = db.getSession(id);
    if (!updated) return reply.code(404).send({ error: 'Không tìm thấy phiên hội thảo.' });
    return updated.session;
  });

  app.delete('/api/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = db.deleteSession(id);
    if (!ok) return reply.code(404).send({ error: 'Không tìm thấy phiên hội thảo.' });
    return { ok: true };
  });

  app.post('/api/sessions/:id/summarize', async (req, reply) => {
    const { id } = req.params as { id: string };
    const found = db.getSession(id);
    if (!found) return reply.code(404).send({ error: 'Không tìm thấy phiên hội thảo.' });

    const body = (req.body ?? {}) as { provider?: AIProviderId; clientApiKey?: string };
    const settings = db.getPublicSettings();
    const provider = body.provider || settings.summaryProvider || settings.translationProvider;
    const creds = db.resolveProviderCredentials(provider, { apiKey: body.clientApiKey });

    if (!creds.apiKey && provider !== 'custom') {
      return reply.code(400).send({
        error: `Chưa có API Key cho ${AI_PROVIDER_CATALOG[provider].name} để tạo tóm tắt AI.`,
      });
    }

    const summary = await summarizeConferenceSession({
      auth: {
        provider,
        apiKey: creds.apiKey,
        model: creds.model,
        baseUrl: creds.baseUrl,
      },
      title: found.session.title,
      segments: found.segments,
    });

    db.updateSessionSummary(id, summary);
    return { summaryMarkdown: summary, provider };
  });

  app.get('/api/sessions/:id/export/:format', async (req, reply) => {
    const { id, format } = req.params as { id: string; format: string };
    const found = db.getSession(id);
    if (!found) return reply.code(404).send({ error: 'Không tìm thấy phiên hội thảo.' });

    const safeTitle = found.session.title
      .replace(/[^\p{L}\p{N}_-]+/gu, '_')
      .slice(0, 48) || 'BienBan_HoiThao';

    if (format === 'docx') {
      const buffer = await buildDocxExport(found.session, found.segments);
      reply.header(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      reply.header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(`${safeTitle}.docx`)}`
      );
      return reply.send(buffer);
    }

    if (format === 'srt') {
      const srt = buildSrtExport(found.segments);
      reply.header('Content-Type', 'application/x-subrip; charset=utf-8');
      reply.header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(`${safeTitle}.srt`)}`
      );
      return reply.send(srt);
    }

    if (format === 'txt') {
      const txt = buildTextExport(found.session, found.segments);
      reply.header('Content-Type', 'text/plain; charset=utf-8');
      reply.header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(`${safeTitle}.txt`)}`
      );
      return reply.send(txt);
    }

    return reply.code(400).send({ error: 'Định dạng xuất không hỗ trợ (chọn docx, srt hoặc txt).' });
  });

  // ===================== LIVE QR CONFERENCE ROOMS =====================

  app.get('/api/rooms', async () => roomManager.listActiveRooms());

  app.get('/api/rooms/:code', async (req, reply) => {
    const { code } = req.params as { code: string };
    const room = roomManager.getRoomInfo(code);
    if (!room) return reply.code(404).send({ error: 'Không tìm thấy phòng hội thảo.' });
    return room;
  });
}
