import {
  resolveModelForQualityMode,
  type LanguageCode,
  type NoiseSensitivity,
  type SpeechPacePreset,
  type SttProviderId,
  type TranslationQualityMode,
} from '@nch/shared';
import {
  buildOriginPermissionPattern,
  DEFAULT_WEB_APP_URL,
  OVERLAY_FONT_MAX,
  OVERLAY_FONT_MIN,
  type CaptureSessionState,
  type ExtensionSettingsPatch,
  type ExtensionUiSyncedState,
  type OverlayPreferences,
} from '../shared/protocol';

interface StatePayload {
  version: string;
  synced: ExtensionUiSyncedState;
  overlayPrefs: OverlayPreferences;
  capture: CaptureSessionState;
}

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const versionEl = el<HTMLSpanElement>('sp-version');
const syncInfoEl = el<HTMLDivElement>('sp-sync-info');
const noticeEl = el<HTMLDivElement>('sp-notice');
const sourceSelect = el<HTMLSelectElement>('sp-source');
const targetSelect = el<HTMLSelectElement>('sp-target');
const swapBtn = el<HTMLButtonElement>('sp-swap');
const captureBtn = el<HTMLButtonElement>('sp-btn-capture');
const flushBtn = el<HTMLButtonElement>('sp-btn-flush');
const statusTextEl = el<HTMLSpanElement>('sp-status-text');
const modelBadgeEl = el<HTMLSpanElement>('sp-model-badge');
const meterFillEl = el<HTMLDivElement>('sp-meter-fill');
const meterThreshEl = el<HTMLDivElement>('sp-meter-thresh');
const feedEl = el<HTMLDivElement>('sp-feed');

const overlayToggleBtn = el<HTMLButtonElement>('sp-overlay-toggle');
const overlayBilingualBtn = el<HTMLButtonElement>('sp-overlay-bilingual');
const fontDownBtn = el<HTMLButtonElement>('sp-font-down');
const fontUpBtn = el<HTMLButtonElement>('sp-font-up');
const copyAllBtn = el<HTMLButtonElement>('sp-copy-all');
const clearFeedBtn = el<HTMLButtonElement>('sp-clear-feed');

const groqEnabledChk = el<HTMLInputElement>('sp-groq-enabled');
const groqHintEl = el<HTMLElement>('sp-groq-hint');
const groqFallbackChk = el<HTMLInputElement>('sp-groq-fallback');
const singlePassChk = el<HTMLInputElement>('sp-single-pass');
const ttsEnabledChk = el<HTMLInputElement>('sp-tts-enabled');
const hotwordsInput = el<HTMLTextAreaElement>('sp-hotwords');
const saveHotwordsBtn = el<HTMLButtonElement>('sp-save-hotwords');

const serverUrlInput = el<HTMLInputElement>('sp-server-url');
const saveServerBtn = el<HTMLButtonElement>('sp-save-server');
const resetGhPagesBtn = el<HTMLButtonElement>('sp-reset-ghpages');
const serverMsgEl = el<HTMLDivElement>('sp-server-msg');

const optOverlayChk = el<HTMLInputElement>('sp-opt-overlay');
const optBilingualChk = el<HTMLInputElement>('sp-opt-bilingual');
const optSelectionPillChk = el<HTMLInputElement>('sp-opt-selection-pill');
const optPassthroughChk = el<HTMLInputElement>('sp-opt-passthrough');
const resetPosBtn = el<HTMLButtonElement>('sp-reset-pos');
const accountSummaryEl = el<HTMLDivElement>('sp-account-summary');
const openWebBtn = el<HTMLButtonElement>('sp-btn-web');
const openWebSettingsBtn = el<HTMLButtonElement>('sp-open-web-settings');
const syncBtn = el<HTMLButtonElement>('sp-btn-sync');

