/**
 * Native-first HTTP transport for NCH-AgentTranslate:
 * - On Windows / macOS Desktop (Tauri v2): routes via Rust `native_http_request` (reqwest) -> ZERO CORS!
 * - On Android / iOS Mobile (Capacitor): routes via `CapacitorHttp.request` (OkHttp / URLSession) -> ZERO CORS!
 * - On Chrome with NCH-AgentTranslate Extension (MV3): routes cross-origin AI requests via Background Worker -> ZERO CORS!
 * - On regular Web browsers: uses standard `fetch()`.
 */

export type NativeShellKind = 'desktop' | 'mobile' | 'extension' | 'web';

export const NCH_EXT_BRIDGE_CHANNEL = 'nch-ext-bridge';

interface TauriInvokeGlobal {
  __TAURI__?: {
    core?: {
      invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
  };
  __TAURI_INTERNALS__?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      CapacitorHttp?: {
        request?: (opts: {
          url: string;
          method: string;
          headers?: Record<string, string>;
          data?: string;
          responseType?: string;
        }) => Promise<{ status: number; data: unknown }>;
      };
    };
  };
}

let detectedExtensionVersion: string | null = null;
const bridgeListeners = new Set<(version: string | null) => void>();
let bridgeListenerInstalled = false;

interface PendingProxyReq {
  resolve: (res: SmartFetchResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pendingProxyRequests = new Map<string, PendingProxyReq>();

function notifyBridgeListeners(version: string | null): void {
  if (detectedExtensionVersion === version) return;
  detectedExtensionVersion = version;
  for (const cb of bridgeListeners) {
    try {
      cb(version);
    } catch {
      // ignore listener errors
    }
  }
}

function readDomExtensionVersion(): string | null {
  if (typeof document === 'undefined') return null;
  const v = document.documentElement?.dataset?.nchExtensionVersion?.trim();
  return v || null;
}

function ensureExtensionBridgeListener(): void {
  if (bridgeListenerInstalled || typeof window === 'undefined') return;
  bridgeListenerInstalled = true;

  const existing = readDomExtensionVersion();
  if (existing) {
    detectedExtensionVersion = existing;
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    if (window.location.origin !== 'null' && event.origin !== window.location.origin) return;
    const msg = event.data as {
      channel?: string;
      direction?: string;
      type?: string;
      version?: string;
      requestId?: string;
      result?: { ok?: boolean; status?: number; body?: string; error?: string };
    } | null;
    if (!msg || msg.channel !== NCH_EXT_BRIDGE_CHANNEL || msg.direction !== 'ext-to-web') return;

    if (msg.type === 'BRIDGE_READY') {
      const ver = typeof msg.version === 'string' && msg.version.trim() ? msg.version.trim() : '1.8.0';
      notifyBridgeListeners(ver);
      return;
    }

    if (msg.type === 'PROXY_FETCH_RESULT' && msg.requestId) {
      const pending = pendingProxyRequests.get(msg.requestId);
      if (!pending) return;
      pendingProxyRequests.delete(msg.requestId);
      clearTimeout(pending.timer);

      const res = msg.result;
      if (!res || res.error) {
        pending.reject(new Error(res?.error || 'Lỗi chuyển tiếp API qua Chrome Extension.'));
        return;
      }
      const status = Number(res.status ?? 0);
      const bodyStr = typeof res.body === 'string' ? res.body : '';
      pending.resolve({
        ok: Boolean(res.ok),
        status,
        text: async () => bodyStr,
        json: async <T = unknown>() => JSON.parse(bodyStr || '{}') as T,
      });
    }
  });

  // Ping content script in case it initialized before this module loaded
  try {
    const targetOrigin = window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
    window.postMessage(
      {
        channel: NCH_EXT_BRIDGE_CHANNEL,
        direction: 'web-to-ext',
        type: 'PING',
      },
      targetOrigin
    );
  } catch {
    // ignore
  }
}

export function getExtensionBridgeVersion(): string | null {
  ensureExtensionBridgeListener();
  if (detectedExtensionVersion) return detectedExtensionVersion;
  const domVer = readDomExtensionVersion();
  if (domVer) {
    detectedExtensionVersion = domVer;
    return domVer;
  }
  return null;
}

export function isExtensionBridgeDetected(): boolean {
  return Boolean(getExtensionBridgeVersion());
}

export function onExtensionBridgeChange(cb: (version: string | null) => void): () => void {
  ensureExtensionBridgeListener();
  bridgeListeners.add(cb);
  const current = getExtensionBridgeVersion();
  if (current) cb(current);
  return () => {
    bridgeListeners.delete(cb);
  };
}

function getTauriInvoke():
  | (<T>(cmd: string, args?: Record<string, unknown>) => Promise<T>)
  | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as TauriInvokeGlobal;
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke ?? null;
}

