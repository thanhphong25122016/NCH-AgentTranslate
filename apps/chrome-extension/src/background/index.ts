import {
  resolveModelForQualityMode,
  resolveSpeechPresetValues,
  type AIProviderId,
  type GlossaryTerm,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type RecentContextSegment,
  type UserAccount,
} from '@nch/shared';
import {
  inferSelectionLanguages,
  runExtensionAudioPipeline,
  translateTextInExtension,
} from '../shared/aiPipeline';
import {
  buildOriginPermissionPattern,
  buildUiSyncedState,
  createDefaultCaptureState,
  createDefaultSyncedState,
  DEFAULT_OVERLAY_PREFS,
  DEFAULT_WEB_APP_URL,
  EXTENSION_VERSION,
  isAllowedProxyUrl,
  isAuthorizedWebTabUrl,
  normalizeServerUrl,
  sanitizeExtensionSettingsPatch,
  sanitizeOverlayPreferences,
  type CaptureSessionState,
  type ExtensionSyncedState,
  type OverlayPreferences,
  type ProxyFetchPayload,
  type ProxyFetchResult,
  type QuickTranslateResult,
  type SubtitleItem,
} from '../shared/protocol';

const STORAGE_SYNC_KEY = 'nch_ext_synced_state_v1';
const STORAGE_OVERLAY_KEY = 'nch_ext_overlay_prefs_v1';
const CONTEXT_MENU_ID = 'nch-translate-selection';
const OFFSCREEN_PATH = 'offscreen.html';
const CUSTOM_BRIDGE_SCRIPT_ID = 'nch-custom-server-web-bridge';

let syncedState: ExtensionSyncedState = createDefaultSyncedState();
let overlayPrefs: OverlayPreferences = { ...DEFAULT_OVERLAY_PREFS };
let captureState: CaptureSessionState = createDefaultCaptureState();
let storageLoaded = false;

let captureSeq = 0;
let recentContext: RecentContextSegment[] = [];
let utteranceQueue: Promise<void> = Promise.resolve();
let serverWs: WebSocket | null = null;

async function ensureStorageLoaded(): Promise<void> {
  if (storageLoaded) return;
  try {
    const res = await chrome.storage.local.get([STORAGE_SYNC_KEY, STORAGE_OVERLAY_KEY]);
    if (res[STORAGE_SYNC_KEY] && typeof res[STORAGE_SYNC_KEY] === 'object') {
      const defaults = createDefaultSyncedState();
      const loaded = res[STORAGE_SYNC_KEY] as Partial<ExtensionSyncedState>;
      syncedState = {
        ...defaults,
        ...loaded,
        settings: {
          ...defaults.settings,
          ...(loaded.settings ?? {}),
          providers: {
            ...defaults.settings.providers,
            ...(loaded.settings?.providers ?? {}),
          },
        },
        glossaryTerms:
          Array.isArray(loaded.glossaryTerms) && loaded.glossaryTerms.length > 0
            ? loaded.glossaryTerms
            : defaults.glossaryTerms,
        standaloneKeys: loaded.standaloneKeys ?? {},
      };
    }
    if (res[STORAGE_OVERLAY_KEY] && typeof res[STORAGE_OVERLAY_KEY] === 'object') {
      overlayPrefs = sanitizeOverlayPreferences(res[STORAGE_OVERLAY_KEY] as Partial<OverlayPreferences>);
    }
  } catch {
    // fallback to defaults
  }
  storageLoaded = true;
}

async function saveSyncedState(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_SYNC_KEY]: syncedState });
}

async function saveOverlayPrefs(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_OVERLAY_KEY]: overlayPrefs });
}

function computeActiveModelBadge(): string {
  const s = syncedState.settings;
  const isAdmin = syncedState.user?.role === 'admin';
  if (syncedState.runtimeMode === 'server' && syncedState.customServerUrl) {
    return isAdmin ? `Server · ${s.translationQualityMode}` : 'Máy chủ NCH';
  }
  const transProvider = s.translationProvider;
  const sttLabel =
    s.sttProvider === 'groq' && s.groqSttEnabled
      ? 'Groq'
      : s.sttProvider === 'openai'
        ? 'OpenAI'
        : 'Gemini';

  if (!isAdmin && transProvider === 'custom') {
    return `${sttLabel} → AI Quản trị`;
  }

  const configuredModel = s.providers?.[transProvider]?.model || '';
  const baseUrl = s.providers?.[transProvider]?.baseUrl;
  const resolved = resolveModelForQualityMode({
    provider: transProvider,
    configuredModel,
    baseUrl,
    qualityMode: s.translationQualityMode,
  });

  if (s.singlePassGeminiAudio && sttLabel === 'Gemini' && transProvider === 'gemini') {
    return `${resolved} (1-lượt)`;
  }
  return `${sttLabel} → ${resolved}`;
}