let currentState: StatePayload | null = null;
let hotwordsDirty = false;
let serverUrlDirty = false;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showNotice(text: string | null, isError = false): void {
  if (!text) {
    noticeEl.classList.add('hidden');
    noticeEl.textContent = '';
    return;
  }
  noticeEl.textContent = text;
  noticeEl.className = `sp-notice ${isError ? 'sp-notice--err' : ''}`;
}

function switchTab(tabId: string): void {
  document.querySelectorAll<HTMLButtonElement>('.sp-tab').forEach((btn) => {
    btn.classList.toggle('sp-tab--active', btn.dataset.tab === tabId);
  });
  for (const id of ['live', 'controls', 'settings']) {
    el<HTMLElement>(`panel-${id}`).classList.toggle('hidden', id !== tabId);
  }
}

document.querySelectorAll<HTMLButtonElement>('.sp-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.tab) switchTab(btn.dataset.tab);
  });
});

function renderFeed(capture: CaptureSessionState): void {
  if (capture.segments.length === 0 && !capture.partial) {
    feedEl.innerHTML = `
      <div class="sp-empty">
        Bấm <strong>"Bắt đầu dịch Tab này"</strong> (hoặc biểu tượng NCH trên thanh Chrome) để hiện phụ đề Y khoa song ngữ ngay trên YouTube, Google Meet, Zoom Web hoặc MS Teams.<br /><br />
        Mẹo: Bôi đen bất kỳ đoạn chữ nước ngoài nào trên trang web → bấm nút nổi <strong>✨ Dịch Y khoa NCH</strong> hoặc chuột phải <em>"Dịch bằng NCH-AgentTranslate"</em>.
      </div>
    `;
    return;
  }

  const cardsHtml = capture.segments
    .map((seg) => {
      const timeStr = new Date(seg.timestampMs).toTimeString().slice(0, 8);
      const termsHtml =
        seg.matchedTerms.length > 0
          ? `<div class="sp-seg-terms">${seg.matchedTerms
              .slice(0, 5)
              .map(
                (t) =>
                  `<span class="sp-term-pill" title="${escapeHtml(t.notes || '')}"><b>${escapeHtml(t.sourceTerm)}</b>: ${escapeHtml(t.vietnameseTerm)}</span>`
              )
              .join('')}</div>`
          : '';
      return `
        <article class="sp-seg-card">
          <div class="sp-seg-meta">
            <span>#${seg.seq} · ${timeStr}</span>
            <span>${seg.providerBadge ? escapeHtml(seg.providerBadge) : ''}${seg.latencyMs ? ` · ${seg.latencyMs}ms` : ''}</span>
          </div>
          ${seg.sourceText ? `<div class="sp-seg-src">${escapeHtml(seg.sourceText)}</div>` : ''}
          <div class="sp-seg-dst">${escapeHtml(seg.translatedText)}</div>
          ${termsHtml}
        </article>
      `;
    })
    .join('');

  const partialHtml = capture.partial
    ? `
      <article class="sp-seg-card sp-seg-card--partial">
        <div class="sp-seg-meta"><span>Đang dịch trực tiếp...</span></div>
        ${capture.partial.sourceText ? `<div class="sp-seg-src">${escapeHtml(capture.partial.sourceText)}</div>` : ''}
        <div class="sp-seg-dst">${escapeHtml(capture.partial.translatedText || '...')}</div>
      </article>
    `
    : '';

  feedEl.innerHTML = cardsHtml + partialHtml;
  feedEl.scrollTop = feedEl.scrollHeight;
}

