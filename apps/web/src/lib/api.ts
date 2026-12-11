import type {
  AIProviderId,
  AppSettings,
  ConferenceSession,
  ForeignLanguageCode,
  GlossaryCategory,
  GlossaryTerm,
  LanguageCode,
  LiveRoomInfo,
  TranscriptSegment,
} from '@nch/shared';

const SERVER_URL_STORAGE_KEY = 'nch_server_base_url';
const CLIENT_KEYS_STORAGE_KEY = 'nch_client_api_keys';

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

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${resolveApiBase()}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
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

export const api = {
  health: () =>
    apiFetch<{ status: string; service: string; version: string; activeRooms: number }>(
      '/api/health'
    ),

  getSettings: () => apiFetch<AppSettings>('/api/settings'),

  updateSettings: (patch: Record<string, unknown>) =>
    apiFetch<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  testProvider: (payload: {
    provider: AIProviderId;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  }) =>
    apiFetch<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }>(
      '/api/settings/test-provider',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  listCategories: () => apiFetch<GlossaryCategory[]>('/api/glossary/categories'),

  createCategory: (payload: {
    name: string;
    description?: string;
    specialty?: string;
    enabled?: boolean;
  }) =>
    apiFetch<GlossaryCategory>('/api/glossary/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCategory: (
    id: string,
    patch: { name?: string; description?: string; specialty?: string; enabled?: boolean }
  ) =>
    apiFetch<GlossaryCategory>(`/api/glossary/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteCategory: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/glossary/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listTerms: (params?: {
    categoryId?: string;
    language?: ForeignLanguageCode;
    search?: string;
    enabledOnly?: boolean;
  }) => {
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
  }) =>
    apiFetch<GlossaryTerm>('/api/glossary/terms', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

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
  ) =>
    apiFetch<GlossaryTerm>(`/api/glossary/terms/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteTerm: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/glossary/terms/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  importGlossaryExcel: (file: File, categoryId: string, defaultLanguage: ForeignLanguageCode) => {
    const form = new FormData();
    form.append('file', file);
    const qs = new URLSearchParams({ categoryId, defaultLanguage });
    return apiFetch<{
      ok: boolean;
      totalParsed: number;
      inserted: number;
      updated: number;
      skipped: number;
    }>(`/api/glossary/import?${qs.toString()}`, {
      method: 'POST',
      body: form,
    });
  },

  glossaryTemplateUrl: () => `${resolveApiBase()}/api/glossary/template`,

  glossaryExportUrl: (categoryId?: string, language?: ForeignLanguageCode) => {
    const qs = new URLSearchParams();
    if (categoryId) qs.set('categoryId', categoryId);
    if (language) qs.set('language', language);
    const q = qs.toString();
    return `${resolveApiBase()}/api/glossary/export${q ? `?${q}` : ''}`;
  },

  listSessions: () => apiFetch<ConferenceSession[]>('/api/sessions'),

  getSession: (id: string) =>
    apiFetch<{ session: ConferenceSession; segments: TranscriptSegment[] }>(
      `/api/sessions/${encodeURIComponent(id)}`
    ),

  renameSession: (id: string, title: string) =>
    apiFetch<ConferenceSession>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),

  deleteSession: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  summarizeSession: (id: string, provider?: AIProviderId, clientApiKey?: string) =>
    apiFetch<{ summaryMarkdown: string; provider: AIProviderId }>(
      `/api/sessions/${encodeURIComponent(id)}/summarize`,
      {
        method: 'POST',
        body: JSON.stringify({ provider, clientApiKey }),
      }
    ),

  sessionExportUrl: (id: string, format: 'docx' | 'srt' | 'txt') =>
    `${resolveApiBase()}/api/sessions/${encodeURIComponent(id)}/export/${format}`,

  getRoom: (code: string) => apiFetch<LiveRoomInfo>(`/api/rooms/${encodeURIComponent(code)}`),

  translateTextOnce: (payload: {
    text: string;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
    provider?: AIProviderId;
    activeCategoryIds?: string[];
    clientApiKey?: string;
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