function collectAdminGatewayUrls(): string[] {
  const urls = new Set<string>();
  const providers = syncedState.settings.providers;
  if (providers) {
    for (const id of Object.keys(providers) as AIProviderId[]) {
      const base = providers[id]?.baseUrl?.trim();
      if (base) urls.add(base);
    }
  }
  for (const list of Object.values(syncedState.standaloneKeys ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (entry.baseUrl?.trim()) urls.add(entry.baseUrl.trim());
    }
  }
  return Array.from(urls);
}

function buildPublicSnapshotPayload() {
  return {
    version: EXTENSION_VERSION,
    synced: buildUiSyncedState(syncedState),
    overlayPrefs,
    capture: captureState,
  };
}

function broadcastUiState(): void {
  const payload = buildPublicSnapshotPayload();
  chrome.runtime.sendMessage({ type: 'NCH_STATE_BROADCAST', payload }).catch(() => undefined);
}

async function sendOverlayToTab(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'NCH_OVERLAY_STATE',
      payload: {
        overlayPrefs,
        capture: {
          active: captureState.active && captureState.tabId === tabId,
          sourceLang: captureState.sourceLang,
          targetLang: captureState.targetLang,
          statusText: captureState.statusText,
          activeModelBadge: captureState.activeModelBadge,
          speaking: captureState.speaking,
          segments: captureState.segments.slice(-4),
          partial: captureState.partial,
          error: captureState.error,
        },
      },
    });
  } catch {
    // tab may not have content script (e.g. chrome:// page)
  }
}

async function broadcastOverlayPrefsToTabs(): Promise<void> {
  if (captureState.active && captureState.tabId !== null) {
    await sendOverlayToTab(captureState.tabId);
  }
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (t.id == null) continue;
      chrome.tabs
        .sendMessage(t.id, {
          type: 'NCH_OVERLAY_PREFS_UPDATE',
          payload: overlayPrefs,
        })
        .catch(() => undefined);
    }
  } catch {
    // ignore
  }
}

async function ensureOverlayScriptInjected(tabId: number): Promise<void> {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'NCH_OVERLAY_PING' });
    if (pong?.ok) return;
  } catch {
    // Not yet loaded — inject now
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['page-overlay.js'],
    });
  } catch {
    // Cannot inject into restricted pages like chrome:// or Chrome Web Store
  }
}

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [offscreenUrl],
  });
  if (contexts.length > 0) return;

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: 'Thu âm thanh trực tiếp từ Tab trình duyệt để phiên dịch Y khoa thời gian thực',
  });
}

async function syncCustomServerWebBridgeScript(customServerUrl: string): Promise<void> {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [CUSTOM_BRIDGE_SCRIPT_ID] });
  } catch {
    // Ignore if not registered
  }
  const pattern = buildOriginPermissionPattern(customServerUrl);
  if (!pattern) return;
  try {
    const granted = await chrome.permissions.contains({ origins: [pattern] });
    if (!granted) return;
    await chrome.scripting.registerContentScripts([
      {
        id: CUSTOM_BRIDGE_SCRIPT_ID,
        matches: [pattern],
        js: ['web-bridge.js'],
        runAt: 'document_start',
      },
    ]);
  } catch {
    // Ignore registration issues
  }
}

async function broadcastToAuthorizedWebTabs(message: Record<string, unknown>): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id != null && isAuthorizedWebTabUrl(tab.url, syncedState.customServerUrl)) {
        chrome.tabs.sendMessage(tab.id, message).catch(() => undefined);
      }
    }
  } catch {
    // ignore
  }
}

function updateLiveBadge(active: boolean): void {
  if (active) {
    chrome.action.setBadgeText({ text: 'LIVE' }).catch(() => undefined);
    chrome.action.setBadgeBackgroundColor({ color: '#0f766e' }).catch(() => undefined);
  } else {
    chrome.action.setBadgeText({ text: '' }).catch(() => undefined);
  }
}

function closeServerWs(): void {
  if (serverWs) {
    try {
      if (serverWs.readyState === WebSocket.OPEN) {
        serverWs.send(JSON.stringify({ type: 'session.stop' }));
      }
      serverWs.close();
    } catch {
      // ignore
    }
    serverWs = null;
  }
}

function appendFinalSubtitle(item: SubtitleItem): void {
  captureState.segments = [...captureState.segments.slice(-79), item];
  captureState.partial = null;
  captureState.error = null;
  if (item.providerBadge) {
    captureState.activeModelBadge = item.providerBadge;
  }
  recentContext = [
    ...recentContext.slice(-1),
    { sourceText: item.sourceText, translatedText: item.translatedText },
  ];

  broadcastUiState();
  if (captureState.tabId !== null) {
    void sendOverlayToTab(captureState.tabId);
  }

  if (syncedState.settings.enableTts && item.translatedText.trim()) {
    chrome.runtime
      .sendMessage({
        target: 'offscreen',
        type: 'NCH_OFFSCREEN_SPEAK',
        payload: {
          text: item.translatedText,
          lang: item.targetLang,
          rate: syncedState.settings.ttsRate ?? 1.0,
        },
      })
      .catch(() => undefined);
  }
}