function render(state: StatePayload): void {
  currentState = state;
  const { synced, overlayPrefs, capture } = state;
  const s = synced.settings;

  versionEl.textContent = `v${state.version}`;
  const modeLabel = synced.runtimeMode === 'server' ? 'Máy chủ nội bộ' : 'GitHub Pages';
  const userLabel = synced.user ? `${synced.user.displayName} (${synced.user.role})` : 'Chưa đăng nhập';
  syncInfoEl.textContent = `${modeLabel} · ${userLabel} · ${synced.glossaryCount} thuật ngữ`;

  if (capture.error) {
    showNotice(capture.error, true);
  } else if (!synced.authenticated) {
    showNotice(
      synced.needsAdminSetup
        ? 'Chưa Khởi tạo Quản trị lần đầu. Hãy bấm "🌐 Web" ở góc trên để tạo tài khoản Admin & đồng bộ.'
        : 'Chưa đăng nhập. Hãy bấm "🌐 Web" ở góc trên để đăng nhập — cài đặt AI & Từ điển Y khoa sẽ tự đồng bộ.',
      false
    );
  } else {
    showNotice(null);
  }

  sourceSelect.value = capture.sourceLang;
  targetSelect.value = capture.targetLang;

  if (capture.active) {
    captureBtn.textContent = '⏹ Dừng dịch Tab';
    captureBtn.className = 'sp-btn sp-btn-danger';
    flushBtn.classList.remove('hidden');
  } else {
    captureBtn.textContent = '🎙 Bắt đầu dịch Tab này';
    captureBtn.className = 'sp-btn sp-btn-primary';
    flushBtn.classList.add('hidden');
  }

  statusTextEl.textContent = capture.statusText;
  modelBadgeEl.textContent = capture.activeModelBadge || '';

  const rmsPct = capture.active ? Math.min(100, Math.round((capture.rms / 0.12) * 100)) : 0;
  const threshPct = Math.min(95, Math.max(5, Math.round((capture.threshold / 0.12) * 100)));
  meterFillEl.style.width = `${rmsPct}%`;
  meterFillEl.classList.toggle('sp-meter-fill--speaking', capture.speaking);
  meterThreshEl.style.left = `${threshPct}%`;

  // Overlay quick toolbar
  overlayToggleBtn.textContent = overlayPrefs.enabled ? 'Phụ đề nổi: Bật' : 'Phụ đề nổi: Tắt';
  overlayToggleBtn.classList.toggle('sp-chip--active', overlayPrefs.enabled);
  overlayBilingualBtn.textContent = overlayPrefs.bilingual ? 'Song ngữ' : 'Chỉ dịch';
  overlayBilingualBtn.classList.toggle('sp-chip--active', overlayPrefs.bilingual);

  renderFeed(capture);

  // Quality mode buttons + dynamic model labels (RBAC-aware: hide custom baseUrl for non-admin)
  const isAdmin = synced.user?.role === 'admin';
  const tp = s.translationProvider;
  const configuredModel = s.providers?.[tp]?.model || '';
  const baseUrl = isAdmin ? s.providers?.[tp]?.baseUrl : undefined;

  document.querySelectorAll<HTMLButtonElement>('#sp-quality-grid .sp-mode-card').forEach((btn) => {
    const mode = btn.dataset.quality as TranslationQualityMode;
    btn.classList.toggle('sp-mode-card--active', s.translationQualityMode === mode);
    const labelSpan = btn.querySelector<HTMLSpanElement>('[data-quality-model]');
    if (labelSpan) {
      if (!isAdmin && tp === 'custom') {
        labelSpan.textContent =
          mode === 'fast'
            ? 'Nhanh (Mặc định)'
            : mode === 'academic'
              ? 'Học thuật'
              : mode === 'executive'
                ? 'Trang trọng'
                : 'Theo Quản trị';
      } else {
        labelSpan.textContent =
          resolveModelForQualityMode({
            provider: tp,
            configuredModel,
            baseUrl,
            qualityMode: mode,
          }) || 'Theo Key';
      }
    }
  });

  // STT & Groq Whisper
  document.querySelectorAll<HTMLButtonElement>('#sp-stt-seg .sp-seg-btn').forEach((btn) => {
    btn.classList.toggle('sp-seg-btn--active', btn.dataset.stt === s.sttProvider);
  });
  groqEnabledChk.checked = Boolean(s.groqSttEnabled);
  groqHintEl.textContent = synced.hasGroqKey ? '' : '(chưa nhập Key Groq)';
  groqFallbackChk.checked = s.groqSttAutoFallback !== false;
  groqFallbackChk.disabled = !s.groqSttEnabled;
  singlePassChk.checked = s.singlePassGeminiAudio !== false;

  document.querySelectorAll<HTMLButtonElement>('#sp-slow-row [data-slow]').forEach((btn) => {
    btn.classList.toggle('sp-chip--active', Number(btn.dataset.slow) === s.sttSlowThresholdMs);
  });

  // VAD Pace & Noise
  document.querySelectorAll<HTMLButtonElement>('#sp-pace-seg .sp-seg-btn').forEach((btn) => {
    btn.classList.toggle('sp-seg-btn--active', btn.dataset.pace === s.speechPacePreset);
  });
  document.querySelectorAll<HTMLButtonElement>('#sp-noise-seg .sp-seg-btn').forEach((btn) => {
    btn.classList.toggle('sp-seg-btn--active', btn.dataset.noise === s.noiseSensitivity);
  });
  ttsEnabledChk.checked = Boolean(s.enableTts);

  if (!hotwordsDirty) {
    hotwordsInput.value = s.sessionHotwords || '';
  }

  // Settings tab
  if (!serverUrlDirty) {
    serverUrlInput.value = synced.customServerUrl || '';
  }
  optOverlayChk.checked = overlayPrefs.enabled;
  optBilingualChk.checked = overlayPrefs.bilingual;
  optSelectionPillChk.checked = overlayPrefs.selectionButtonEnabled;
  optPassthroughChk.checked = overlayPrefs.passthroughTabAudio;

  if (synced.authenticated && synced.user) {
    const roleDesc =
      synced.user.role === 'admin'
        ? 'Quản trị viên (toàn quyền cấu hình API bên thứ 3 & KingOfAPI)'
        : synced.user.role === 'editor'
          ? 'Biên tập viên Từ điển (dùng ngầm bộ API Quản trị, không lộ khóa ngoài)'
          : 'Thành viên (dùng ngầm bộ API Quản trị, không lộ khóa ngoài)';
    accountSummaryEl.innerHTML = `
      <strong>${escapeHtml(synced.user.displayName)}</strong> (@${escapeHtml(synced.user.username)})<br />
      Quyền: ${escapeHtml(roleDesc)}<br />
      Từ điển Y khoa đang đồng bộ: <strong>${synced.glossaryCount} thuật ngữ</strong>
    `;
  } else {
    accountSummaryEl.textContent =
      'Chưa đăng nhập. Hãy mở trang Web NCH-AgentTranslate để đăng nhập (hoặc hoàn tất Khởi tạo Quản trị lần đầu).';
  }
}

