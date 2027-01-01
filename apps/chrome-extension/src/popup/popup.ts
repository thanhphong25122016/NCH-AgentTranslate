import type { LanguageCode } from '@nch/shared';
import {
  DEFAULT_WEB_APP_URL,
  type CaptureSessionState,
  type ExtensionUiSyncedState,
  type OverlayPreferences,
} from '../shared/protocol';

interface StatePayload {
  version: string;
  synced: ExtensionUiSyncedState;
  overlayPrefs: OverlayPreferences;
  capture: CaptureSessionState;
}

const syncMetaEl = document.getElementById('sync-meta') as HTMLDivElement;
const authPillEl = document.getElementById('auth-pill') as HTMLSpanElement;
const alertBoxEl = document.getElementById('alert-box') as HTMLDivElement;
const sourceSelect = document.getElementById('select-source') as HTMLSelectElement;
const targetSelect = document.getElementById('select-target') as HTMLSelectElement;
const swapBtn = document.getElementById('btn-swap-lang') as HTMLButtonElement;
const toggleCaptureBtn = document.getElementById('btn-toggle-capture') as HTMLButtonElement;
const captureInfoEl = document.getElementById('capture-info') as HTMLDivElement;
const captureStatusEl = document.getElementById('capture-status') as HTMLSpanElement;
const openSidePanelBtn = document.getElementById('btn-open-sidepanel') as HTMLButtonElement;
const toggleOverlayBtn = document.getElementById('btn-toggle-overlay') as HTMLButtonElement;
const openWebBtn = document.getElementById('btn-open-web') as HTMLButtonElement;
const syncNowBtn = document.getElementById('btn-sync-now') as HTMLButtonElement;

let currentState: StatePayload | null = null;

function showAlert(text: string | null, info = false): void {
  if (!text) {
    alertBoxEl.classList.add('hidden');
    alertBoxEl.textContent = '';
    return;
  }
  alertBoxEl.textContent = text;
  alertBoxEl.className = `alert ${info ? 'alert--info' : ''}`;
}

function render(state: StatePayload): void {
  currentState = state;
  const { synced, overlayPrefs, capture } = state;

  const modeLabel = synced.runtimeMode === 'server' ? 'Máy chủ nội bộ' : 'GitHub Pages';
  syncMetaEl.textContent = `v${state.version} · ${modeLabel} · ${synced.glossaryCount} thuật ngữ`;

  if (synced.authenticated && synced.user) {
    const roleLabel =
      synced.user.role === 'admin'
        ? 'Quản trị'
        : synced.user.role === 'editor'
          ? 'Biên tập'
          : 'Thành viên';
    authPillEl.textContent = `${synced.user.displayName} (${roleLabel})`;
    authPillEl.className = 'pill pill--ok';
    showAlert(null);
  } else if (synced.needsAdminSetup) {
    authPillEl.textContent = 'Chưa khởi tạo';
    authPillEl.className = 'pill pill--warn';
    showAlert('Hãy bấm "Mở Web NCH-AgentTranslate" để Khởi tạo Quản trị lần đầu và đồng bộ.', true);
  } else {
    authPillEl.textContent = 'Chưa đăng nhập';
    authPillEl.className = 'pill pill--warn';
    showAlert('Mở trang Web NCH-AgentTranslate để đăng nhập — cài đặt AI & Từ điển sẽ tự đồng bộ.', true);
  }

  sourceSelect.value = capture.sourceLang;
  targetSelect.value = capture.targetLang;

  if (capture.active) {
    toggleCaptureBtn.textContent = '⏹ Dừng dịch âm thanh Tab';
    toggleCaptureBtn.className = 'btn btn-danger btn-block';
    captureInfoEl.classList.remove('hidden');
    captureStatusEl.textContent = capture.activeModelBadge
      ? `${capture.statusText} (${capture.activeModelBadge})`
      : capture.statusText;
  } else {
    toggleCaptureBtn.textContent = '🎙 Bắt đầu dịch âm thanh Tab này';
    toggleCaptureBtn.className = 'btn btn-primary btn-block';
    captureInfoEl.classList.add('hidden');
  }

  toggleOverlayBtn.textContent = overlayPrefs.enabled ? '💬 Phụ đề nổi: Bật' : '💬 Phụ đề nổi: Tắt';

  if (capture.error) {
    showAlert(capture.error, false);
  }
}