async function stopTabCapture(reason?: string): Promise<void> {
  const prevTabId = captureState.tabId;
  closeServerWs();
  try {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'NCH_OFFSCREEN_STOP' });
  } catch {
    // offscreen may not be open
  }
  captureState = {
    ...captureState,
    active: false,
    tabId: null,
    speaking: false,
    rms: 0,
    partial: null,
    statusText: reason || 'Đã dừng phiên dịch Tab',
  };
  updateLiveBadge(false);
  broadcastUiState();
  if (prevTabId !== null) {
    await sendOverlayToTab(prevTabId);
  }
}

function openServerCaptureWs(serverBase: string, tabTitle: string): void {
  closeServerWs();
  const parsed = new URL(serverBase);
  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProto}//${parsed.host}/ws`;
  const ws = new WebSocket(wsUrl);
  serverWs = ws;

  ws.onopen = () => {
    const s = syncedState.settings;
    ws.send(
      JSON.stringify({
        type: 'session.start',
        title: `Chrome Tab: ${tabTitle || 'Trình duyệt'}`,
        sourceLang: captureState.sourceLang,
        targetLang: captureState.targetLang,
        engineMode: s.engineMode,
        sttProvider: s.sttProvider,
        groqSttEnabled: s.groqSttEnabled,
        groqSttAutoFallback: s.groqSttAutoFallback,
        sttSlowThresholdMs: s.sttSlowThresholdMs,
        translationProvider: s.translationProvider,
        translationQualityMode: s.translationQualityMode,
        singlePassGeminiAudio: s.singlePassGeminiAudio,
        sessionHotwords: s.sessionHotwords,
        silencePauseMs: s.silencePauseMs,
        maxUtteranceMs: s.maxUtteranceMs,
        noiseSensitivity: s.noiseSensitivity,
        authToken: syncedState.authToken,
      })
    );
    captureState.statusText = 'Đang dịch qua Máy chủ nội bộ...';
    broadcastUiState();
    if (captureState.tabId !== null) void sendOverlayToTab(captureState.tabId);
  };

  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(String(evt.data)) as {
        type?: string;
        sourceText?: string;
        translatedText?: string;
        matchedTerms?: MatchedGlossaryTerm[];
        latencyMs?: number;
        message?: string;
      };
      if (msg.type === 'transcript.partial') {
        captureState.partial = {
          sourceText: msg.sourceText ?? '',
          translatedText: msg.translatedText ?? '',
        };
        broadcastUiState();
        if (captureState.tabId !== null) void sendOverlayToTab(captureState.tabId);
      } else if (msg.type === 'transcript.final' && (msg.sourceText || msg.translatedText)) {
        captureSeq += 1;
        appendFinalSubtitle({
          id: `srv-${Date.now().toString(36)}-${captureSeq}`,
          seq: captureSeq,
          timestampMs: Date.now(),
          sourceLang: captureState.sourceLang,
          targetLang: captureState.targetLang,
          sourceText: msg.sourceText ?? '',
          translatedText: msg.translatedText ?? '',
          matchedTerms: msg.matchedTerms ?? [],
          latencyMs: msg.latencyMs,
          providerBadge: computeActiveModelBadge(),
        });
      } else if (msg.type === 'error' && msg.message) {
        captureState.error = msg.message;
        broadcastUiState();
        if (captureState.tabId !== null) void sendOverlayToTab(captureState.tabId);
      }
    } catch {
      // ignore malformed ws payload
    }
  };

  ws.onerror = () => {
    captureState.error = 'Mất kết nối WebSocket tới Máy chủ nội bộ.';
    broadcastUiState();
    if (captureState.tabId !== null) void sendOverlayToTab(captureState.tabId);
  };
}