async function patchSettings(patch: ExtensionSettingsPatch): Promise<void> {
  const res = (await chrome.runtime.sendMessage({
    type: 'NCH_EXT_PATCH_SETTINGS',
    payload: patch,
  })) as { ok: boolean; state?: StatePayload };
  if (res?.state) render(res.state);
}

async function patchOverlay(patch: Partial<OverlayPreferences>): Promise<void> {
  await chrome.runtime.sendMessage({
    type: 'NCH_UPDATE_OVERLAY_PREFS',
    payload: patch,
  });
  await refreshState();
}

async function refreshState(): Promise<void> {
  const res = (await chrome.runtime.sendMessage({ type: 'NCH_GET_STATE' })) as StatePayload;
  if (res) render(res);
}

// Live capture controls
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

captureBtn.addEventListener('click', async () => {
  if (!currentState) return;
  if (currentState.capture.active) {
    await chrome.runtime.sendMessage({ type: 'NCH_STOP_TAB_CAPTURE' });
    await refreshState();
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    showNotice('Không tìm thấy Tab đang mở để thu âm thanh.', true);
    return;
  }
  if (tab.url && /^(chrome|chrome-extension|edge|about):/i.test(tab.url)) {
    showNotice('Hãy chuyển sang Tab YouTube, Google Meet, Zoom Web hoặc bài giảng để dịch âm thanh.', true);
    return;
  }

  captureBtn.disabled = true;
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'NCH_START_TAB_CAPTURE',
      payload: {
        tabId: tab.id,
        tabTitle: tab.title || 'Tab trình duyệt',
        sourceLang: sourceSelect.value as LanguageCode,
        targetLang: targetSelect.value as LanguageCode,
      },
    })) as { ok: boolean; error?: string };
    if (!res?.ok) {
      showNotice(res?.error || 'Không thể bắt đầu dịch âm thanh Tab.', true);
    }
  } finally {
    captureBtn.disabled = false;
    await refreshState();
  }
});

