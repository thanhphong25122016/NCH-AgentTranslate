import { EXTENSION_VERSION, NCH_EXT_BRIDGE_CHANNEL } from '../shared/protocol';

/**
 * Isolated Web App Bridge Content Script.
 * ONLY runs on authorized NCH-AgentTranslate Web origins (GitHub Pages `/NCH-AgentTranslate/*`
 * or an explicitly configured Internal Hospital Server origin).
 *
 * Responsibilities:
 * 1. Advertises extension presence cleanly via `document.documentElement.dataset.nchExtensionVersion`
 *    and `BRIDGE_READY` postMessage (zero inline scripts -> CSP-safe).
 * 2. Forwards Zero-CORS `PROXY_FETCH` requests to the MV3 Background Service Worker.
 * 3. Bridges 2-way settings/account/glossary synchronization (`WEB_SYNC_PUSH` & `EXT_PATCH_SETTINGS`).
 */

function markDomReady(): void {
  if (document.documentElement) {
    document.documentElement.dataset.nchExtensionVersion = EXTENSION_VERSION;
  }
}

function postToPage(message: Record<string, unknown>): void {
  try {
    const targetOrigin =
      window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
    window.postMessage(
      {
        channel: NCH_EXT_BRIDGE_CHANNEL,
        direction: 'ext-to-web',
        ...message,
      },
      targetOrigin
    );
  } catch {
    // ignore postMessage errors
  }
}

markDomReady();
if (!document.documentElement) {
  document.addEventListener('DOMContentLoaded', markDomReady, { once: true });
}

// Announce bridge readiness immediately & after DOM interactive
postToPage({ type: 'BRIDGE_READY', version: EXTENSION_VERSION });
window.addEventListener('DOMContentLoaded', () => {
  markDomReady();
  postToPage({ type: 'BRIDGE_READY', version: EXTENSION_VERSION });
});

// Listen for messages from the NCH Web App page
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window) return;
  if (window.location.origin !== 'null' && event.origin !== window.location.origin) return;

  const data = event.data as {
    channel?: string;
    direction?: string;
    type?: string;
    requestId?: string;
    payload?: unknown;
  } | null;

  if (!data || data.channel !== NCH_EXT_BRIDGE_CHANNEL || data.direction !== 'web-to-ext') {
    return;
  }

  if (data.type === 'PING') {
    markDomReady();
    postToPage({ type: 'BRIDGE_READY', version: EXTENSION_VERSION });
    return;
  }

  if (data.type === 'PROXY_FETCH' && data.requestId) {
    chrome.runtime.sendMessage(
      {
        type: 'NCH_PROXY_FETCH',
        payload: data.payload,
      },
      (result) => {
        const runtimeErr = chrome.runtime.lastError?.message;
        postToPage({
          type: 'PROXY_FETCH_RESULT',
          requestId: data.requestId,
          result: runtimeErr
            ? { ok: false, status: 0, error: `Lỗi kết nối Chrome Extension: ${runtimeErr}` }
            : result,
        });
      }
    );
    return;
  }

  if (data.type === 'WEB_SYNC_PUSH' && data.payload) {
    chrome.runtime.sendMessage({
      type: 'NCH_WEB_SYNC_PUSH',
      payload: data.payload,
    });
  }
});

// Listen for messages pushed from the Extension Background Service Worker -> Web App
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'NCH_REQUEST_WEB_SYNC') {
    postToPage({ type: 'REQUEST_WEB_SYNC' });
    sendResponse({ ok: true });
    return;
  }

  if (message.type === 'NCH_EXT_PATCH_SETTINGS' && message.payload) {
    postToPage({
      type: 'EXT_PATCH_SETTINGS',
      payload: message.payload,
    });
    sendResponse({ ok: true });
  }
});
