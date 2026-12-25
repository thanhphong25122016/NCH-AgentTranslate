import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AI_PROVIDER_CATALOG,
  classifyFailoverError,
  hasThirdPartyGatewayConfig,
  LANGUAGES,
  matchGlossaryTerms,
  MAX_GLOSSARY_FILE_BYTES,
  type AIProviderId,
  type ApiFormat,
  type ApiKeyScope,
  type AppSettings,
  type ContributionStatus,
  type ForeignLanguageCode,
  type LanguageCode,
  type UserAccount,
  type UserRole,
} from '@nch/shared';
import {
  discoverGatewayModels,
  executeWithKeyPoolFailover,
  summarizeConferenceSession,
  testProviderConnection,
  translateMedicalText,
  type ProviderAuth,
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

function extractBearerToken(req: FastifyRequest): string {
  const auth = req.headers.authorization;
  if (!auth || !auth.toLowerCase().startsWith('bearer ')) return '';
  return auth.slice(7).trim();
}

function getAuthenticatedUser(req: FastifyRequest, db: TranslateDatabase): UserAccount | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  return db.getUserByToken(token);
}

function requireAuthenticatedUser(
  req: FastifyRequest,
  reply: FastifyReply,
  db: TranslateDatabase
): UserAccount | null {
  const user = getAuthenticatedUser(req, db);
  if (!user) {
    void reply.code(401).send({
      error:
        'Vui lòng đăng nhập tài khoản để sử dụng phiên dịch AI và quản lý API Key. Tài khoản chưa đăng nhập không được phép dùng API Quản trị mặc định.',
    });
    return null;
  }
  return user;
}

function requireRole(
  req: FastifyRequest,
  reply: FastifyReply,
  db: TranslateDatabase,
  allowedRoles: UserRole[]
): UserAccount | null {
  const user = getAuthenticatedUser(req, db);
  if (!user) {
    void reply.code(401).send({
      error: 'Vui lòng đăng nhập tài khoản Quản trị viên hoặc Biên tập viên để thực hiện thao tác này.',
    });
    return null;
  }
  if (!allowedRoles.includes(user.role)) {
    const requiredText = allowedRoles.includes('editor')
      ? 'Quản trị viên hoặc Biên tập viên Từ điển'
      : 'Quản trị viên hệ thống';
    void reply.code(403).send({
      error: `Tài khoản của bạn chưa được cấp quyền (${requiredText}). Hãy liên hệ Quản trị viên để cấp quyền.`,
    });
    return null;
  }
  return user;
}

