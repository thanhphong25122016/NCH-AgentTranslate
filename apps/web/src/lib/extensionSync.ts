import type {
  AIProviderId,
  ApiFormat,
  ApiKeyScope,
  AppSettings,
  GlossaryTerm,
  NoiseSensitivity,
  SpeechPacePreset,
  SttProviderId,
  TranslationQualityMode,
  UserAccount,
} from '@nch/shared';
import { NCH_EXT_BRIDGE_CHANNEL, isExtensionBridgeDetected } from './nativeHttp';

export interface SyncedRuntimeKeyEntry {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  liveModel?: string;
  sttModel?: string;
  baseUrl?: string;
  apiFormat?: ApiFormat;
  keyId?: string;
  keyScope?: ApiKeyScope;
  keyLabel?: string;
}

export interface WebToExtensionSyncSnapshot {
  syncedAt: number;
  webOrigin: string;
  webUrl: string;
  runtimeMode: 'standalone' | 'server';
  serverUrl: string;
  authToken: string;
  user: UserAccount | null;
  needsAdminSetup: boolean;
  settings: AppSettings;
  glossaryTerms: GlossaryTerm[];
  standaloneKeys?: Partial<Record<AIProviderId, SyncedRuntimeKeyEntry[]>>;
}

export interface ExtensionToWebSettingsPatch {
  sttProvider?: SttProviderId;
  groqSttEnabled?: boolean;
  groqSttAutoFallback?: boolean;
  sttSlowThresholdMs?: number;
  translationQualityMode?: TranslationQualityMode;
  singlePassGeminiAudio?: boolean;
  sessionHotwords?: string;
  speechPacePreset?: SpeechPacePreset;
  silencePauseMs?: number;
  maxUtteranceMs?: number;
  noiseSensitivity?: NoiseSensitivity;
  enableTts?: boolean;
  ttsRate?: number;
}

export function publishWebSyncSnapshot(snapshot: WebToExtensionSyncSnapshot): void {
  if (typeof window === 'undefined' || !isExtensionBridgeDetected()) return;
  try {
    const targetOrigin =
      window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
    window.postMessage(
      {
        channel: NCH_EXT_BRIDGE_CHANNEL,
        direction: 'web-to-ext',
        type: 'WEB_SYNC_PUSH',
        payload: snapshot,
      },
      targetOrigin
    );
  } catch {
    // ignore postMessage errors
  }
}

export function attachExtensionSyncListener(handlers: {
  onBridgeReady?: (version: string) => void;
  onSyncRequested?: () => void;
  onSettingsPatchFromExtension?: (patch: ExtensionToWebSettingsPatch) => void;
}): () => void {
  if (typeof window === 'undefined') return () => undefined;

  const listener = (event: MessageEvent) => {
    if (event.source !== window) return;
    if (window.location.origin !== 'null' && event.origin !== window.location.origin) return;
    const msg = event.data as {
      channel?: string;
      direction?: string;
      type?: string;
      version?: string;
      payload?: ExtensionToWebSettingsPatch;
    } | null;
    if (!msg || msg.channel !== NCH_EXT_BRIDGE_CHANNEL || msg.direction !== 'ext-to-web') return;

    if (msg.type === 'BRIDGE_READY') {
      handlers.onBridgeReady?.(msg.version || '1.8.0');
      handlers.onSyncRequested?.();
      return;
    }

    if (msg.type === 'REQUEST_WEB_SYNC') {
      handlers.onSyncRequested?.();
      return;
    }

    if (msg.type === 'EXT_PATCH_SETTINGS' && msg.payload && typeof msg.payload === 'object') {
      // Security: strictly whitelist safe live runtime/audio preference fields (never API keys/baseUrl)
      const raw = msg.payload;
      const safePatch: ExtensionToWebSettingsPatch = {};
      if (raw.sttProvider !== undefined) safePatch.sttProvider = raw.sttProvider;
      if (typeof raw.groqSttEnabled === 'boolean') safePatch.groqSttEnabled = raw.groqSttEnabled;
      if (typeof raw.groqSttAutoFallback === 'boolean') {
        safePatch.groqSttAutoFallback = raw.groqSttAutoFallback;
      }
      if (typeof raw.sttSlowThresholdMs === 'number') {
        safePatch.sttSlowThresholdMs = raw.sttSlowThresholdMs;
      }
      if (raw.translationQualityMode !== undefined) {
        safePatch.translationQualityMode = raw.translationQualityMode;
      }
      if (typeof raw.singlePassGeminiAudio === 'boolean') {
        safePatch.singlePassGeminiAudio = raw.singlePassGeminiAudio;
      }
      if (typeof raw.sessionHotwords === 'string') {
        safePatch.sessionHotwords = raw.sessionHotwords;
      }
      if (raw.speechPacePreset !== undefined) safePatch.speechPacePreset = raw.speechPacePreset;
      if (typeof raw.silencePauseMs === 'number') safePatch.silencePauseMs = raw.silencePauseMs;
      if (typeof raw.maxUtteranceMs === 'number') safePatch.maxUtteranceMs = raw.maxUtteranceMs;
      if (raw.noiseSensitivity !== undefined) safePatch.noiseSensitivity = raw.noiseSensitivity;
      if (typeof raw.enableTts === 'boolean') safePatch.enableTts = raw.enableTts;
      if (typeof raw.ttsRate === 'number') safePatch.ttsRate = raw.ttsRate;

      handlers.onSettingsPatchFromExtension?.(safePatch);
    }
  };

  window.addEventListener('message', listener);
  return () => {
    window.removeEventListener('message', listener);
  };
}