async function refreshState(): Promise<void> {
  const res = (await chrome.runtime.sendMessage({ type: 'NCH_GET_STATE' })) as StatePayload;
  if (res) render(res);
}

sourceSelect.addEventListener('change', () => {
  void chrome.runtime.sendMessage({
    type: 'NCH_SET_CAPTURE_LANGS',
    payload: { sourceLang: sourceSelect.value as LanguageCode },
  });
});

targetSelect.addEventListener('change', () => {
  void chrome.runtime.sendMessage({
    type: 'NCH_SET_CAPTURE_LANGS',
    payload: { targetLang: targetSelect.value as LanguageCode },
  });
});

swapBtn.addEventListener('click', () => {
  const prevSrc = sourceSelect.value as LanguageCode;
  const prevDst = targetSelect.value as LanguageCode;
  sourceSelect.value = prevDst;
  targetSelect.value = prevSrc;
  void chrome.runtime.sendMessage({
    type: 'NCH_SET_CAPTURE_LANGS',
    payload: { sourceLang: prevDst, targetLang: prevSrc },
  });
});

toggleCaptureBtn.addEventListener('click', async () => {
  if (!currentState) return;
  if (currentState.capture.active) {
    await chrome.runtime.sendMessage({ type: 'NCH_STOP_TAB_CAPTURE' });
    await refreshState();
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    showAlert('Không tìm thấy Tab đang mở để thu âm thanh.');
    return;
  }
  if (tab.url && /^(chrome|chrome-extension|edge|about):/i.test(tab.url)) {
    showAlert('Không thể thu âm thanh từ trang hệ thống trình duyệt. Hãy chuyển sang YouTube, Google Meet, Zoom Web...');
    return;
  }

  toggleCaptureBtn.disabled = true;
  toggleCaptureBtn.textContent = 'Đang kết nối âm thanh Tab...';
  try {
    // Capture streamId directly within the Popup user gesture so activeTab permission always succeeds
    const streamId = await new Promise<string>((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id! }, (id) => {
        const err = chrome.runtime.lastError;
        if (err || !id) {
          reject(new Error(err?.message || 'Không lấy được streamId của Tab.'));
        } else {
          resolve(id);
        }
      });
    });
    const res = (await chrome.runtime.sendMessage({
      type: 'NCH_START_TAB_CAPTURE',
      payload: {
        tabId: tab.id,
        tabTitle: tab.title || 'Tab trình duyệt',
        streamId,
        sourceLang: sourceSelect.value as LanguageCode,
        targetLang: targetSelect.value as LanguageCode,
      },
    })) as { ok: boolean; error?: string };
    if (!res?.ok) {
      showAlert(res?.error || 'Không thể bắt đầu dịch âm thanh Tab.');
    }
  } catch (err) {
    showAlert(err instanceof Error ? err.message : String(err));
  } finally {
    toggleCaptureBtn.disabled = false;
    await refreshState();
  }
});

openSidePanelBtn.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.windowId != null) {
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
      window.close();
      return;
    } catch {
      // Fallback to background message
    }
  }
  await chrome.runtime.sendMessage({
    type: 'NCH_OPEN_SIDEPANEL',
    payload: { windowId: tab?.windowId },
  });
  window.close();
});

toggleOverlayBtn.addEventListener('click', async () => {
  if (!currentState) return;
  await chrome.runtime.sendMessage({
    type: 'NCH_UPDATE_OVERLAY_PREFS',
    payload: { enabled: !currentState.overlayPrefs.enabled },
  });
  await refreshState();
});

openWebBtn.addEventListener('click', () => {
  const url = currentState?.synced.webUrl || DEFAULT_WEB_APP_URL;
  void chrome.tabs.create({ url });
});

syncNowBtn.addEventListener('click', async () => {
  syncNowBtn.textContent = 'Đang đồng bộ...';
  await chrome.runtime.sendMessage({ type: 'NCH_TRIGGER_WEB_SYNC' });
  await refreshState();
  syncNowBtn.textContent = '✓ Đã đồng bộ';
  setTimeout(() => {
    syncNowBtn.textContent = '↻ Đồng bộ';
  }, 1500);
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'NCH_STATE_BROADCAST' && message.payload) {
    render(message.payload as StatePayload);
  }
});

void refreshState();