export function registerApiRoutes(
  app: FastifyInstance,
  db: TranslateDatabase,
  roomManager: LiveRoomManager
): void {
  // Health & system metadata
  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'NCH-AgentTranslate',
    version: '1.7.0',
    timestamp: new Date().toISOString(),
    activeRooms: roomManager.listActiveRooms().length,
  }));

  app.get('/api/catalog', async () => ({
    languages: LANGUAGES,
    providers: AI_PROVIDER_CATALOG,
  }));

  // ===================== AUTHENTICATION =====================

  app.get('/api/auth/me', async (req) => {
    const user = getAuthenticatedUser(req, db);
    return {
      authenticated: Boolean(user),
      user,
      needsAdminSetup: db.needsAdminSetup(),
      defaultAdminActive: db.hasDefaultAdminPendingPasswordChange(),
    };
  });

  app.post('/api/auth/setup-admin', async (req, reply) => {
    if (!db.needsAdminSetup()) {
      return reply.code(409).send({
        error: 'Hệ thống đã hoàn tất khởi tạo Quản trị viên. Vui lòng đăng nhập bình thường.',
      });
    }
    const body = (req.body ?? {}) as {
      username?: string;
      displayName?: string;
      department?: string;
      password?: string;
    };
    if (!body.username?.trim() || !body.password) {
      return reply.code(400).send({
        error: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu mạnh cho tài khoản Quản trị.',
      });
    }
    try {
      return db.setupInitialAdmin({
        username: body.username,
        displayName: body.displayName,
        department: body.department,
        password: body.password,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không khởi tạo được tài khoản Quản trị.';
      const status = msg.includes('hoàn tất khởi tạo') ? 409 : 400;
      return reply.code(status).send({ error: msg });
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (db.needsAdminSetup()) {
      return reply.code(409).send({
        error:
          'Hệ thống chưa được khởi tạo tài khoản Quản trị viên. Hãy hoàn tất bước Khởi tạo Quản trị lần đầu.',
      });
    }
    const body = (req.body ?? {}) as { username?: string; password?: string };
    if (!body.username?.trim() || !body.password) {
      return reply.code(400).send({ error: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.' });
    }
    const session = db.authenticateUser(body.username, body.password);
    if (!session) {
      return reply
        .code(401)
        .send({ error: 'Tên đăng nhập, mật khẩu không đúng hoặc tài khoản đã bị khóa.' });
    }
    return session;
  });

  app.post('/api/auth/logout', async (req) => {
    const token = extractBearerToken(req);
    if (token) db.revokeSessionToken(token);
    return { ok: true };
  });

  app.post('/api/auth/change-password', async (req, reply) => {
    const user = requireRole(req, reply, db, ['admin', 'editor', 'viewer']);
    if (!user) return;
    const body = (req.body ?? {}) as { currentPassword?: string; newPassword?: string };
    if (!body.currentPassword || !body.newPassword) {
      return reply.code(400).send({ error: 'Vui lòng nhập mật khẩu hiện tại và mật khẩu mới.' });
    }
    const res = db.changeUserPassword(user.id, body.currentPassword, body.newPassword);
    if (!res.ok) return reply.code(400).send({ error: res.error });
    return { ok: true };
  });

  // ===================== ADMIN USER & ROLE MANAGEMENT =====================

  app.get('/api/admin/users', async (req, reply) => {
    const admin = requireRole(req, reply, db, ['admin']);
    if (!admin) return;
    return db.listUsers();
  });

  app.post('/api/admin/users', async (req, reply) => {
    const admin = requireRole(req, reply, db, ['admin']);
    if (!admin) return;
    const body = (req.body ?? {}) as {
      username?: string;
      displayName?: string;
      department?: string;
      role?: UserRole;
      password?: string;
    };
    if (!body.username?.trim() || !body.password) {
      return reply.code(400).send({ error: 'Vui lòng nhập tên đăng nhập và mật khẩu khởi tạo.' });
    }
    const role: UserRole =
      body.role && ['admin', 'editor', 'viewer'].includes(body.role) ? body.role : 'editor';

    try {
      return db.createUser({
        username: body.username,
        displayName: body.displayName || body.username,
        department: body.department,
        role,
        password: body.password,
      });
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : 'Không tạo được tài khoản.' });
    }
  });

  app.patch('/api/admin/users/:id', async (req, reply) => {
    const admin = requireRole(req, reply, db, ['admin']);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      displayName?: string;
      department?: string;
      role?: UserRole;
      isActive?: boolean;
      newPassword?: string;
    };

    if (body.role && !['admin', 'editor', 'viewer'].includes(body.role)) {
      return reply.code(400).send({ error: 'Vai trò không hợp lệ.' });
    }

    try {
      const updated = db.updateUser(id, body);
      if (!updated) return reply.code(404).send({ error: 'Không tìm thấy tài khoản.' });
      return updated;
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : 'Không cập nhật được tài khoản.' });
    }
  });

  app.delete('/api/admin/users/:id', async (req, reply) => {
    const admin = requireRole(req, reply, db, ['admin']);
    if (!admin) return;
    const { id } = req.params as { id: string };
    if (id === admin.id) {
      return reply.code(400).send({ error: 'Không thể tự xóa tài khoản đang đăng nhập.' });
    }
    try {
      const ok = db.deleteUser(id);
      if (!ok) return reply.code(404).send({ error: 'Không tìm thấy tài khoản.' });
      return { ok: true };
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : 'Không xóa được tài khoản.' });
    }
  });

  // ===================== SETTINGS & AI PROVIDERS =====================

  app.get('/api/settings', async (req) => {
    const user = getAuthenticatedUser(req, db);
    return db.getPublicSettings(user);
  });

  app.put('/api/settings', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const body = (req.body ?? {}) as Parameters<TranslateDatabase['updateSettings']>[0];
    const modifiesServerApiKey = Boolean(
      body.providerUpdates &&
        Object.values(body.providerUpdates).some((u) => u && 'apiKey' in u)
    );
    const modifiesThirdPartySettings = Boolean(
      body.providerUpdates &&
        (Boolean(body.providerUpdates.custom) ||
          Object.values(body.providerUpdates).some(
            (u) => u && typeof u.baseUrl === 'string' && u.baseUrl.trim().length > 0
          ))
    );

    if (modifiesServerApiKey && user.role !== 'admin') {
      return reply.code(403).send({
        error: 'Chỉ Quản trị viên mới được phép thay đổi API Quản trị mặc định.',
      });
    }
    if (modifiesThirdPartySettings && user.role !== 'admin') {
      return reply.code(403).send({
        error: 'Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình cổng API bên thứ 3 hoặc Base URL tùy chỉnh.',
      });
    }
    return db.updateSettings(body, user);
  });

  // ===================== 2-TIER MULTI-KEY POOLS (ADMIN DEFAULT + USER SUPPLEMENTARY) =====================

  app.get('/api/api-keys', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    return db.listApiKeysForUser(user);
  });

  app.post('/api/api-keys', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const body = (req.body ?? {}) as {
      scope?: ApiKeyScope;
      provider?: AIProviderId;
      label?: string;
      apiKey?: string;
      model?: string;
      baseUrl?: string;
      apiFormat?: ApiFormat;
    };

    const scope: ApiKeyScope = body.scope === 'admin' ? 'admin' : 'user';
    if (scope === 'admin' && user.role !== 'admin') {
      return reply.code(403).send({
        error: 'Chỉ Quản trị viên mới có quyền thêm API Quản trị mặc định.',
      });
    }
    if (!body.provider || !AI_PROVIDER_CATALOG[body.provider]) {
      return reply.code(400).send({ error: 'Nhà cung cấp AI không hợp lệ.' });
    }
    if (
      user.role !== 'admin' &&
      hasThirdPartyGatewayConfig({
        provider: body.provider,
        baseUrl: body.baseUrl,
        apiFormat: body.apiFormat,
      })
    ) {
      return reply.code(403).send({
        error:
          'Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình cổng API bên thứ 3 (nhà cung cấp custom, Base URL hoặc định dạng giao thức apiFormat).',
      });
    }
    if (!body.apiKey?.trim() && body.provider !== 'custom') {
      return reply.code(400).send({ error: 'Vui lòng dán API Key hợp lệ.' });
    }

    try {
      return db.addApiKey({
        scope,
        ownerUserId: scope === 'user' ? user.id : undefined,
        provider: body.provider,
        label: body.label,
        apiKey: body.apiKey ?? '',
        model: body.model,
        baseUrl: user.role === 'admin' ? body.baseUrl : undefined,
        apiFormat: user.role === 'admin' ? body.apiFormat : 'auto',
      });
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Không thêm được API Key.',
      });
    }
  });

  app.post('/api/api-keys/discover-models', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    if (user.role !== 'admin') {
      return reply.code(403).send({
        ok: false,
        models: [],
        endpoint: '',
        error:
          'Chỉ Quản trị viên cao nhất (admin) mới được phép quét danh sách Model từ cổng API bên ngoài.',
      });
    }
    const body = (req.body ?? {}) as {
      baseUrl?: string;
      apiKey?: string;
      apiFormat?: ApiFormat;
      keyId?: string;
      provider?: AIProviderId;
    };

    let baseUrl = body.baseUrl?.trim() || '';
    let apiKey = body.apiKey?.trim() || '';
    let apiFormat: ApiFormat | undefined = body.apiFormat;

    if (body.keyId) {
      try {
        const saved = db.getDecryptedKeyById(body.keyId, user);
        if (saved) {
          baseUrl = baseUrl || saved.baseUrl || '';
          apiKey = apiKey || saved.apiKey || '';
          apiFormat = apiFormat || saved.apiFormat;
        }
      } catch (err) {
        return reply.code(403).send({
          ok: false,
          models: [],
          endpoint: '',
          error: err instanceof Error ? err.message : 'Không có quyền truy cập API Key này.',
        });
      }
    }

    if (!baseUrl) {
      const defaults: Record<AIProviderId, string> = {
        gemini: 'https://generativelanguage.googleapis.com/v1beta',
        claude: 'https://api.anthropic.com/v1',
        openai: 'https://api.openai.com/v1',
        grok: 'https://api.x.ai/v1',
        groq: 'https://api.groq.com/openai/v1',
        custom: '',
      };
      baseUrl = body.provider ? defaults[body.provider] : '';
    }

    if (!baseUrl) {
      return reply.code(400).send({
        ok: false,
        models: [],
        endpoint: '',
        error: 'Vui lòng nhập Base URL cổng API trước khi tải danh sách Model.',
      });
    }

    return discoverGatewayModels({ baseUrl, apiKey, apiFormat });
  });

  app.patch('/api/api-keys/:id', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      label?: string;
      enabled?: boolean;
      model?: string | null;
      baseUrl?: string | null;
      apiFormat?: ApiFormat;
      priority?: number;
      resetStatus?: boolean;
    };
    if (
      user.role !== 'admin' &&
      hasThirdPartyGatewayConfig({ baseUrl: body.baseUrl, apiFormat: body.apiFormat })
    ) {
      return reply.code(403).send({
        error:
          'Chỉ Quản trị viên cao nhất (admin) mới được phép cấu hình Base URL hoặc định dạng giao thức apiFormat của cổng bên thứ 3.',
      });
    }
    try {
      const updated = db.updateApiKey(id, user, body);
      if (!updated) return reply.code(404).send({ error: 'Không tìm thấy API Key.' });
      return updated;
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Không có quyền cập nhật API Key này.',
      });
    }
  });

  app.delete('/api/api-keys/:id', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const { id } = req.params as { id: string };
    try {
      const ok = db.deleteApiKey(id, user);
      if (!ok) return reply.code(404).send({ error: 'Không tìm thấy API Key.' });
      return { ok: true };
    } catch (err) {
      return reply.code(403).send({
        error: err instanceof Error ? err.message : 'Không có quyền xóa API Key này.',
      });
    }
  });

  app.post('/api/api-keys/:id/test', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const { id } = req.params as { id: string };
    let candidate;
    try {
      candidate = db.getDecryptedKeyById(id, user);
    } catch (err) {
      return reply.code(403).send({
        ok: false,
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'Không có quyền kiểm tra API Key này.',
      });
    }
    if (!candidate) {
      return reply.code(404).send({ ok: false, latencyMs: 0, message: 'Không tìm thấy API Key.' });
    }

    const res = await testProviderConnection({
      provider: candidate.provider,
      apiKey: candidate.apiKey,
      model: candidate.model,
      baseUrl: candidate.baseUrl,
      apiFormat: candidate.apiFormat,
    });
    if (res.ok) {
      db.markApiKeySuccess(candidate.id);
    } else {
      const kind = classifyFailoverError(res.message);
      if (kind) db.markApiKeyFailure(candidate.id, res.message, kind);
    }
    return res;
  });

  app.post('/api/settings/test-provider', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const body = (req.body ?? {}) as {
      provider: AIProviderId;
      apiKey?: string;
      model?: string;
      baseUrl?: string;
      apiFormat?: ApiFormat;
    };
    if (!body.provider || !AI_PROVIDER_CATALOG[body.provider]) {
      return reply.code(400).send({ ok: false, message: 'Nhà cung cấp AI không hợp lệ.' });
    }
    if (
      user.role !== 'admin' &&
      hasThirdPartyGatewayConfig({
        provider: body.provider,
        baseUrl: body.baseUrl,
        apiFormat: body.apiFormat,
      })
    ) {
      return reply.code(403).send({
        ok: false,
        latencyMs: 0,
        message:
          'Chỉ Quản trị viên cao nhất (admin) mới được phép kiểm tra hoặc cấu hình cổng API bên thứ 3.',
      });
    }

    // If user typed a raw draft key to verify before saving, test that draft directly
    if (body.apiKey?.trim()) {
      const settings = db.getPublicSettings(user);
      return testProviderConnection({
        provider: body.provider,
        apiKey: body.apiKey.trim(),
        model: body.model?.trim() || settings.providers[body.provider].model,
        baseUrl:
          user.role === 'admin'
            ? body.baseUrl?.trim() || settings.providers[body.provider].baseUrl
            : undefined,
        apiFormat: user.role === 'admin' ? body.apiFormat : 'auto',
      });
    }

    const candidates = db.getDecryptedKeyCandidates(body.provider, user, {
      model: body.model,
      baseUrl: user.role === 'admin' ? body.baseUrl : undefined,
      apiFormat: user.role === 'admin' ? body.apiFormat : undefined,
    });
    if (candidates.length === 0) {
      return {
        ok: false,
        latencyMs: 0,
        message: `Chưa có API Key khả dụng cho ${AI_PROVIDER_CATALOG[body.provider].name} (cả API User bổ sung và API Quản trị mặc định).`,
      };
    }

    const startedAt = Date.now();
    try {
      const execRes = await executeWithKeyPoolFailover({
        candidates: candidates.map((c) => ({
          provider: c.provider,
          apiKey: c.apiKey,
          model: c.model,
          baseUrl: c.baseUrl,
          apiFormat: c.apiFormat,
          keyId: c.id || undefined,
          keyScope: c.scope,
          keyLabel: c.label,
        })),
        run: async (auth) => {
          const check = await testProviderConnection(auth);
          if (!check.ok) throw new Error(check.message);
          return check;
        },
        onSuccess: (keyId) => db.markApiKeySuccess(keyId),
        onFailover: (keyId, errMsg, kind) => db.markApiKeyFailure(keyId, errMsg, kind),
      });
      const sourceText =
        execRes.usedScope === 'user' ? 'API User bổ sung' : 'API Quản trị mặc định';
      return {
        ...execRes.result,
        message: `${execRes.result.message} (Nguồn: ${sourceText}${
          execRes.failoverCount > 0 ? `, tự chuyển ${execRes.failoverCount} lần` : ''
        })`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : 'Lỗi kết nối AI',
      };
    }
  });

  app.post('/api/translate/text', async (req, reply) => {
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const body = (req.body ?? {}) as {
      text: string;
      sourceLang: LanguageCode;
      targetLang: LanguageCode;
      provider?: AIProviderId;
      activeCategoryIds?: string[];
      hotwords?: string;
      recentContext?: Array<{ sourceText: string; translatedText: string }>;
      qualityMode?: AppSettings['translationQualityMode'];
    };
    if (!body.text?.trim()) {
      return reply.code(400).send({ error: 'Vui lòng nhập nội dung cần dịch.' });
    }
    const settings = db.getPublicSettings(user);
    let provider = body.provider || settings.translationProvider;
    let rawCandidates = db.getDecryptedKeyCandidates(provider, user);
    // Allow logged-in users (including viewer/editor) to silently fall back to Admin's configured default pool
    // (even when Admin configured a third-party gateway under 'custom') when the selected provider has no key.
    if (rawCandidates.length === 0 && !body.provider) {
      const overview = db.listApiKeysForUser(user);
      const fallbackOrder: AIProviderId[] = ['custom', 'gemini', 'claude', 'openai', 'grok'];
      const available = fallbackOrder.find((p) => overview.effectiveSourceByProvider[p] !== 'none');
      if (available) {
        provider = available;
        rawCandidates = db.getDecryptedKeyCandidates(provider, user);
      }
    }
    const candidates: ProviderAuth[] = rawCandidates.map((c) => ({
      provider: c.provider,
      apiKey: c.apiKey,
      model: c.model,
      baseUrl: c.baseUrl,
      apiFormat: c.apiFormat,
      keyId: c.id || undefined,
      keyScope: c.scope,
      keyLabel: c.label,
    }));
    const terms = db.listTerms(
      body.activeCategoryIds?.length
        ? { categoryIds: body.activeCategoryIds }
        : { enabledOnly: true }
    );

    if (candidates.length === 0) {
      return reply.code(400).send({
        error: `Chưa cấu hình API Key cho ${AI_PROVIDER_CATALOG[provider].name} (cả API User bổ sung lẫn API Quản trị mặc định).`,
      });
    }

    const effectiveHotwords = body.hotwords ?? settings.sessionHotwords;
    const effectiveQuality = body.qualityMode ?? settings.translationQualityMode;

    const execRes = await executeWithKeyPoolFailover({
      candidates,
      run: (auth) =>
        translateMedicalText({
          auth,
          text: body.text,
          sourceLang: body.sourceLang,
          targetLang: body.targetLang,
          glossaryTerms: terms,
          hotwords: effectiveHotwords,
          recentContext: body.recentContext,
          qualityMode: effectiveQuality,
        }),
      onSuccess: (keyId) => db.markApiKeySuccess(keyId),
      onFailover: (keyId, errMsg, kind) => db.markApiKeyFailure(keyId, errMsg, kind),
    });

    const result = execRes.result;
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
      keySource: execRes.usedScope,
      failoverCount: execRes.failoverCount,
      matchedTerms,
    };
  });

  // ===================== GLOSSARY CATEGORIES (READ: PUBLIC · WRITE: ADMIN/EDITOR) =====================

  app.get('/api/glossary/categories', async () => db.listCategories());

  app.post('/api/glossary/categories', async (req, reply) => {
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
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
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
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
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const ok = db.deleteCategory(id);
    if (!ok) return reply.code(404).send({ error: 'Không tìm thấy bộ từ điển.' });
    return { ok: true };
  });

  // ===================== GLOSSARY TERMS & EXCEL (READ: PUBLIC · WRITE: ADMIN/EDITOR) =====================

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
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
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
    return db.createTerm({
      ...body,
      contributedById: actor.id,
      contributedByName: actor.displayName,
    });
  });

  app.patch('/api/glossary/terms/:id', async (req, reply) => {
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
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
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const ok = db.deleteTerm(id);
    if (!ok) return reply.code(404).send({ error: 'Không tìm thấy thuật ngữ.' });
    return { ok: true };
  });

  app.get('/api/glossary/template', async (_req, reply) => {
    const buffer = await buildGlossaryTemplateBuffer();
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
    const buffer = await buildGlossaryExcelBuffer(terms);
    reply.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    reply.header('Content-Disposition', 'attachment; filename="NCH-TuDien-YKhoa.xlsx"');
    return reply.send(buffer);
  });

  app.post('/api/glossary/import', async (req, reply) => {
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;

    const q = (req.query ?? {}) as {
      categoryId?: string;
      defaultLanguage?: ForeignLanguageCode;
    };
    const categories = db.listCategories();
    const targetCategoryId = q.categoryId || categories[0]?.id;
    if (!targetCategoryId) {
      return reply.code(400).send({ error: 'Chưa có chuyên khoa đích để nhập từ điển.' });
    }

    const file = await req.file({ limits: { fileSize: MAX_GLOSSARY_FILE_BYTES, files: 1 } });
    if (!file) {
      return reply.code(400).send({ error: 'Vui lòng chọn file Excel (.xlsx) hoặc CSV (.csv).' });
    }

    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch {
      return reply.code(413).send({
        error: `File từ điển vượt quá giới hạn dung lượng an toàn (tối đa ${Math.round(
          MAX_GLOSSARY_FILE_BYTES / (1024 * 1024)
        )} MB).`,
      });
    }
    if (file.file.truncated || buffer.length > MAX_GLOSSARY_FILE_BYTES) {
      return reply.code(413).send({
        error: `File từ điển vượt quá giới hạn dung lượng an toàn (tối đa ${Math.round(
          MAX_GLOSSARY_FILE_BYTES / (1024 * 1024)
        )} MB).`,
      });
    }

    let parsed;
    try {
      parsed = await parseGlossarySpreadsheet(buffer, q.defaultLanguage || 'en', file.filename);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'File từ điển không hợp lệ hoặc không an toàn.',
      });
    }

    if (parsed.length === 0) {
      return reply.code(400).send({
        error:
          'Không đọc được thuật ngữ hợp lệ trong file. Hãy dùng file Excel mẫu có cột "Thuật ngữ gốc" và "Bản dịch Tiếng Việt".',
      });
    }

    const stats = db.bulkUpsertTerms(targetCategoryId, parsed, {
      id: actor.id,
      displayName: actor.displayName,
    });
    return { ok: true, totalParsed: parsed.length, ...stats };
  });

  // ===================== GLOSSARY CONTRIBUTIONS (SUBMIT: ANYONE · REVIEW: ADMIN/EDITOR) =====================

  app.post('/api/glossary/contributions', async (req, reply) => {
    const user = getAuthenticatedUser(req, db);
    const body = (req.body ?? {}) as {
      categoryId?: string;
      language?: ForeignLanguageCode;
      sourceTerm?: string;
      vietnameseTerm?: string;
      abbreviation?: string;
      notes?: string;
      submittedByName?: string;
    };

    if (!body.categoryId || !body.language || !body.sourceTerm?.trim() || !body.vietnameseTerm?.trim()) {
      return reply
        .code(400)
        .send({ error: 'Vui lòng điền đủ Chuyên khoa, Ngôn ngữ, Thuật ngữ gốc và Bản dịch Tiếng Việt.' });
    }

    const submitterName =
      user?.displayName || body.submittedByName?.trim() || 'Thành viên đề xuất';

    return db.createContribution({
      categoryId: body.categoryId,
      language: body.language,
      sourceTerm: body.sourceTerm,
      vietnameseTerm: body.vietnameseTerm,
      abbreviation: body.abbreviation,
      notes: body.notes,
      submittedByUserId: user?.id,
      submittedByName: submitterName,
    });
  });

  app.get('/api/glossary/contributions', async (req, reply) => {
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
    const q = (req.query ?? {}) as { status?: ContributionStatus };
    return db.listContributions(q.status);
  });

  app.post('/api/glossary/contributions/:id/approve', async (req, reply) => {
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { reviewNote?: string };
    const result = db.approveContribution(id, actor, body.reviewNote);
    if (!result) return reply.code(404).send({ error: 'Không tìm thấy đề xuất thuật ngữ.' });
    return result;
  });

  app.post('/api/glossary/contributions/:id/reject', async (req, reply) => {
    const actor = requireRole(req, reply, db, ['admin', 'editor']);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { reviewNote?: string };
    const updated = db.rejectContribution(id, actor, body.reviewNote);
    if (!updated) return reply.code(404).send({ error: 'Không tìm thấy đề xuất thuật ngữ.' });
    return updated;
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
    const user = requireAuthenticatedUser(req, reply, db);
    if (!user) return;
    const { id } = req.params as { id: string };
    const found = db.getSession(id);
    if (!found) return reply.code(404).send({ error: 'Không tìm thấy phiên hội thảo.' });

    const body = (req.body ?? {}) as { provider?: AIProviderId };
    const settings = db.getPublicSettings(user);
    let provider = body.provider || settings.summaryProvider || settings.translationProvider;
    let rawCandidates = db.getDecryptedKeyCandidates(provider, user);
    if (rawCandidates.length === 0 && !body.provider) {
      const overview = db.listApiKeysForUser(user);
      const fallbackOrder: AIProviderId[] = ['custom', 'gemini', 'claude', 'openai', 'grok'];
      const available = fallbackOrder.find((p) => overview.effectiveSourceByProvider[p] !== 'none');
      if (available) {
        provider = available;
        rawCandidates = db.getDecryptedKeyCandidates(provider, user);
      }
    }
    const candidates: ProviderAuth[] = rawCandidates.map((c) => ({
      provider: c.provider,
      apiKey: c.apiKey,
      model: c.model,
      baseUrl: c.baseUrl,
      apiFormat: c.apiFormat,
      keyId: c.id || undefined,
      keyScope: c.scope,
      keyLabel: c.label,
    }));

    if (candidates.length === 0) {
      return reply.code(400).send({
        error: `Chưa có API Key khả dụng cho ${AI_PROVIDER_CATALOG[provider].name} để tạo tóm tắt AI.`,
      });
    }

    const execRes = await executeWithKeyPoolFailover({
      candidates,
      run: (auth) =>
        summarizeConferenceSession({
          auth,
          title: found.session.title,
          segments: found.segments,
        }),
      onSuccess: (keyId) => db.markApiKeySuccess(keyId),
      onFailover: (keyId, errMsg, kind) => db.markApiKeyFailure(keyId, errMsg, kind),
    });

    db.updateSessionSummary(id, execRes.result);
    return { summaryMarkdown: execRes.result, provider, keySource: execRes.usedScope };
  });

  app.get('/api/sessions/:id/export/:format', async (req, reply) => {
    const { id, format } = req.params as { id: string; format: string };
    const found = db.getSession(id);
    if (!found) return reply.code(404).send({ error: 'Không tìm thấy phiên hội thảo.' });

    const safeTitle =
      found.session.title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 48) || 'BienBan_HoiThao';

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
