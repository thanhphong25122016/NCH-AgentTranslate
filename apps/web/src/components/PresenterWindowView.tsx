import React, { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_DISPLAY_PREFERENCES,
  normalizeDisplayPreferences,
  type DisplayPreferences,
} from '@nch/shared';
import {
  subscribePresenterState,
  type PresenterSyncState,
} from '../lib/presenterSync';
import { LedProjectionOverlay } from './LedProjectionOverlay';

export const PresenterWindowView: React.FC = () => {
  const [synced, setSynced] = useState<PresenterSyncState | null>(null);
  const [localDisplayPrefs, setLocalDisplayPrefs] = useState<DisplayPreferences>(
    DEFAULT_DISPLAY_PREFERENCES
  );
  const sendPatchRef = useRef<((patch: Partial<DisplayPreferences>) => void) | null>(null);

  useEffect(() => {
    document.title = 'NCH-AgentTranslate · Màn hình chiếu rời (LED / Lower-Third)';
    const sub = subscribePresenterState({
      onState: (state) => {
        setSynced(state);
        setLocalDisplayPrefs(normalizeDisplayPreferences(state.displayPrefs));
      },
    });
    sendPatchRef.current = sub.sendDisplayPatch;
    return () => {
      sendPatchRef.current = null;
      sub.cleanup();
    };
  }, []);

  const handleUpdatePrefs = (patch: Partial<DisplayPreferences>) => {
    setLocalDisplayPrefs((prev) => normalizeDisplayPreferences({ ...prev, ...patch }));
    sendPatchRef.current?.(patch);
  };

  const syncStatusText = synced
    ? synced.isLive
      ? 'Đang đồng bộ trực tiếp'
      : 'Đã kết nối cửa sổ chính'
    : 'Đang chờ cửa sổ điều khiển chính...';

  return (
    <LedProjectionOverlay
      sourceLang={synced?.sourceLang ?? 'en'}
      targetLang={synced?.targetLang ?? 'vi'}
      segments={synced?.segments ?? []}
      partialText={synced?.partialText ?? null}
      roomCode={synced?.roomCode ?? null}
      displayPrefs={localDisplayPrefs}
      onUpdateDisplayPrefs={handleUpdatePrefs}
      isStandaloneWindow
      syncStatusText={syncStatusText}
    />
  );
};