flushBtn.addEventListener('click', () => {
  void chrome.runtime.sendMessage({ type: 'NCH_FLUSH_CAPTURE' });
});

// Live toolbar
overlayToggleBtn.addEventListener('click', () => {
  if (!currentState) return;
  void patchOverlay({ enabled: !currentState.overlayPrefs.enabled });
});

overlayBilingualBtn.addEventListener('click', () => {
  if (!currentState) return;
  void patchOverlay({ bilingual: !currentState.overlayPrefs.bilingual });
});

fontDownBtn.addEventListener('click', () => {
  if (!currentState) return;
  void patchOverlay({
    fontSizePx: Math.max(OVERLAY_FONT_MIN, currentState.overlayPrefs.fontSizePx - 2),
  });
});

fontUpBtn.addEventListener('click', () => {
  if (!currentState) return;
  void patchOverlay({
    fontSizePx: Math.min(OVERLAY_FONT_MAX, currentState.overlayPrefs.fontSizePx + 2),
  });
});

copyAllBtn.addEventListener('click', () => {
  if (!currentState || currentState.capture.segments.length === 0) return;
  const txt = currentState.capture.segments
    .map((s) => `${s.sourceText ? `${s.sourceText}\n` : ''}${s.translatedText}`)
    .join('\n\n');
  void navigator.clipboard?.writeText(txt);
  copyAllBtn.textContent = '✓ Đã chép';
  setTimeout(() => {
    copyAllBtn.textContent = '📋 Chép';
  }, 1400);
});

clearFeedBtn.addEventListener('click', () => {
  void chrome.runtime.sendMessage({ type: 'NCH_CLEAR_SUBTITLES' });
});

// AI Mode & STT controls
document.querySelectorAll<HTMLButtonElement>('#sp-quality-grid .sp-mode-card').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.quality as TranslationQualityMode;
    void patchSettings({ translationQualityMode: mode });
  });
});

document.querySelectorAll<HTMLButtonElement>('#sp-stt-seg .sp-seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const stt = btn.dataset.stt as SttProviderId;
    if (stt === 'groq' && !currentState?.synced.settings.groqSttEnabled) {
      void patchSettings({ sttProvider: 'groq', groqSttEnabled: true });
    } else {
      void patchSettings({ sttProvider: stt });
    }
  });
});

groqEnabledChk.addEventListener('change', () => {
  void patchSettings({ groqSttEnabled: groqEnabledChk.checked });
});

groqFallbackChk.addEventListener('change', () => {
  void patchSettings({ groqSttAutoFallback: groqFallbackChk.checked });
});

document.querySelectorAll<HTMLButtonElement>('#sp-slow-row [data-slow]').forEach((btn) => {
  btn.addEventListener('click', () => {
    void patchSettings({ sttSlowThresholdMs: Number(btn.dataset.slow) });
  });
});

singlePassChk.addEventListener('change', () => {
  void patchSettings({ singlePassGeminiAudio: singlePassChk.checked });
});

document.querySelectorAll<HTMLButtonElement>('#sp-pace-seg .sp-seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    void patchSettings({ speechPacePreset: btn.dataset.pace as SpeechPacePreset });
  });
});

document.querySelectorAll<HTMLButtonElement>('#sp-noise-seg .sp-seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    void patchSettings({ noiseSensitivity: btn.dataset.noise as NoiseSensitivity });
  });
});

