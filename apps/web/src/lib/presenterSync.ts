import {
  DEFAULT_DISPLAY_PREFERENCES,
  normalizeDisplayPreferences,
  type DisplayPreferences,
  type LanguageCode,
  type TranscriptSegment,
} from '@nch/shared';

export const PRESENTER_CHANNEL_NAME = 'nch-presenter-sync';
export const PRESENTER_STORAGE_KEY = 'nch_presenter_sync_payload_v1';

export interface PresenterSyncState {
  updatedAt: number;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  isLive: boolean;
  roomCode: string | null;
  viewerCount: number;
  segments: TranscriptSegment[];
  partialText: { sourceText: string; translatedText: string } | null;
  displayPrefs: DisplayPreferences;
}

type PresenterChannelMessage =
  | { type: 'state'; payload: PresenterSyncState }
  | { type: 'request_sync' }
  | { type: 'display_prefs_patch'; patch: Partial<DisplayPreferences> };

function safeReadSnapshot(): PresenterSyncState | null {
  try {
    const raw = localStorage.getItem(PRESENTER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PresenterSyncState>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      sourceLang: parsed.sourceLang ?? 'en',
      targetLang: parsed.targetLang ?? 'vi',
      isLive: Boolean(parsed.isLive),
      roomCode: parsed.roomCode ?? null,
      viewerCount: typeof parsed.viewerCount === 'number' ? parsed.viewerCount : 0,
      segments: Array.isArray(parsed.segments) ? parsed.segments : [],
      partialText: parsed.partialText ?? null,
      displayPrefs: normalizeDisplayPreferences(parsed.displayPrefs ?? DEFAULT_DISPLAY_PREFERENCES),
    };
  } catch {
    return null;
  }
}

export function publishPresenterState(
  state: PresenterSyncState,
  channel?: BroadcastChannel | null
): void {
  const compact: PresenterSyncState = {
    ...state,
    segments: state.segments.slice(-15),
    updatedAt: Date.now(),
  };

  try {
    localStorage.setItem(PRESENTER_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota / private mode issues
  }

  try {
    if (channel) {
      channel.postMessage({ type: 'state', payload: compact } satisfies PresenterChannelMessage);
    } else if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel(PRESENTER_CHANNEL_NAME);
      bc.postMessage({ type: 'state', payload: compact } satisfies PresenterChannelMessage);
      bc.close();
    }
  } catch {
    // Ignore BroadcastChannel unavailability
  }
}

/**
 * Listens on the main Cabin window for newly opened Presenter windows requesting state
 * or sending display-preference adjustments back from the second screen.
 */
export function attachPresenterHostChannel(params: {
  getLatestState: () => PresenterSyncState;
  onRemoteDisplayPrefsPatch?: (patch: Partial<DisplayPreferences>) => void;
}): { channel: BroadcastChannel | null; cleanup: () => void } {
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(PRESENTER_CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent<PresenterChannelMessage>) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'request_sync') {
          publishPresenterState(params.getLatestState(), channel);
        } else if (msg.type === 'display_prefs_patch' && msg.patch) {
          params.onRemoteDisplayPrefsPatch?.(msg.patch);
        }
      };
    } catch {
      channel = null;
    }
  }

  return {
    channel,
    cleanup: () => {
      try {
        channel?.close();
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Subscribes a detached Dual-Screen Presenter window to live state updates
 * via BroadcastChannel with automatic localStorage storage-event fallback.
 */
export function subscribePresenterState(params: {
  onState: (state: PresenterSyncState) => void;
}): {
  sendDisplayPatch: (patch: Partial<DisplayPreferences>) => void;
  cleanup: () => void;
} {
  const initial = safeReadSnapshot();
  if (initial) {
    params.onState(initial);
  }

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(PRESENTER_CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent<PresenterChannelMessage>) => {
        const msg = event.data;
        if (msg?.type === 'state' && msg.payload) {
          params.onState({
            ...msg.payload,
            displayPrefs: normalizeDisplayPreferences(msg.payload.displayPrefs),
          });
        }
      };
      channel.postMessage({ type: 'request_sync' } satisfies PresenterChannelMessage);
    } catch {
      channel = null;
    }
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== PRESENTER_STORAGE_KEY) return;
    const next = safeReadSnapshot();
    if (next) params.onState(next);
  };
  window.addEventListener('storage', onStorage);

  return {
    sendDisplayPatch(patch: Partial<DisplayPreferences>) {
      try {
        channel?.postMessage({
          type: 'display_prefs_patch',
          patch,
        } satisfies PresenterChannelMessage);
      } catch {
        // ignore
      }
    },
    cleanup() {
      window.removeEventListener('storage', onStorage);
      try {
        channel?.close();
      } catch {
        // ignore
      }
    },
  };
}

export function buildPresenterWindowUrl(): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('room');
  url.searchParams.set('presenter', '1');
  url.hash = '';
  return url.toString();
}

export function openPresenterWindow(): Window | null {
  const url = buildPresenterWindowUrl();
  return window.open(
    url,
    'nch-agent-translate-presenter',
    'popup=yes,width=1280,height=720,menubar=no,toolbar=no,location=no,status=no'
  );
}
