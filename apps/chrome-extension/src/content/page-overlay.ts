import {
  LANGUAGES,
  type LanguageCode,
  type MatchedGlossaryTerm,
} from '@nch/shared';
import {
  DEFAULT_OVERLAY_PREFS,
  OVERLAY_FONT_MAX,
  OVERLAY_FONT_MIN,
  sanitizeOverlayPreferences,
  type OverlayPreferences,
  type QuickTranslateResult,
  type SubtitleItem,
} from '../shared/protocol';

/**
 * Isolated Shadow DOM Page Overlay (`page-overlay.ts`):
 * 1. Floating Subtitle Overlay at the bottom of any webpage (YouTube, Meet, Zoom Web, MS Teams...):
 *    - Drag-and-drop positioning (persisted in chrome.storage.local).
 *    - Quick controls: show/hide/collapse, font size A-/A+, Bilingual vs Translation-only, Open Side Panel, Stop.
 *    - Medical glossary term highlighting with inline hover Vietnamese definitions.
 * 2. Quick Text Selection Translate:
 *    - Shows a compact floating translate pill near highlighted foreign text (skips password/input fields).
 *    - Also displays instant results when triggered via right-click Context Menu "Dịch bằng NCH-AgentTranslate".
 *    - Renders medical translation card with matched terms, language swap, Copy, and TTS read-aloud.
 */

interface OverlayCaptureView {
  active: boolean;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  statusText: string;
  activeModelBadge: string;
  speaking: boolean;
  segments: SubtitleItem[];
  partial: { sourceText: string; translatedText: string } | null;
  error: string | null;
}

const HOST_ID = 'nch-agent-translate-shadow-host';