ttsEnabledChk.addEventListener('change', () => {
  void patchSettings({ enableTts: ttsEnabledChk.checked });
});

hotwordsInput.addEventListener('input', () => {
  hotwordsDirty = true;
});

saveHotwordsBtn.addEventListener('click', async () => {
  hotwordsDirty = false;
  await patchSettings({ sessionHotwords: hotwordsInput.value });
  saveHotwordsBtn.textContent = '✓ Đã áp dụng';
  setTimeout(() => {
    saveHotwordsBtn.textContent = 'Áp dụng ngay';
  }, 1500);
});

// Connection & Overlay settings
serverUrlInput.addEventListener('input', () => {
  serverUrlDirty = true;
});

saveServerBtn.addEventListener('click', async () => {
  const raw = serverUrlInput.value.trim();
  serverMsgEl.textContent = 'Đang kiểm tra kết nối...';

  if (raw) {
    const pattern = buildOriginPermissionPattern(raw);
    if (!pattern) {
      serverMsgEl.textContent = 'Địa chỉ Máy chủ không hợp lệ (VD: https://translate.benhviennhi.org.vn).';
      return;
    }
    try {
      const granted = await chrome.permissions.request({ origins: [pattern] });
      if (!granted) {
        serverMsgEl.textContent = 'Bạn chưa cấp quyền kết nối cho địa chỉ máy chủ này.';
        return;
      }
    } catch {
      // Continue if permission already statically covered
    }
  }

  const res = (await chrome.runtime.sendMessage({
    type: 'NCH_SET_CUSTOM_SERVER',
    payload: { serverUrl: raw },
  })) as { ok: boolean; error?: string; state?: StatePayload };

  serverUrlDirty = false;
  if (res?.state) render(res.state);
  serverMsgEl.textContent = res?.ok
    ? raw
      ? '✓ Đã kết nối & đồng bộ với Máy chủ nội bộ!'
      : '✓ Đã chuyển về bản Web GitHub Pages.'
    : `⚠ ${res?.error || 'Không kết nối được máy chủ.'}`;
});

resetGhPagesBtn.addEventListener('click', async () => {
  serverUrlInput.value = '';
  serverUrlDirty = false;
  const res = (await chrome.runtime.sendMessage({
    type: 'NCH_SET_CUSTOM_SERVER',
    payload: { serverUrl: '' },
  })) as { ok: boolean; state?: StatePayload };
  if (res?.state) render(res.state);
  serverMsgEl.textContent = '✓ Đã chuyển về bản Web GitHub Pages mặc định.';
});

optOverlayChk.addEventListener('change', () => {
  void patchOverlay({ enabled: optOverlayChk.checked });
});

optBilingualChk.addEventListener('change', () => {
  void patchOverlay({ bilingual: optBilingualChk.checked });
});

optSelectionPillChk.addEventListener('change', () => {
  void patchOverlay({ selectionButtonEnabled: optSelectionPillChk.checked });
});

optPassthroughChk.addEventListener('change', () => {
  void patchOverlay({ passthroughTabAudio: optPassthroughChk.checked });
});

resetPosBtn.addEventListener('click', () => {
  void patchOverlay({ offsetX: 0, offsetY: 0, collapsed: false });
});

const openWeb = () => {
  const url = currentState?.synced.webUrl || DEFAULT_WEB_APP_URL;
  void chrome.tabs.create({ url });
};

openWebBtn.addEventListener('click', openWeb);
openWebSettingsBtn.addEventListener('click', openWeb);

syncBtn.addEventListener('click', async () => {
  syncBtn.textContent = '...';
  await chrome.runtime.sendMessage({ type: 'NCH_TRIGGER_WEB_SYNC' });
  await refreshState();
  syncBtn.textContent = '✓';
  setTimeout(() => {
    syncBtn.textContent = '↻';
  }, 1300);
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'NCH_STATE_BROADCAST' && message.payload) {
    render(message.payload as StatePayload);
  }
});

void refreshState();
