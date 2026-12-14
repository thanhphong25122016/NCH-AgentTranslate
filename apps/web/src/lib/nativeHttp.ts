/**
 * Native-first HTTP transport for NCH-AgentTranslate:
 * - On Windows / macOS Desktop (Tauri v2): routes via Rust `native_http_request` (reqwest) -> ZERO CORS!
 * - On Android / iOS Mobile (Capacitor): routes via `CapacitorHttp.request` (OkHttp / URLSession) -> ZERO CORS!
 * - On regular Web browsers: uses standard `fetch()`.
 */

export type NativeShellKind = 'desktop' | 'mobile' | 'web';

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

  // 3. Standard Web Browser fetch()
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