// Prevent double initialization if dynamically injected via chrome.scripting.executeScript
const winGuard = window as unknown as { __NCH_OVERLAY_INITIALIZED__?: boolean };
if (!winGuard.__NCH_OVERLAY_INITIALIZED__) {
  winGuard.__NCH_OVERLAY_INITIALIZED__ = true;

  let overlayPrefs: OverlayPreferences = { ...DEFAULT_OVERLAY_PREFS };
  let captureView: OverlayCaptureView = {
    active: false,
    sourceLang: 'en',
    targetLang: 'vi',
    statusText: '',
    activeModelBadge: '',
    speaking: false,
    segments: [],
    partial: null,
    error: null,
  };

  let shadowRoot: ShadowRoot | null = null;
  let subtitleBox: HTMLDivElement | null = null;
  let selectionPill: HTMLButtonElement | null = null;
  let selectionCard: HTMLDivElement | null = null;
  let currentSelectedText = '';
  let lastSelectionRect: { left: number; top: number; bottom: number } | null = null;
  let lastCardResult: QuickTranslateResult | null = null;

  function escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function highlightMedicalHtml(text: string, terms: MatchedGlossaryTerm[]): string {
    const safeText = escapeHtml(text);
    if (!terms || terms.length === 0) return safeText;
    const phrases = Array.from(
      new Set(
        terms
          .flatMap((t) => [t.vietnameseTerm, t.sourceTerm, t.abbreviation || ''])
          .map((s) => s.trim())
          .filter((s) => s.length >= 2)
      )
    ).sort((a, b) => b.length - a.length);
    if (phrases.length === 0) return safeText;

    const map = new Map<string, MatchedGlossaryTerm>();
    for (const t of terms) {
      map.set(t.vietnameseTerm.toLowerCase(), t);
      map.set(t.sourceTerm.toLowerCase(), t);
      if (t.abbreviation) map.set(t.abbreviation.toLowerCase(), t);
    }

    const escapedPattern = phrases
      .slice(0, 20)
      .map((p) => escapeHtml(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');
    if (!escapedPattern) return safeText;

    const re = new RegExp(`(${escapedPattern})`, 'gi');
    return safeText.replace(re, (match) => {
      const hit = map.get(match.toLowerCase());
      const tip = hit
        ? `${hit.sourceTerm} → ${hit.vietnameseTerm}${hit.notes ? ` (${hit.notes})` : ''}`
        : match;
      return `<mark class="nch-term" title="${escapeHtml(tip)}">${match}</mark>`;
    });
  }

  function ensureShadowRoot(): ShadowRoot {
    if (shadowRoot && document.getElementById(HOST_ID)) return shadowRoot;
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      host.style.position = 'fixed';
      host.style.inset = '0';
      host.style.pointerEvents = 'none';
      host.style.zIndex = '2147483646';
      (document.body || document.documentElement).appendChild(host);
    }
    shadowRoot = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadowRoot.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
        }
        * { box-sizing: border-box; }
        .nch-sub-box {
          position: fixed;
          left: 50%;
          bottom: 24px;
          transform: translateX(-50%);
          width: min(860px, calc(100vw - 32px));
          color: #f8fafc;
          border-radius: 14px;
          border: 1px solid rgba(148, 163, 184, 0.28);
          box-shadow: 0 14px 36px rgba(2, 6, 23, 0.55);
          backdrop-filter: blur(10px);
          pointer-events: auto;
          user-select: none;
          overflow: hidden;
          transition: opacity 0.15s ease;
        }
        .nch-sub-box--hidden { display: none; }
        .nch-sub-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 10px;
          background: rgba(15, 23, 42, 0.55);
          border-bottom: 1px solid rgba(148, 163, 184, 0.18);
          cursor: grab;
          font-size: 11.5px;
          color: #cbd5e1;
        }
        .nch-sub-bar:active { cursor: grabbing; }
        .nch-sub-brand {
          display: flex;
          align-items: center;
          gap: 7px;
          min-width: 0;
        }
        .nch-live-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #10b981;
          box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.25);
          flex-shrink: 0;
        }
        .nch-live-dot--speaking {
          background: #22d3ee;
          box-shadow: 0 0 0 4px rgba(34, 211, 238, 0.35);
        }
        .nch-badge {
          background: rgba(20, 184, 166, 0.22);
          color: #5eead4;
          border: 1px solid rgba(45, 212, 191, 0.35);
          padding: 1px 6px;
          border-radius: 999px;
          font-size: 10.5px;
          font-weight: 600;
          white-space: nowrap;
        }
        .nch-sub-controls {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }
        .nch-btn {
          background: rgba(30, 41, 59, 0.85);
          color: #e2e8f0;
          border: 1px solid rgba(148, 163, 184, 0.28);
          border-radius: 6px;
          padding: 2px 7px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          line-height: 1.5;
        }
        .nch-btn:hover { background: rgba(51, 65, 85, 0.95); color: #fff; }
        .nch-btn--active {
          background: #0f766e;
          border-color: #14b8a6;
          color: #fff;
        }
        .nch-btn--danger {
          background: rgba(185, 28, 28, 0.78);
          border-color: rgba(248, 113, 113, 0.45);
          color: #fff;
        }
        .nch-sub-body {
          padding: 10px 14px 12px;
          user-select: text;
          max-height: 220px;
          overflow-y: auto;
        }
        .nch-sub-line { margin-bottom: 6px; }
        .nch-sub-line:last-child { margin-bottom: 0; }
        .nch-src {
          color: #cbd5e1;
          font-size: 0.74em;
          line-height: 1.38;
          margin-bottom: 2px;
        }
        .nch-dst {
          color: #ffffff;
          font-weight: 650;
          line-height: 1.42;
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55);
        }
        .nch-dst--partial { color: #fde68a; opacity: 0.95; }
        .nch-sub-error {
          color: #fca5a5;
          font-size: 12.5px;
          margin-top: 6px;
        }
        .nch-sub-empty {
          color: #94a3b8;
          font-size: 13.5px;
          text-align: center;
          padding: 6px 0;
        }
        .nch-term {
          background: rgba(20, 184, 166, 0.28);
          color: #99f6e4;
          padding: 0 3px;
          border-radius: 4px;
          border-bottom: 1px dashed #2dd4bf;
          cursor: help;
        }
        .nch-terms-strip {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
          margin-top: 6px;
          padding-top: 6px;
          border-top: 1px solid rgba(148, 163, 184, 0.16);
        }
        .nch-term-chip {
          font-size: 11px;
          background: rgba(15, 118, 110, 0.35);
          border: 1px solid rgba(45, 212, 191, 0.35);
          color: #ccfbf1;
          padding: 2px 7px;
          border-radius: 999px;
        }

        /* Quick Selection Floating Pill */
        .nch-sel-pill {
          position: fixed;
          display: none;
          align-items: center;
          gap: 5px;
          background: linear-gradient(135deg, #0f766e, #0d9488);
          color: #ffffff;
          border: 1px solid rgba(255, 255, 255, 0.25);
          border-radius: 999px;
          padding: 5px 11px;
          font-size: 12px;
          font-weight: 650;
          box-shadow: 0 8px 20px rgba(15, 23, 42, 0.35);
          cursor: pointer;
          pointer-events: auto;
          z-index: 2147483647;
        }
        .nch-sel-pill:hover { filter: brightness(1.08); }

        /* Quick Selection Translation Card */
        .nch-sel-card {
          position: fixed;
          display: none;
          width: min(440px, calc(100vw - 24px));
          background: #ffffff;
          color: #0f172a;
          border-radius: 14px;
          border: 1px solid #cbd5e1;
          box-shadow: 0 18px 42px rgba(15, 23, 42, 0.28);
          pointer-events: auto;
          overflow: hidden;
          font-size: 13.5px;
          z-index: 2147483647;
        }
        .nch-sel-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 9px 12px;
          background: linear-gradient(135deg, #0f766e, #115e59);
          color: #ffffff;
          font-size: 12px;
          font-weight: 650;
        }
        .nch-sel-body {
          padding: 12px 14px;
          max-height: 320px;
          overflow-y: auto;
          line-height: 1.5;
        }
        .nch-sel-src {
          font-size: 12px;
          color: #475569;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          padding: 7px 9px;
          margin-bottom: 9px;
          max-height: 76px;
          overflow-y: auto;
        }
        .nch-sel-dst {
          font-size: 14.5px;
          font-weight: 600;
          color: #0f172a;
          white-space: pre-wrap;
        }
        .nch-sel-dst .nch-term {
          background: #ccfbf1;
          color: #115e59;
          border-bottom: 1px dashed #0d9488;
        }
        .nch-sel-err {
          color: #b91c1c;
          background: #fef2f2;
          border: 1px solid #fecaca;
          border-radius: 8px;
          padding: 8px 10px;
          font-size: 12.5px;
        }
        .nch-sel-terms {
          margin-top: 9px;
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
        }
        .nch-sel-term-chip {
          font-size: 11.5px;
          background: #f0fdfa;
          border: 1px solid #99f6e4;
          color: #115e59;
          padding: 2px 7px;
          border-radius: 999px;
        }
        .nch-sel-foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 8px 12px;
          background: #f8fafc;
          border-top: 1px solid #e2e8f0;
          font-size: 11.5px;
          color: #64748b;
        }
        .nch-sel-btn {
          background: #ffffff;
          color: #0f172a;
          border: 1px solid #cbd5e1;
          border-radius: 7px;
          padding: 4px 9px;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .nch-sel-btn:hover { background: #f1f5f9; }
        .nch-sel-btn--close {
          background: rgba(255, 255, 255, 0.16);
          color: #fff;
          border: 1px solid rgba(255, 255, 255, 0.28);
        }
        .nch-sel-btn--close:hover { background: rgba(255, 255, 255, 0.28); }
      </style>
      <div class="nch-sub-box nch-sub-box--hidden" id="nch-sub-box"></div>
      <button type="button" class="nch-sel-pill" id="nch-sel-pill">✨ Dịch Y khoa NCH</button>
      <div class="nch-sel-card" id="nch-sel-card"></div>
    `;

    subtitleBox = shadowRoot.getElementById('nch-sub-box') as HTMLDivElement;
    selectionPill = shadowRoot.getElementById('nch-sel-pill') as HTMLButtonElement;
    selectionCard = shadowRoot.getElementById('nch-sel-card') as HTMLDivElement;

    selectionPill.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    selectionPill.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = currentSelectedText.trim();
      hideSelectionPill();
      if (!text) return;
      void requestSelectionTranslation(text);
    });

    return shadowRoot;
  }

  function persistOverlayPatch(patch: Partial<OverlayPreferences>): void {
    overlayPrefs = sanitizeOverlayPreferences({ ...overlayPrefs, ...patch });
    renderSubtitleOverlay();
    chrome.runtime
      .sendMessage({ type: 'NCH_UPDATE_OVERLAY_PREFS', payload: patch })
      .catch(() => undefined);
  }

  function applySubtitleBoxPosition(): void {
    if (!subtitleBox) return;
    subtitleBox.style.background = `rgba(15, 23, 42, ${overlayPrefs.opacity})`;
    subtitleBox.style.transform = `translate(calc(-50% + ${overlayPrefs.offsetX}px), ${overlayPrefs.offsetY}px)`;
  }

  function attachDragHandler(handle: HTMLElement): void {
    handle.addEventListener('mousedown', (startEvt: MouseEvent) => {
      if ((startEvt.target as HTMLElement).closest('button')) return;
      startEvt.preventDefault();
      const originX = startEvt.clientX;
      const originY = startEvt.clientY;
      const startOffX = overlayPrefs.offsetX;
      const startOffY = overlayPrefs.offsetY;

      const onMove = (moveEvt: MouseEvent) => {
        overlayPrefs.offsetX = Math.max(-1200, Math.min(1200, startOffX + (moveEvt.clientX - originX)));
        overlayPrefs.offsetY = Math.max(-800, Math.min(800, startOffY + (moveEvt.clientY - originY)));
        applySubtitleBoxPosition();
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        persistOverlayPatch({ offsetX: overlayPrefs.offsetX, offsetY: overlayPrefs.offsetY });
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  function renderSubtitleOverlay(): void {
    ensureShadowRoot();
    if (!subtitleBox) return;

    const shouldShow = captureView.active && overlayPrefs.enabled;
    if (!shouldShow) {
      subtitleBox.classList.add('nch-sub-box--hidden');
      return;
    }

    subtitleBox.classList.remove('nch-sub-box--hidden');
    applySubtitleBoxPosition();

    const latestSegments = captureView.segments.slice(-2);
    const latestTerms = latestSegments[latestSegments.length - 1]?.matchedTerms ?? [];
    const langPair = `${LANGUAGES[captureView.sourceLang]?.shortCode || 'EN'} → ${LANGUAGES[captureView.targetLang]?.shortCode || 'VI'}`;

    const linesHtml =
      latestSegments.length === 0 && !captureView.partial
        ? `<div class="nch-sub-empty">${escapeHtml(captureView.statusText || 'Đang lắng nghe âm thanh Tab...')}</div>`
        : [
            ...latestSegments.map(
              (seg) => `
              <div class="nch-sub-line">
                ${overlayPrefs.bilingual && seg.sourceText ? `<div class="nch-src">${escapeHtml(seg.sourceText)}</div>` : ''}
                <div class="nch-dst">${highlightMedicalHtml(seg.translatedText, seg.matchedTerms)}</div>
              </div>`
            ),
            captureView.partial
              ? `<div class="nch-sub-line">
                  ${overlayPrefs.bilingual && captureView.partial.sourceText ? `<div class="nch-src">${escapeHtml(captureView.partial.sourceText)}</div>` : ''}
                  <div class="nch-dst nch-dst--partial">${escapeHtml(captureView.partial.translatedText || '...')}</div>
                </div>`
              : '',
          ].join('');

    const termsHtml =
      !overlayPrefs.collapsed && latestTerms.length > 0
        ? `<div class="nch-terms-strip">${latestTerms
            .slice(0, 5)
            .map(
              (t) =>
                `<span class="nch-term-chip" title="${escapeHtml(t.notes || '')}"><b>${escapeHtml(t.sourceTerm)}</b>: ${escapeHtml(t.vietnameseTerm)}</span>`
            )
            .join('')}</div>`
        : '';

    const errorHtml =
      !overlayPrefs.collapsed && captureView.error
        ? `<div class="nch-sub-error">⚠ ${escapeHtml(captureView.error)}</div>`
        : '';

    subtitleBox.innerHTML = `
      <div class="nch-sub-bar" id="nch-sub-drag" title="Giữ chuột kéo để di chuyển khung phụ đề">
        <div class="nch-sub-brand">
          <span class="nch-live-dot ${captureView.speaking ? 'nch-live-dot--speaking' : ''}"></span>
          <strong>NCH Phụ đề</strong>
          <span class="nch-badge">${escapeHtml(langPair)}</span>
          ${captureView.activeModelBadge ? `<span class="nch-badge">${escapeHtml(captureView.activeModelBadge)}</span>` : ''}
        </div>
        <div class="nch-sub-controls">
          <button type="button" class="nch-btn ${overlayPrefs.bilingual ? 'nch-btn--active' : ''}" data-act="bilingual" title="Chuyển Song ngữ / Chỉ bản dịch">${overlayPrefs.bilingual ? 'Song ngữ' : 'Chỉ dịch'}</button>
          <button type="button" class="nch-btn" data-act="font-down" title="Giảm cỡ chữ">A-</button>
          <button type="button" class="nch-btn" data-act="font-up" title="Tăng cỡ chữ">A+</button>
          <button type="button" class="nch-btn" data-act="collapse" title="Thu gọn / Mở rộng">${overlayPrefs.collapsed ? 'Mở' : 'Gọn'}</button>
          <button type="button" class="nch-btn" data-act="hide" title="Ẩn lớp phụ đề (vẫn dịch ở Thanh bên)">Ẩn</button>
          <button type="button" class="nch-btn nch-btn--danger" data-act="stop" title="Dừng dịch âm thanh Tab">Dừng</button>
        </div>
      </div>
      ${
        overlayPrefs.collapsed
          ? ''
          : `<div class="nch-sub-body" style="font-size:${overlayPrefs.fontSizePx}px">${linesHtml}${termsHtml}${errorHtml}</div>`
      }
    `;

    const dragHandle = subtitleBox.querySelector('#nch-sub-drag') as HTMLElement | null;
    if (dragHandle) attachDragHandler(dragHandle);

    subtitleBox.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = (btn as HTMLElement).dataset.act;
        if (act === 'bilingual') {
          persistOverlayPatch({ bilingual: !overlayPrefs.bilingual });
        } else if (act === 'font-down') {
          persistOverlayPatch({ fontSizePx: Math.max(OVERLAY_FONT_MIN, overlayPrefs.fontSizePx - 2) });
        } else if (act === 'font-up') {
          persistOverlayPatch({ fontSizePx: Math.min(OVERLAY_FONT_MAX, overlayPrefs.fontSizePx + 2) });
        } else if (act === 'collapse') {
          persistOverlayPatch({ collapsed: !overlayPrefs.collapsed });
        } else if (act === 'hide') {
          persistOverlayPatch({ enabled: false });
        } else if (act === 'stop') {
          chrome.runtime.sendMessage({ type: 'NCH_STOP_TAB_CAPTURE' }).catch(() => undefined);
        }
      });
    });
  }

  function hideSelectionPill(): void {
    if (selectionPill) selectionPill.style.display = 'none';
  }

  function hideSelectionCard(): void {
    if (selectionCard) selectionCard.style.display = 'none';
  }

  function placeFloatingElement(el: HTMLElement, widthHint: number, heightHint: number): void {
    const rect = lastSelectionRect ?? {
      left: Math.round(window.innerWidth / 2 - widthHint / 2),
      top: 100,
      bottom: 120,
    };
    const left = Math.max(12, Math.min(window.innerWidth - widthHint - 12, rect.left));
    let top = rect.bottom + 10;
    if (top + heightHint > window.innerHeight - 12) {
      top = Math.max(12, rect.top - heightHint - 10);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function showSelectionCardLoading(sourceText: string, sourceLang?: LanguageCode, targetLang?: LanguageCode): void {
    ensureShadowRoot();
    if (!selectionCard) return;
    const langLabel =
      sourceLang && targetLang
        ? `${LANGUAGES[sourceLang]?.shortCode || sourceLang.toUpperCase()} → ${LANGUAGES[targetLang]?.shortCode || targetLang.toUpperCase()}`
        : 'Tự động → VI';
    selectionCard.innerHTML = `
      <div class="nch-sel-head">
        <span>✨ NCH-AgentTranslate Y khoa · ${escapeHtml(langLabel)}</span>
        <button type="button" class="nch-sel-btn nch-sel-btn--close" data-sel-act="close">Đóng</button>
      </div>
      <div class="nch-sel-body">
        <div class="nch-sel-src">${escapeHtml(sourceText.slice(0, 600))}</div>
        <div style="color:#0f766e;font-weight:600">Đang dịch theo Từ điển Y khoa...</div>
      </div>
    `;
    selectionCard.style.display = 'block';
    placeFloatingElement(selectionCard, 440, 220);
    selectionCard.querySelector('[data-sel-act="close"]')?.addEventListener('click', hideSelectionCard);
  }

  function showSelectionCardResult(res: QuickTranslateResult): void {
    ensureShadowRoot();
    if (!selectionCard) return;
    lastCardResult = res;
    const langLabel = `${LANGUAGES[res.sourceLang]?.shortCode || 'EN'} → ${LANGUAGES[res.targetLang]?.shortCode || 'VI'}`;
    const terms = res.matchedTerms ?? [];

    selectionCard.innerHTML = `
      <div class="nch-sel-head">
        <span>✨ NCH-AgentTranslate · ${escapeHtml(langLabel)}</span>
        <div style="display:flex;gap:5px;align-items:center">
          <button type="button" class="nch-sel-btn nch-sel-btn--close" data-sel-act="swap" title="Đảo chiều ngôn ngữ dịch lại">⇄ Đảo</button>
          <button type="button" class="nch-sel-btn nch-sel-btn--close" data-sel-act="close">✕</button>
        </div>
      </div>
      <div class="nch-sel-body">
        <div class="nch-sel-src">${escapeHtml(res.sourceText.slice(0, 600))}</div>
        ${
          res.ok && res.translatedText
            ? `<div class="nch-sel-dst">${highlightMedicalHtml(res.translatedText, terms)}</div>`
            : `<div class="nch-sel-err">⚠ ${escapeHtml(res.error || 'Không thể dịch đoạn văn bản này.')}</div>`
        }
        ${
          terms.length > 0
            ? `<div class="nch-sel-terms">${terms
                .slice(0, 6)
                .map(
                  (t) =>
                    `<span class="nch-sel-term-chip" title="${escapeHtml(t.notes || '')}"><b>${escapeHtml(t.sourceTerm)}</b> → ${escapeHtml(t.vietnameseTerm)}</span>`
                )
                .join('')}</div>`
            : ''
        }
      </div>
      <div class="nch-sel-foot">
        <span>${res.providerBadge ? escapeHtml(res.providerBadge) : 'Từ điển Y khoa NCH'}${res.latencyMs ? ` · ${res.latencyMs}ms` : ''}</span>
        <div style="display:flex;gap:6px">
          ${
            res.ok && res.translatedText
              ? `<button type="button" class="nch-sel-btn" data-sel-act="speak">🔊 Đọc</button>
                 <button type="button" class="nch-sel-btn" data-sel-act="copy">📋 Chép</button>`
              : ''
          }
        </div>
      </div>
    `;

    selectionCard.style.display = 'block';
    placeFloatingElement(selectionCard, 440, 260);

    selectionCard.querySelector('[data-sel-act="close"]')?.addEventListener('click', hideSelectionCard);
    selectionCard.querySelector('[data-sel-act="copy"]')?.addEventListener('click', (e) => {
      if (!res.translatedText) return;
      void navigator.clipboard?.writeText(res.translatedText);
      const b = e.currentTarget as HTMLButtonElement;
      b.textContent = '✓ Đã chép';
      setTimeout(() => {
        b.textContent = '📋 Chép';
      }, 1400);
    });
    selectionCard.querySelector('[data-sel-act="speak"]')?.addEventListener('click', () => {
      if (!res.translatedText || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(res.translatedText);
      u.lang = LANGUAGES[res.targetLang]?.bcp47 || 'vi-VN';
      window.speechSynthesis.speak(u);
    });
    selectionCard.querySelector('[data-sel-act="swap"]')?.addEventListener('click', () => {
      if (!lastCardResult) return;
      void requestSelectionTranslation(
        lastCardResult.sourceText,
        lastCardResult.targetLang,
        lastCardResult.sourceLang
      );
    });
  }

  async function requestSelectionTranslation(
    text: string,
    sourceLang?: LanguageCode,
    targetLang?: LanguageCode
  ): Promise<void> {
    showSelectionCardLoading(text, sourceLang, targetLang);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'NCH_TRANSLATE_SELECTION',
        payload: { text, sourceLang, targetLang },
      })) as QuickTranslateResult;
      showSelectionCardResult(res);
    } catch (err) {
      showSelectionCardResult({
        ok: false,
        sourceText: text,
        sourceLang: sourceLang ?? 'en',
        targetLang: targetLang ?? 'vi',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function isEditableOrSensitiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    const tag = target.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if ((target as HTMLElement).isContentEditable) return true;
    if (target.closest('input, textarea, [contenteditable="true"], [type="password"]')) return true;
    return false;
  }

  // Listen for text selection on webpage to display compact floating translate pill
  document.addEventListener('mouseup', (evt: MouseEvent) => {
    const path = evt.composedPath();
    if (path.some((node) => (node as HTMLElement)?.id === HOST_ID)) return;

    if (!overlayPrefs.selectionButtonEnabled || isEditableOrSensitiveTarget(evt.target)) {
      hideSelectionPill();
      return;
    }

    window.setTimeout(() => {
      const sel = window.getSelection();
      const text = sel?.toString().trim() ?? '';
      if (!text || text.length < 2 || text.length > 2500) {
        hideSelectionPill();
        return;
      }
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const rect = range?.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideSelectionPill();
        return;
      }

      currentSelectedText = text;
      lastSelectionRect = {
        left: rect.left,
        top: rect.top,
        bottom: rect.bottom,
      };
      ensureShadowRoot();
      if (selectionPill) {
        selectionPill.style.display = 'inline-flex';
        placeFloatingElement(selectionPill, 150, 34);
      }
    }, 30);
  });

  document.addEventListener('mousedown', (evt: MouseEvent) => {
    const path = evt.composedPath();
    if (path.some((node) => (node as HTMLElement)?.id === HOST_ID)) return;
    hideSelectionPill();
    hideSelectionCard();
  });

  document.addEventListener('keydown', (evt: KeyboardEvent) => {
    if (evt.key === 'Escape') {
      hideSelectionPill();
      hideSelectionCard();
    }
  });

  // Listen for live subtitle pushes & context-menu quick translate messages from Background Service Worker
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;

    if (message.type === 'NCH_OVERLAY_PING') {
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'NCH_OVERLAY_PREFS_UPDATE' && message.payload) {
      overlayPrefs = sanitizeOverlayPreferences(message.payload as Partial<OverlayPreferences>);
      renderSubtitleOverlay();
      return;
    }

    if (message.type === 'NCH_OVERLAY_STATE' && message.payload) {
      const p = message.payload as {
        overlayPrefs?: Partial<OverlayPreferences>;
        capture?: OverlayCaptureView;
      };
      if (p.overlayPrefs) overlayPrefs = sanitizeOverlayPreferences(p.overlayPrefs);
      if (p.capture) captureView = p.capture;
      renderSubtitleOverlay();
      return;
    }

    if (message.type === 'NCH_SELECTION_TRANSLATE_START' && message.payload) {
      hideSelectionPill();
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          lastSelectionRect = { left: rect.left, top: rect.top, bottom: rect.bottom };
        }
      }
      const p = message.payload as {
        sourceText: string;
        sourceLang?: LanguageCode;
        targetLang?: LanguageCode;
      };
      showSelectionCardLoading(p.sourceText, p.sourceLang, p.targetLang);
      return;
    }

    if (message.type === 'NCH_SELECTION_TRANSLATE_RESULT' && message.payload) {
      showSelectionCardResult(message.payload as QuickTranslateResult);
    }
  });

  // Hydrate initial preferences & active tab capture state
  chrome.runtime.sendMessage({ type: 'NCH_GET_OVERLAY_INIT' }, (res) => {
    if (chrome.runtime.lastError || !res) return;
    if (res.overlayPrefs) overlayPrefs = sanitizeOverlayPreferences(res.overlayPrefs);
    if (res.capture) captureView = res.capture;
    renderSubtitleOverlay();
  });
}