async function startTabCapture(params: {
  tabId: number;
  tabTitle?: string;
  streamId?: string;
  sourceLang?: LanguageCode;
  targetLang?: LanguageCode;
}): Promise<{ ok: boolean; error?: string }> {
  await ensureStorageLoaded();

  if (!syncedState.user || !syncedState.authToken) {
    return {
      ok: false,
      error: syncedState.needsAdminSetup
        ? 'Hãy mở Web NCH-AgentTranslate để hoàn tất Khởi tạo Quản trị lần đầu.'
        : 'Bạn chưa đăng nhập & đồng bộ. Hãy mở Web NCH-AgentTranslate để đăng nhập trước.',
    };
  }

  await stopTabCapture();

  let streamId = params.streamId;
  if (!streamId) {
    try {
      streamId = await new Promise<string>((resolve, reject) => {
        chrome.tabCapture.getMediaStreamId({ targetTabId: params.tabId }, (id) => {
          const err = chrome.runtime.lastError;
          if (err || !id) {
            reject(new Error(err?.message || 'Không lấy được streamId của Tab.'));
          } else {
            resolve(id);
          }
        });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/invoked|activeTab/i.test(msg)) {
        return {
          ok: false,
          error:
            'Chrome yêu cầu bấm biểu tượng NCH-AgentTranslate trên thanh công cụ (hoặc Alt+Shift+T) 1 lần để cấp quyền thu âm Tab này.',
        };
      }
      return { ok: false, error: `Không thu được âm thanh Tab: ${msg}` };
    }
  }

  const serverBase = normalizeServerUrl(syncedState.customServerUrl);
  const useServerWs = syncedState.runtimeMode === 'server' && Boolean(serverBase);

  await ensureOffscreenDocument();
  await ensureOverlayScriptInjected(params.tabId);

  const s = syncedState.settings;
  const startRes = (await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'NCH_OFFSCREEN_START',
    payload: {
      streamId,
      tabId: params.tabId,
      passthroughTabAudio: overlayPrefs.passthroughTabAudio,
      streamRawPcm: useServerWs,
      vadConfig: {
        speechPacePreset: s.speechPacePreset,
        silencePauseMs: s.silencePauseMs,
        maxUtteranceMs: s.maxUtteranceMs,
        noiseSensitivity: s.noiseSensitivity,
      },
    },
  })) as { ok?: boolean; error?: string } | undefined;

  if (!startRes?.ok) {
    return {
      ok: false,
      error: startRes?.error || 'Không thể khởi động bộ thu âm thanh Tab.',
    };
  }

  captureSeq = 0;
  recentContext = [];
  captureState = {
    ...captureState,
    active: true,
    tabId: params.tabId,
    tabTitle: params.tabTitle || 'Tab hiện tại',
    sourceLang: params.sourceLang ?? captureState.sourceLang,
    targetLang: params.targetLang ?? captureState.targetLang,
    statusText: 'Đang lắng nghe âm thanh Tab...',
    activeModelBadge: computeActiveModelBadge(),
    rms: 0,
    speaking: false,
    segments: [],
    partial: null,
    error: null,
  };
  overlayPrefs = { ...overlayPrefs, enabled: true, collapsed: false };
  await saveOverlayPrefs();

  if (useServerWs) {
    openServerCaptureWs(serverBase, captureState.tabTitle);
  }

  updateLiveBadge(true);
  broadcastUiState();
  await sendOverlayToTab(params.tabId);
  return { ok: true };
}

