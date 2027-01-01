import type {
  AIProviderId,
  ApiFormat,
  ApiKeyPoolOverview,
  ApiKeyScope,
  AppSettings,
  AuthSessionResponse,
  AuthStatusResponse,
  ConferenceSession,
  ContributionStatus,
  ForeignLanguageCode,
  GlossaryCategory,
  GlossaryContribution,
  GlossaryTerm,
  LanguageCode,
  LiveRoomInfo,
  ManagedApiKey,
  TranscriptSegment,
  UserAccount,
  UserRole,
} from '@nch/shared';
import { standaloneStore } from './standaloneRuntime';

const SERVER_URL_STORAGE_KEY = 'nch_server_base_url';
const CLIENT_KEYS_STORAGE_KEY = 'nch_client_api_keys';
const AUTH_TOKEN_STORAGE_KEY = 'nch_auth_token';

export type RuntimeMode = 'server' | 'standalone';

let currentRuntimeMode: RuntimeMode = 'server';

export function getRuntimeMode(): RuntimeMode {
  return currentRuntimeMode;
}

export function getStoredServerUrl(): string {
  try {
    return (localStorage.getItem(SERVER_URL_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setStoredServerUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) {
    localStorage.removeItem(SERVER_URL_STORAGE_KEY);
  } else {
    localStorage.setItem(SERVER_URL_STORAGE_KEY, clean);
  }
}

export function getAuthToken(): string {
  try {
    return (localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (!token?.trim()) {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    } else {
      localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token.trim());
    }
  } catch {
    // ignore storage errors
  }
}

export function getClientApiKeys(): Partial<Record<AIProviderId, string>> {
  try {
    const raw = localStorage.getItem(CLIENT_KEYS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Partial<Record<AIProviderId, string>>) : {};
  } catch {
    return {};
  }
}

export function saveClientApiKey(provider: AIProviderId, key: string): void {
  const current = getClientApiKeys();
  const clean = key.trim();
  if (!clean) {
    delete current[provider];
  } else {
    current[provider] = clean;
  }
  localStorage.setItem(CLIENT_KEYS_STORAGE_KEY, JSON.stringify(current));
}

export function resolveApiBase(): string {
  const custom = getStoredServerUrl();
  if (custom) return custom;
  return '';
}

export function resolveWsUrl(): string {
  const custom = getStoredServerUrl();
  if (custom) {
    const parsed = new URL(custom);
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${parsed.host}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

/**
 * Automatically probes whether a live NCH Backend Server is reachable.
 * On GitHub Pages (or offline desktop/mobile before configuring a hospital server),
 * switches seamlessly into full-featured Browser Standalone Mode.
 */
export async function detectRuntimeMode(): Promise<RuntimeMode> {
  const customServer = getStoredServerUrl();
  const isGitHubPages =
    typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io');
  const isNativeShell =
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window ||
      'Capacitor' in window ||
      window.location.protocol === 'tauri:' ||
      window.location.protocol === 'capacitor:' ||
      window.location.hostname === 'tauri.localhost');

  if ((isGitHubPages || isNativeShell) && !customServer) {
    currentRuntimeMode = 'standalone';
    return 'standalone';
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2200);
    const res = await fetch(`${resolveApiBase()}/api/health`, { signal: controller.signal });
    window.clearTimeout(timer);
    if (res.ok) {
      const data = (await res.json()) as { status?: string };
      if (data.status === 'ok') {
        currentRuntimeMode = 'server';
        return 'server';
      }
    }
  } catch {
    // Fallback cleanly to browser standalone mode
  }

  currentRuntimeMode = 'standalone';
  return 'standalone';
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const res = await fetch(`${resolveApiBase()}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    let message = `Lỗi máy chủ (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      message = data.error || data.message || message;
    } catch {
      const txt = await res.text();
      if (txt) message = txt.slice(0, 200);
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

function notifyExtensionSyncNeeded(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('nch:sync-extension-needed'));
  }
}

async function withExtensionSync<T>(promise: Promise<T>): Promise<T> {
  const res = await promise;
  notifyExtensionSyncNeeded();
  return res;
}

export const api = {
  health: () =>
    currentRuntimeMode === 'standalone'
      ? Promise.resolve({
          status: 'ok',
          service: 'NCH-AgentTranslate (Standalone)',
          version: '1.8.0',
          activeRooms: 0,
        })
      : apiFetch<{ status: string; service: string; version: string; activeRooms: number }>(
          '/api/health'
        ),

  // Auth
  authMe: (): Promise<AuthStatusResponse> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.authMe(getAuthToken())
      : apiFetch<AuthStatusResponse>('/api/auth/me'),

  setupInitialAdmin: async (payload: {
    username: string;
    displayName?: string;
    department?: string;
    password: string;
  }): Promise<AuthSessionResponse> => {
    const res =
      currentRuntimeMode === 'standalone'
        ? await standaloneStore.setupInitialAdmin(payload)
        : await apiFetch<AuthSessionResponse>('/api/auth/setup-admin', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
    setAuthToken(res.token);
    notifyExtensionSyncNeeded();
    return res;
  },

  login: async (username: string, password: string): Promise<AuthSessionResponse> => {
    const res =
      currentRuntimeMode === 'standalone'
        ? await standaloneStore.login(username, password)
        : await apiFetch<AuthSessionResponse>('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ username, password }),
          });
    setAuthToken(res.token);
    notifyExtensionSyncNeeded();
    return res;
  },

  logout: async (): Promise<void> => {
    try {
      if (currentRuntimeMode === 'standalone') {
        await standaloneStore.logout(getAuthToken());
      } else {
        await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
      }
    } finally {
      setAuthToken(null);
      notifyExtensionSyncNeeded();
    }
  },

  changePassword: async (currentPassword: string, newPassword: string) => {
    if (currentRuntimeMode === 'standalone') {
      await standaloneStore.changePassword(getAuthToken(), currentPassword, newPassword);
      return { ok: true };
    }
    return apiFetch<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  // Admin User Management
  adminListUsers: (): Promise<UserAccount[]> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.adminListUsers(getAuthToken())
      : apiFetch<UserAccount[]>('/api/admin/users'),

  adminCreateUser: (payload: {
    username: string;
    displayName: string;
    department?: string;
    role: UserRole;
    password: string;
  }): Promise<UserAccount> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.adminCreateUser(getAuthToken(), payload)
      : apiFetch<UserAccount>('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),

  adminUpdateUser: (
    id: string,
    patch: {
      displayName?: string;
      department?: string;
      role?: UserRole;
      isActive?: boolean;
      newPassword?: string;
    }
  ): Promise<UserAccount> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.adminUpdateUser(getAuthToken(), id, patch)
      : apiFetch<UserAccount>(`/api/admin/users/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }),

  adminDeleteUser: (id: string): Promise<{ ok: boolean }> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.adminDeleteUser(getAuthToken(), id)
      : apiFetch<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        }),

  // Settings
  getSettings: (): Promise<AppSettings> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.getSettings(getAuthToken())
      : apiFetch<AppSettings>('/api/settings'),

  updateSettings: (patch: Record<string, unknown>): Promise<AppSettings> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.updateSettings(getAuthToken(), patch)
        : apiFetch<AppSettings>('/api/settings', {
            method: 'PUT',
            body: JSON.stringify(patch),
          })
    ),

  // 2-Tier API Key Pools (1: Admin Default Pool, 2: User Supplementary Pool)
  listApiKeys: (): Promise<ApiKeyPoolOverview> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.listApiKeys(getAuthToken())
      : apiFetch<ApiKeyPoolOverview>('/api/api-keys'),

  addApiKey: (payload: {
    scope: ApiKeyScope;
    provider: AIProviderId;
    label?: string;
    apiKey: string;
    model?: string;
    baseUrl?: string;
    apiFormat?: ApiFormat;
  }): Promise<ManagedApiKey> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.addApiKey(getAuthToken(), payload)
        : apiFetch<ManagedApiKey>('/api/api-keys', {
            method: 'POST',
            body: JSON.stringify(payload),
          })
    ),

  discoverModels: (payload: {
    baseUrl?: string;
    apiKey?: string;
    apiFormat?: ApiFormat;
    keyId?: string;
    provider?: AIProviderId;
  }): Promise<{ ok: boolean; models: string[]; endpoint: string; error?: string }> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.discoverModels(getAuthToken(), payload)
      : apiFetch<{ ok: boolean; models: string[]; endpoint: string; error?: string }>(
          '/api/api-keys/discover-models',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          }
        ),

  updateApiKey: (
    id: string,
    patch: {
      label?: string;
      enabled?: boolean;
      model?: string | null;
      baseUrl?: string | null;
      apiFormat?: ApiFormat;
      priority?: number;
      resetStatus?: boolean;
    }
  ): Promise<ManagedApiKey> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.updateApiKey(getAuthToken(), id, patch)
        : apiFetch<ManagedApiKey>(`/api/api-keys/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          })
    ),

  deleteApiKey: (id: string): Promise<{ ok: boolean }> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.deleteApiKey(getAuthToken(), id)
        : apiFetch<{ ok: boolean }>(`/api/api-keys/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          })
    ),

  testApiKeyById: (
    id: string
  ): Promise<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.testApiKeyById(getAuthToken(), id)
      : apiFetch<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }>(
          `/api/api-keys/${encodeURIComponent(id)}/test`,
          { method: 'POST', body: JSON.stringify({}) }
        ),

  testProvider: (payload: {
    provider: AIProviderId;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
    apiFormat?: ApiFormat;
  }) =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.testProvider(getAuthToken(), payload)
      : apiFetch<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }>(
          '/api/settings/test-provider',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          }
        ),

  // Glossary Categories & Terms
  listCategories: (): Promise<GlossaryCategory[]> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.listCategories()
      : apiFetch<GlossaryCategory[]>('/api/glossary/categories'),

  createCategory: (payload: {
    name: string;
    description?: string;
    specialty?: string;
    enabled?: boolean;
  }): Promise<GlossaryCategory> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.createCategory(getAuthToken(), payload)
        : apiFetch<GlossaryCategory>('/api/glossary/categories', {
            method: 'POST',
            body: JSON.stringify(payload),
          })
    ),

  updateCategory: (
    id: string,
    patch: { name?: string; description?: string; specialty?: string; enabled?: boolean }
  ): Promise<GlossaryCategory> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.updateCategory(getAuthToken(), id, patch)
        : apiFetch<GlossaryCategory>(`/api/glossary/categories/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          })
    ),

  deleteCategory: (id: string): Promise<{ ok: boolean }> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.deleteCategory(getAuthToken(), id)
        : apiFetch<{ ok: boolean }>(`/api/glossary/categories/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          })
    ),

  listTerms: (params?: {
    categoryId?: string;
    language?: ForeignLanguageCode;
    search?: string;
    enabledOnly?: boolean;
  }): Promise<GlossaryTerm[]> => {
    if (currentRuntimeMode === 'standalone') {
      return standaloneStore.listTerms(params);
    }
    const qs = new URLSearchParams();
    if (params?.categoryId) qs.set('categoryId', params.categoryId);
    if (params?.language) qs.set('language', params.language);
    if (params?.search) qs.set('search', params.search);
    if (params?.enabledOnly) qs.set('enabledOnly', 'true');
    const query = qs.toString();
    return apiFetch<GlossaryTerm[]>(`/api/glossary/terms${query ? `?${query}` : ''}`);
  },

  createTerm: (payload: {
    categoryId: string;
    language: ForeignLanguageCode;
    sourceTerm: string;
    vietnameseTerm: string;
    abbreviation?: string;
    notes?: string;
  }): Promise<GlossaryTerm> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.createTerm(getAuthToken(), payload)
        : apiFetch<GlossaryTerm>('/api/glossary/terms', {
            method: 'POST',
            body: JSON.stringify(payload),
          })
    ),

  updateTerm: (
    id: string,
    patch: {
      categoryId?: string;
      language?: ForeignLanguageCode;
      sourceTerm?: string;
      vietnameseTerm?: string;
      abbreviation?: string;
      notes?: string;
    }
  ): Promise<GlossaryTerm> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.updateTerm(getAuthToken(), id, patch)
        : apiFetch<GlossaryTerm>(`/api/glossary/terms/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          })
    ),

  deleteTerm: (id: string): Promise<{ ok: boolean }> =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.deleteTerm(getAuthToken(), id)
        : apiFetch<{ ok: boolean }>(`/api/glossary/terms/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          })
    ),

  importGlossaryExcel: (file: File, categoryId: string, defaultLanguage: ForeignLanguageCode) => {
    if (currentRuntimeMode === 'standalone') {
      return withExtensionSync(
        standaloneStore.importGlossarySpreadsheet(
          getAuthToken(),
          file,
          categoryId,
          defaultLanguage
        )
      );
    }
    const form = new FormData();
    form.append('file', file);
    const qs = new URLSearchParams({ categoryId, defaultLanguage });
    return withExtensionSync(
      apiFetch<{
        ok: boolean;
        totalParsed: number;
        inserted: number;
        updated: number;
        skipped: number;
      }>(`/api/glossary/import?${qs.toString()}`, {
        method: 'POST',
        body: form,
      })
    );
  },

  // Glossary Contributions
  submitContribution: (payload: {
    categoryId: string;
    language: ForeignLanguageCode;
    sourceTerm: string;
    vietnameseTerm: string;
    abbreviation?: string;
    notes?: string;
    submittedByName?: string;
  }): Promise<GlossaryContribution> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.submitContribution(getAuthToken(), payload)
      : apiFetch<GlossaryContribution>('/api/glossary/contributions', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),

  listContributions: (status?: ContributionStatus): Promise<GlossaryContribution[]> => {
    if (currentRuntimeMode === 'standalone') {
      return standaloneStore.listContributions(getAuthToken(), status);
    }
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return apiFetch<GlossaryContribution[]>(`/api/glossary/contributions${qs}`);
  },

  approveContribution: (id: string, reviewNote?: string) =>
    withExtensionSync(
      currentRuntimeMode === 'standalone'
        ? standaloneStore.approveContribution(getAuthToken(), id, reviewNote)
        : apiFetch<{ contribution: GlossaryContribution; term: GlossaryTerm }>(
            `/api/glossary/contributions/${encodeURIComponent(id)}/approve`,
            {
              method: 'POST',
              body: JSON.stringify({ reviewNote }),
            }
          )
    ),

  rejectContribution: (id: string, reviewNote?: string): Promise<GlossaryContribution> =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.rejectContribution(getAuthToken(), id, reviewNote)
      : apiFetch<GlossaryContribution>(
          `/api/glossary/contributions/${encodeURIComponent(id)}/reject`,
          {
            method: 'POST',
            body: JSON.stringify({ reviewNote }),
          }
        ),

  downloadGlossaryTemplate: async (): Promise<void> => {
    if (currentRuntimeMode === 'standalone') {
      await standaloneStore.downloadGlossaryTemplateExcel();
      return;
    }
    window.open(`${resolveApiBase()}/api/glossary/template`, '_blank');
  },

  downloadGlossaryExport: async (
    categoryId?: string,
    language?: ForeignLanguageCode
  ): Promise<void> => {
    if (currentRuntimeMode === 'standalone') {
      await standaloneStore.downloadGlossaryExportExcel(categoryId, language);
      return;
    }
    const qs = new URLSearchParams();
    if (categoryId) qs.set('categoryId', categoryId);
    if (language) qs.set('language', language);
    const q = qs.toString();
    window.open(`${resolveApiBase()}/api/glossary/export${q ? `?${q}` : ''}`, '_blank');
  },

  // Sessions & Exports
  listSessions: (): Promise<ConferenceSession[]> =>
    currentRuntimeMode === 'standalone'
      ? Promise.resolve(standaloneStore.listSessions())
      : apiFetch<ConferenceSession[]>('/api/sessions'),

  getSession: (id: string): Promise<{ session: ConferenceSession; segments: TranscriptSegment[] }> =>
    currentRuntimeMode === 'standalone'
      ? Promise.resolve(standaloneStore.getSession(id))
      : apiFetch<{ session: ConferenceSession; segments: TranscriptSegment[] }>(
          `/api/sessions/${encodeURIComponent(id)}`
        ),

  renameSession: (id: string, title: string): Promise<ConferenceSession> =>
    currentRuntimeMode === 'standalone'
      ? Promise.resolve(standaloneStore.renameSession(id, title))
      : apiFetch<ConferenceSession>(`/api/sessions/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ title }),
        }),

  deleteSession: (id: string): Promise<{ ok: boolean }> =>
    currentRuntimeMode === 'standalone'
      ? Promise.resolve(standaloneStore.deleteSession(id))
      : apiFetch<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        }),

  summarizeSession: (id: string, provider?: AIProviderId) =>
    currentRuntimeMode === 'standalone'
      ? standaloneStore.summarizeSession(getAuthToken(), id, provider)
      : apiFetch<{ summaryMarkdown: string; provider: AIProviderId }>(
          `/api/sessions/${encodeURIComponent(id)}/summarize`,
          {
            method: 'POST',
            body: JSON.stringify({ provider }),
          }
        ),

  downloadSessionExport: (id: string, format: 'docx' | 'srt' | 'txt') => {
    if (currentRuntimeMode === 'standalone') {
      standaloneStore.downloadLocalSession(id, format);
      return;
    }
    window.open(
      `${resolveApiBase()}/api/sessions/${encodeURIComponent(id)}/export/${format}`,
      '_blank'
    );
  },

  getRoom: (code: string) => apiFetch<LiveRoomInfo>(`/api/rooms/${encodeURIComponent(code)}`),

  translateTextOnce: (payload: {
    text: string;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
    provider?: AIProviderId;
    activeCategoryIds?: string[];
    clientApiKey?: string;
    hotwords?: string;
    recentContext?: Array<{ sourceText: string; translatedText: string }>;
    qualityMode?: AppSettings['translationQualityMode'];
  }) =>
    apiFetch<{
      sourceText: string;
      translatedText: string;
      latencyMs: number;
      provider: AIProviderId;
    }>('/api/translate/text', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