function getCapacitorHttp() {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as TauriInvokeGlobal;
  if (!w.Capacitor) return null;
  const isNative =
    typeof w.Capacitor.isNativePlatform === 'function'
      ? w.Capacitor.isNativePlatform()
      : window.location.protocol === 'capacitor:' || window.location.hostname === 'localhost';
  if (!isNative) return null;
  return w.Capacitor.Plugins?.CapacitorHttp?.request ?? null;
}

export function getNativeShellKind(): NativeShellKind {
  if (typeof window === 'undefined') return 'web';
  if (
    getTauriInvoke() ||
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost'
  ) {
    return 'desktop';
  }
  const w = window as unknown as TauriInvokeGlobal;
  if (
    w.Capacitor &&
    (typeof w.Capacitor.isNativePlatform !== 'function' || w.Capacitor.isNativePlatform())
  ) {
    return 'mobile';
  }
  if (isExtensionBridgeDetected()) {
    return 'extension';
  }
  return 'web';
}

export function isNativeNoCorsShell(): boolean {
  return getNativeShellKind() !== 'web';
}

export interface SmartFetchResponse {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  json: <T = unknown>() => Promise<T>;
}

function isCrossOriginHttpUrl(url: string): boolean {
  if (typeof window === 'undefined') return false;
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    return new URL(url).origin !== window.location.origin;
  } catch {
    return false;
  }
}

function extensionProxyFetch(
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<SmartFetchResponse> {
  ensureExtensionBridgeListener();
  const timeoutMs = init.timeoutMs ?? 60_000;
  const requestId = `nch-px-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

  return new Promise<SmartFetchResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingProxyRequests.delete(requestId);
      reject(new Error(`Quá thời gian chờ (${Math.round(timeoutMs / 1000)}s) khi gọi API qua Chrome Extension.`));
    }, timeoutMs + 2000);

    pendingProxyRequests.set(requestId, { resolve, reject, timer });

    const targetOrigin =
      window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
    window.postMessage(
      {
        channel: NCH_EXT_BRIDGE_CHANNEL,
        direction: 'web-to-ext',
        type: 'PROXY_FETCH',
        requestId,
        payload: {
          url,
          method: init.method,
          headers: init.headers,
          body: init.body,
          timeoutMs,
        },
      },
      targetOrigin
    );
  });
}

export async function smartFetch(
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<SmartFetchResponse> {
  const method = (init?.method || 'GET').toUpperCase();
  const headers = init?.headers ?? {};

  // 1. Tauri Desktop native Rust reqwest bridge (ZERO CORS on Windows & macOS!)
  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    const res = await tauriInvoke<{ status: number; ok: boolean; body: string }>(
      'native_http_request',
      {
        req: {
          url,
          method,
          headers,
          body: init?.body,
          timeoutMs: init?.timeoutMs ?? 60_000,
        },
      }
    );
    return {
      ok: Boolean(res.ok),
      status: Number(res.status),
      text: async () => res.body ?? '',
      json: async <T = unknown>() => JSON.parse(res.body || '{}') as T,
    };
  }

  // 2. Capacitor Mobile native OkHttp / URLSession bridge (ZERO CORS on Android & iOS!)
  const capHttpRequest = getCapacitorHttp();
  if (capHttpRequest) {
    const res = await capHttpRequest({
      url,
      method,
      headers,
      data: init?.body,
      responseType: 'text',
    });
    const status = Number(res.status ?? 0);
    const bodyStr =
      typeof res.data === 'string'
        ? res.data
        : res.data != null
          ? JSON.stringify(res.data)
          : '';
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => bodyStr,
      json: async <T = unknown>() =>
        (typeof res.data === 'string' ? JSON.parse(res.data || '{}') : res.data) as T,
    };
  }

  // 3. Chrome Extension MV3 Background Service Worker bridge (ZERO CORS on GitHub Pages!)
  if (isExtensionBridgeDetected() && isCrossOriginHttpUrl(url)) {
    return extensionProxyFetch(url, {
      method,
      headers,
      body: init?.body,
      timeoutMs: init?.timeoutMs,
    });
  }

  // 4. Standard Web Browser fetch()
  const res = await fetch(url, {
    method,
    headers,
    body: init?.body,
  });
  return {
    ok: res.ok,
    status: res.status,
    text: () => res.text(),
    json: <T = unknown>() => res.json() as Promise<T>,
  };
}