async function handleProxyFetch(
  payload: ProxyFetchPayload,
  senderTabUrl?: string
): Promise<ProxyFetchResult> {
  await ensureStorageLoaded();

  if (!isAuthorizedWebTabUrl(senderTabUrl, syncedState.customServerUrl)) {
    return {
      ok: false,
      status: 403,
      error: 'Trang web hiện tại không được phép sử dụng cầu nối API của NCH-AgentTranslate.',
    };
  }

  const adminGatewayUrls = collectAdminGatewayUrls();
  const isAdmin = syncedState.user?.role === 'admin';
  let check = isAllowedProxyUrl(payload.url, {
    customServerUrl: syncedState.customServerUrl,
    adminGatewayUrls,
    allowAdminGateways: true,
  });

  // Allow an authenticated Admin to test a brand-new custom gateway URL before saving it,
  // provided Chrome host permission for that origin is granted and scheme/metadata checks pass.
  if (!check.allowed && isAdmin) {
    const pattern = buildOriginPermissionPattern(payload.url);
    if (pattern) {
      try {
        const hasPerm = await chrome.permissions.contains({ origins: [pattern] });
        if (hasPerm) {
          check = isAllowedProxyUrl(payload.url, {
            customServerUrl: syncedState.customServerUrl,
            adminGatewayUrls: [...adminGatewayUrls, payload.url],
            allowAdminGateways: true,
          });
        }
      } catch {
        // keep blocked
      }
    }
  }

  if (!check.allowed) {
    return {
      ok: false,
      status: 403,
      error: check.reason || 'Tên miền bị chặn bởi chính sách bảo mật NCH-AgentTranslate.',
    };
  }

  const controller = new AbortController();
  const timeoutMs = Math.min(120_000, Math.max(3000, payload.timeoutMs ?? 60_000));
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const method = (payload.method || 'GET').toUpperCase();
    const res = await fetch(payload.url, {
      method,
      headers: payload.headers ?? {},
      body: method === 'GET' || method === 'HEAD' ? undefined : payload.body,
      credentials: 'omit',
      signal: controller.signal,
    });
    const body = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      body,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleSyncFromInternalServer(serverUrl: string): Promise<{ ok: boolean; error?: string }> {
  const clean = normalizeServerUrl(serverUrl);
  if (!clean) {
    syncedState.customServerUrl = '';
    syncedState.runtimeMode = 'standalone';
    syncedState.webUrl = DEFAULT_WEB_APP_URL;
    await saveSyncedState();
    await syncCustomServerWebBridgeScript('');
    broadcastUiState();
    return { ok: true };
  }

  try {
    const healthRes = await fetch(`${clean}/api/health`, { credentials: 'omit' });
    if (!healthRes.ok) {
      return { ok: false, error: `Máy chủ trả về mã lỗi ${healthRes.status}.` };
    }
    const health = (await healthRes.json()) as { status?: string };
    if (health.status !== 'ok') {
      return { ok: false, error: 'Địa chỉ này không phải máy chủ NCH-AgentTranslate.' };
    }

    syncedState.customServerUrl = clean;
    syncedState.runtimeMode = 'server';
    syncedState.webUrl = `${clean}/`;

    const headers: Record<string, string> = {};
    if (syncedState.authToken) {
      headers.Authorization = `Bearer ${syncedState.authToken}`;
    }

    const [authRes, settingsRes, termsRes] = await Promise.all([
      fetch(`${clean}/api/auth/me`, { headers, credentials: 'omit' }).catch(() => null),
      fetch(`${clean}/api/settings`, { headers, credentials: 'omit' }).catch(() => null),
      fetch(`${clean}/api/glossary/terms?enabledOnly=true`, { headers, credentials: 'omit' }).catch(
        () => null
      ),
    ]);

    if (authRes?.ok) {
      const auth = (await authRes.json()) as { user: UserAccount | null; needsAdminSetup?: boolean };
      syncedState.user = auth.user;
      syncedState.needsAdminSetup = Boolean(auth.needsAdminSetup);
    }
    if (settingsRes?.ok) {
      const s = (await settingsRes.json()) as ExtensionSyncedState['settings'];
      syncedState.settings = { ...syncedState.settings, ...s };
    }
    if (termsRes?.ok) {
      const terms = (await termsRes.json()) as GlossaryTerm[];
      if (Array.isArray(terms) && terms.length > 0) {
        syncedState.glossaryTerms = terms;
      }
    }

    syncedState.syncedAt = Date.now();
    await saveSyncedState();
    await syncCustomServerWebBridgeScript(clean);
    broadcastUiState();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Không thể kết nối tới ${clean}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function handleSelectionTranslate(params: {
  text: string;
  sourceLang?: LanguageCode;
  targetLang?: LanguageCode;
}): Promise<QuickTranslateResult> {
  await ensureStorageLoaded();
  const inferred = inferSelectionLanguages(
    params.text,
    captureState.sourceLang,
    captureState.targetLang
  );
  const sourceLang = params.sourceLang ?? inferred.sourceLang;
  const targetLang = params.targetLang ?? inferred.targetLang;

  try {
    const res = await translateTextInExtension({
      state: syncedState,
      text: params.text,
      sourceLang,
      targetLang,
    });
    return {
      ok: true,
      sourceText: params.text,
      translatedText: res.translatedText,
      sourceLang,
      targetLang,
      matchedTerms: res.matchedTerms,
      latencyMs: res.latencyMs,
      providerBadge: res.providerBadge,
    };
  } catch (err) {
    return {
      ok: false,
      sourceText: params.text,
      sourceLang,
      targetLang,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function registerContextMenu(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Dịch bằng NCH-AgentTranslate',
      contexts: ['selection'],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenu();
  void ensureStorageLoaded().then(() => syncCustomServerWebBridgeScript(syncedState.customServerUrl));
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
  void ensureStorageLoaded().then(() => syncCustomServerWebBridgeScript(syncedState.customServerUrl));
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID) return;
  const selected = (info.selectionText ?? '').trim();
  if (!selected || tab?.id == null) return;

  await ensureStorageLoaded();
  await ensureOverlayScriptInjected(tab.id);
  const inferred = inferSelectionLanguages(
    selected,
    captureState.sourceLang,
    captureState.targetLang
  );

  chrome.tabs
    .sendMessage(tab.id, {
      type: 'NCH_SELECTION_TRANSLATE_START',
      payload: {
        sourceText: selected,
        sourceLang: inferred.sourceLang,
        targetLang: inferred.targetLang,
      },
    })
    .catch(() => undefined);

  const result = await handleSelectionTranslate({
    text: selected,
    sourceLang: inferred.sourceLang,
    targetLang: inferred.targetLang,
  });

  chrome.tabs
    .sendMessage(tab.id, {
      type: 'NCH_SELECTION_TRANSLATE_RESULT',
      payload: result,
    })
    .catch(() => undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (captureState.active && captureState.tabId === tabId) {
    void stopTabCapture('Tab đang thu âm đã đóng.');
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;
  if (message.target === 'offscreen') return;

  const type = String(message.type || '');

  // 1. Zero-CORS HTTP Proxy (STRICTLY from authorized NCH Web App tabs)
  if (type === 'NCH_PROXY_FETCH') {
    void handleProxyFetch(message.payload as ProxyFetchPayload, sender.tab?.url).then(sendResponse);
    return true;
  }

  // 2. Web -> Extension 2-way sync snapshot (STRICTLY from authorized NCH Web App tabs)
  if (type === 'NCH_WEB_SYNC_PUSH') {
    void (async () => {
      await ensureStorageLoaded();
      if (!isAuthorizedWebTabUrl(sender.tab?.url, syncedState.customServerUrl)) {
        sendResponse({ ok: false, error: 'Unauthorized origin' });
        return;
      }
      const incoming = message.payload as Partial<ExtensionSyncedState> & { serverUrl?: string };
      const customServer = normalizeServerUrl(incoming.serverUrl ?? incoming.customServerUrl);
      syncedState = {
        ...syncedState,
        syncedAt: Date.now(),
        webOrigin: incoming.webOrigin || syncedState.webOrigin,
        webUrl: incoming.webUrl || syncedState.webUrl || DEFAULT_WEB_APP_URL,
        customServerUrl: customServer || syncedState.customServerUrl,
        runtimeMode: incoming.runtimeMode === 'server' ? 'server' : 'standalone',
        authToken: typeof incoming.authToken === 'string' ? incoming.authToken : syncedState.authToken,
        user: incoming.user ?? null,
        needsAdminSetup: Boolean(incoming.needsAdminSetup),
        settings: incoming.settings
          ? {
              ...syncedState.settings,
              ...incoming.settings,
              providers: {
                ...syncedState.settings.providers,
                ...(incoming.settings.providers ?? {}),
              },
            }
          : syncedState.settings,
        glossaryTerms:
          Array.isArray(incoming.glossaryTerms) && incoming.glossaryTerms.length > 0
            ? incoming.glossaryTerms
            : syncedState.glossaryTerms,
        standaloneKeys:
          incoming.standaloneKeys && typeof incoming.standaloneKeys === 'object'
            ? incoming.standaloneKeys
            : incoming.runtimeMode === 'standalone' && !incoming.authToken
              ? {}
              : syncedState.standaloneKeys,
      };
      await saveSyncedState();
      if (captureState.active) {
        captureState.activeModelBadge = computeActiveModelBadge();
        chrome.runtime
          .sendMessage({
            target: 'offscreen',
            type: 'NCH_OFFSCREEN_UPDATE_VAD',
            payload: {
              speechPacePreset: syncedState.settings.speechPacePreset,
              silencePauseMs: syncedState.settings.silencePauseMs,
              maxUtteranceMs: syncedState.settings.maxUtteranceMs,
              noiseSensitivity: syncedState.settings.noiseSensitivity,
            },
          })
          .catch(() => undefined);
      }
      broadcastUiState();
      sendResponse({ ok: true });
    })();
    return true;
  }

  // 3. UI state queries (Popup & Side Panel)
  if (type === 'NCH_GET_STATE') {
    void ensureStorageLoaded().then(() => sendResponse(buildPublicSnapshotPayload()));
    return true;
  }

  if (type === 'NCH_TRIGGER_WEB_SYNC') {
    void (async () => {
      await ensureStorageLoaded();
      if (syncedState.runtimeMode === 'server' && syncedState.customServerUrl) {
        const res = await handleSyncFromInternalServer(syncedState.customServerUrl);
        sendResponse({ ...res, state: buildPublicSnapshotPayload() });
        return;
      }
      await broadcastToAuthorizedWebTabs({ type: 'NCH_REQUEST_WEB_SYNC' });
      sendResponse({ ok: true, state: buildPublicSnapshotPayload() });
    })();
    return true;
  }

  // 4. Extension -> Web settings patch (Side Panel live controls)
  if (type === 'NCH_EXT_PATCH_SETTINGS') {
    void (async () => {
      await ensureStorageLoaded();
      const rawPatch = (message.payload ?? {}) as Record<string, unknown>;
      const patch = sanitizeExtensionSettingsPatch(rawPatch, syncedState.user?.role);

      if (patch.speechPacePreset && patch.speechPacePreset !== 'custom') {
        const preset = resolveSpeechPresetValues(patch.speechPacePreset);
        if (patch.silencePauseMs === undefined) patch.silencePauseMs = preset.silencePauseMs;
        if (patch.maxUtteranceMs === undefined) patch.maxUtteranceMs = preset.maxUtteranceMs;
      }

      syncedState = {
        ...syncedState,
        settings: {
          ...syncedState.settings,
          ...patch,
        },
      };
      await saveSyncedState();

      if (captureState.active) {
        captureState.activeModelBadge = computeActiveModelBadge();
        chrome.runtime
          .sendMessage({
            target: 'offscreen',
            type: 'NCH_OFFSCREEN_UPDATE_VAD',
            payload: {
              speechPacePreset: syncedState.settings.speechPacePreset,
              silencePauseMs: syncedState.settings.silencePauseMs,
              maxUtteranceMs: syncedState.settings.maxUtteranceMs,
              noiseSensitivity: syncedState.settings.noiseSensitivity,
            },
          })
          .catch(() => undefined);

        if (serverWs?.readyState === WebSocket.OPEN) {
          serverWs.send(
            JSON.stringify({
              type: 'session.update_runtime_config',
              sttProvider: syncedState.settings.sttProvider,
              groqSttEnabled: syncedState.settings.groqSttEnabled,
              groqSttAutoFallback: syncedState.settings.groqSttAutoFallback,
              sttSlowThresholdMs: syncedState.settings.sttSlowThresholdMs,
              translationQualityMode: syncedState.settings.translationQualityMode,
              singlePassGeminiAudio: syncedState.settings.singlePassGeminiAudio,
              sessionHotwords: syncedState.settings.sessionHotwords,
            })
          );
          serverWs.send(
            JSON.stringify({
              type: 'session.update_audio_config',
              silencePauseMs: syncedState.settings.silencePauseMs,
              maxUtteranceMs: syncedState.settings.maxUtteranceMs,
              noiseSensitivity: syncedState.settings.noiseSensitivity,
            })
          );
        }
        if (captureState.tabId !== null) {
          void sendOverlayToTab(captureState.tabId);
        }
      }

      // Sync back to Internal Server if configured
      const serverBase = normalizeServerUrl(syncedState.customServerUrl);
      if (syncedState.runtimeMode === 'server' && serverBase && syncedState.authToken) {
        fetch(`${serverBase}/api/settings`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${syncedState.authToken}`,
          },
          credentials: 'omit',
          body: JSON.stringify(patch),
        }).catch(() => undefined);
      }

      // Sync back to any open authorized NCH Web App tab
      await broadcastToAuthorizedWebTabs({
        type: 'NCH_EXT_PATCH_SETTINGS',
        payload: patch,
      });

      broadcastUiState();
      sendResponse({ ok: true, state: buildPublicSnapshotPayload() });
    })();
    return true;
  }

  // 5. Switch between GitHub Pages & Custom Internal Server URL
  if (type === 'NCH_SET_CUSTOM_SERVER') {
    void (async () => {
      await ensureStorageLoaded();
      const url = typeof message.payload?.serverUrl === 'string' ? message.payload.serverUrl : '';
      const res = await handleSyncFromInternalServer(url);
      sendResponse({ ...res, state: buildPublicSnapshotPayload() });
    })();
    return true;
  }

  // 6. Overlay Preferences (Floating Subtitle Overlay & Selection Pill)
  if (type === 'NCH_UPDATE_OVERLAY_PREFS') {
    void (async () => {
      await ensureStorageLoaded();
      overlayPrefs = sanitizeOverlayPreferences({
        ...overlayPrefs,
        ...(message.payload as Partial<OverlayPreferences>),
      });
      await saveOverlayPrefs();
      if (captureState.active) {
        chrome.runtime
          .sendMessage({
            target: 'offscreen',
            type: 'NCH_OFFSCREEN_UPDATE_VAD',
            payload: { passthroughTabAudio: overlayPrefs.passthroughTabAudio },
          })
          .catch(() => undefined);
      }
      await broadcastOverlayPrefsToTabs();
      broadcastUiState();
      sendResponse({ ok: true, overlayPrefs });
    })();
    return true;
  }

  if (type === 'NCH_GET_OVERLAY_INIT') {
    void ensureStorageLoaded().then(() => {
      const tabId = sender.tab?.id ?? null;
      sendResponse({
        overlayPrefs,
        capture: {
          active: captureState.active && captureState.tabId === tabId,
          sourceLang: captureState.sourceLang,
          targetLang: captureState.targetLang,
          statusText: captureState.statusText,
          activeModelBadge: captureState.activeModelBadge,
          speaking: captureState.speaking,
          segments: captureState.active && captureState.tabId === tabId ? captureState.segments.slice(-4) : [],
          partial: captureState.active && captureState.tabId === tabId ? captureState.partial : null,
          error: captureState.active && captureState.tabId === tabId ? captureState.error : null,
        },
      });
    });
    return true;
  }

  // 7. Tab Audio Capture Controls
  if (type === 'NCH_START_TAB_CAPTURE') {
    void startTabCapture(message.payload).then(sendResponse);
    return true;
  }

  if (type === 'NCH_STOP_TAB_CAPTURE') {
    void stopTabCapture().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (type === 'NCH_FLUSH_CAPTURE') {
    void (async () => {
      if (serverWs?.readyState === WebSocket.OPEN) {
        serverWs.send(JSON.stringify({ type: 'audio.flush' }));
      }
      try {
        await chrome.runtime.sendMessage({ target: 'offscreen', type: 'NCH_OFFSCREEN_FLUSH' });
      } catch {
        // ignore
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (type === 'NCH_SET_CAPTURE_LANGS') {
    const p = message.payload as { sourceLang?: LanguageCode; targetLang?: LanguageCode };
    if (p?.sourceLang) captureState.sourceLang = p.sourceLang;
    if (p?.targetLang) captureState.targetLang = p.targetLang;
    broadcastUiState();
    if (captureState.active && captureState.tabId !== null) {
      void sendOverlayToTab(captureState.tabId);
    }
    sendResponse({ ok: true });
    return;
  }

  if (type === 'NCH_CLEAR_SUBTITLES') {
    captureState.segments = [];
    captureState.partial = null;
    captureState.error = null;
    recentContext = [];
    broadcastUiState();
    if (captureState.active && captureState.tabId !== null) {
      void sendOverlayToTab(captureState.tabId);
    }
    sendResponse({ ok: true });
    return;
  }

  // 8. Offscreen Audio Engine Events
  if (type === 'NCH_OFFSCREEN_METRICS') {
    if (!captureState.active) return;
    const p = message.payload as { rms: number; threshold: number; speaking: boolean };
    captureState.rms = p.rms;
    captureState.threshold = p.threshold;
    captureState.speaking = p.speaking;
    broadcastUiState();
    return;
  }

  if (type === 'NCH_OFFSCREEN_PCM_CHUNK') {
    if (!captureState.active || serverWs?.readyState !== WebSocket.OPEN) return;
    const p = message.payload as { base64Pcm16: string; sampleRate: number; rms: number };
    serverWs.send(
      JSON.stringify({
        type: 'audio.chunk',
        data: p.base64Pcm16,
        sampleRate: p.sampleRate,
        rms: p.rms,
      })
    );
    return;
  }

  if (type === 'NCH_OFFSCREEN_UTTERANCE') {
    if (!captureState.active) return;
    // In server mode, live WebSocket already receives streaming audio chunks
    if (syncedState.runtimeMode === 'server' && serverWs?.readyState === WebSocket.OPEN) return;

    const p = message.payload as {
      tabId: number;
      pcmBase64Chunks: string[];
      sampleRate: number;
    };

    utteranceQueue = utteranceQueue.then(async () => {
      if (!captureState.active || captureState.tabId !== p.tabId) return;
      await ensureStorageLoaded();
      try {
        captureState.statusText = 'Đang nhận diện & dịch...';
        broadcastUiState();
        const res = await runExtensionAudioPipeline({
          state: syncedState,
          pcmBase64Chunks: p.pcmBase64Chunks,
          sampleRate: p.sampleRate,
          sourceLang: captureState.sourceLang,
          targetLang: captureState.targetLang,
          recentContext,
          onPartial: (sourceText, translatedText) => {
            if (!captureState.active) return;
            captureState.partial = { sourceText, translatedText };
            broadcastUiState();
            if (captureState.tabId !== null) void sendOverlayToTab(captureState.tabId);
          },
        });
        if (!captureState.active) return;
        captureState.statusText = 'Đang lắng nghe âm thanh Tab...';
        if (res) {
          captureSeq += 1;
          appendFinalSubtitle({
            id: `ext-${Date.now().toString(36)}-${captureSeq}`,
            seq: captureSeq,
            timestampMs: Date.now(),
            sourceLang: captureState.sourceLang,
            targetLang: captureState.targetLang,
            sourceText: res.sourceText,
            translatedText: res.translatedText,
            matchedTerms: res.matchedTerms,
            latencyMs: res.latencyMs,
            providerBadge: res.providerBadge,
          });
        } else {
          captureState.partial = null;
          broadcastUiState();
        }
      } catch (err) {
        captureState.error = err instanceof Error ? err.message : String(err);
        captureState.partial = null;
        captureState.statusText = 'Gặp lỗi khi dịch đoạn vừa rồi';
        broadcastUiState();
        if (captureState.tabId !== null) void sendOverlayToTab(captureState.tabId);
      }
    });
    return;
  }

  if (type === 'NCH_OFFSCREEN_ENDED') {
    void stopTabCapture('Nguồn âm thanh Tab đã kết thúc.');
    return;
  }

  // 9. Quick Text Selection Translation (from floating pill on any webpage)
  if (type === 'NCH_TRANSLATE_SELECTION') {
    void handleSelectionTranslate(
      message.payload as { text: string; sourceLang?: LanguageCode; targetLang?: LanguageCode }
    ).then(sendResponse);
    return true;
  }

  // 10. Open Side Panel helper
  if (type === 'NCH_OPEN_SIDEPANEL') {
    void (async () => {
      try {
        const winId =
          typeof message.payload?.windowId === 'number'
            ? message.payload.windowId
            : sender.tab?.windowId;
        if (winId != null) {
          await chrome.sidePanel.open({ windowId: winId });
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }
});
