import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  BookOpen,
  Download,
  ExternalLink,
  History,
  KeyRound,
  LogIn,
  LogOut,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  QrCode,
  Radio,
  Search,
  Send,
  Settings,
  Shield,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  CABIN_FONT_SIZE_MAX,
  CABIN_FONT_SIZE_MIN,
  clampSpeechTimingConfig,
  clampSttSlowThresholdMs,
  classifyFailoverError,
  DEFAULT_DISPLAY_PREFERENCES,
  FOREIGN_LANGUAGES,
  getNoiseSensitivityThresholds,
  LANGUAGES,
  matchGlossaryTerms,
  MAX_CUSTOM_DISPLAY_PRESETS,
  normalizeDisplayPreferences,
  resolveEffectiveApiFormat,
  resolveSpeechPresetValues,
  sanitizeCustomDisplayPresets,
  sanitizeSessionHotwords,
  STT_SLOW_THRESHOLD_MS_DEFAULT,
  type AIProviderId,
  type AppSettings,
  type AudioSourceMode,
  type DisplayPreferences,
  type DisplayPreset,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type NoiseSensitivity,
  type RecentContextSegment,
  type SpeechPacePreset,
  type SttProviderId,
  type TranscriptSegment,
  type TranslationQualityMode,
  type UserAccount,
  type VadAudioMetrics,
  type WsServerMessage,
} from '@nch/shared';
import { AdminView } from './components/AdminView';
import { AudioPacePopover, type AudioPaceChangePatch } from './components/AudioPacePopover';
import { AudienceRoomView } from './components/AudienceRoomView';
import { AuthModal } from './components/AuthModal';
import { DisplayCustomizePopover } from './components/DisplayCustomizePopover';
import { GlossaryView } from './components/GlossaryView';
import { HistoryView } from './components/HistoryView';
import { LedProjectionOverlay } from './components/LedProjectionOverlay';
import { PresenterWindowView } from './components/PresenterWindowView';
import { QrRoomModal } from './components/QrRoomModal';
import { SettingsView } from './components/SettingsView';
import {
  TranslationModePopover,
  type TranslationModePatch,
} from './components/TranslationModePopover';
import { TwoWayView } from './components/TwoWayView';
import {
  api,
  detectRuntimeMode,
  getAuthToken,
  getStoredServerUrl,
  resolveWsUrl,
  type RuntimeMode,
} from './lib/api';
import {
  createVadUtteranceCollector,
  isBrowserSpeechSupported,
  listAudioInputDevices,
  startBrowserSpeechRecognition,
  startPcmAudioCapture,
  type AudioInputDeviceInfo,
  type PcmCaptureHandle,
  type VadUtteranceCollector,
} from './lib/audioCapture';
import { StreamingAudioPlayer } from './lib/audioPlayer';
import {
  attachExtensionSyncListener,
  publishWebSyncSnapshot,
  type ExtensionToWebSettingsPatch,
} from './lib/extensionSync';
import { renderHighlightedMedicalText } from './lib/highlight';
import {
  getNativeShellKind,
  onExtensionBridgeChange,
  type NativeShellKind,
} from './lib/nativeHttp';
import {
  attachPresenterHostChannel,
  openPresenterWindow,
  publishPresenterState,
  type PresenterSyncState,
} from './lib/presenterSync';
import {
  exportStandaloneKeyPoolForExtension,
  markStandaloneKeyFailure,
  markStandaloneKeySuccess,
  openBrowserGeminiLiveSocket,
  resolveStandaloneEffectiveProvider,
  resolveStandaloneKeyCandidates,
  runStandaloneAudioPipeline,
  standaloneStore,
} from './lib/standaloneRuntime';

type MainTab = 'cabin' | 'twoway' | 'glossary' | 'history' | 'admin' | 'settings';

const LOCAL_DISPLAY_PREFS_KEY = 'nch_display_prefs_v1';
const LOCAL_DISPLAY_PRESETS_KEY = 'nch_custom_display_presets_v1';

function readCachedDisplayPrefs(): DisplayPreferences {
  try {
    const raw = localStorage.getItem(LOCAL_DISPLAY_PREFS_KEY);
    return raw ? normalizeDisplayPreferences(JSON.parse(raw) as Partial<DisplayPreferences>) : DEFAULT_DISPLAY_PREFERENCES;
  } catch {
    return DEFAULT_DISPLAY_PREFERENCES;
  }
}

function readCachedCustomPresets(): DisplayPreset[] {
  try {
    const raw = localStorage.getItem(LOCAL_DISPLAY_PRESETS_KEY);
    return raw ? sanitizeCustomDisplayPresets(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

const SAMPLE_MEDICAL_SENTENCES: Record<LanguageCode, string> = {
  en: 'We are now evaluating a 3-month-old infant diagnosed with Tetralogy of Fallot, presenting with severe cyanotic episodes and requiring ECMO support in the Pediatric Intensive Care Unit.',
  fr: "Nous évaluons un nourrisson admis en réanimation pédiatrique pour tétralogie de Fallot avec détresse respiratoire néonatale nécessitant une oxygénation par membrane extracorporelle.",
  zh: '我们正在评估一名入住儿科重症监护室的3个月大法洛四联症患儿，目前因严重缺氧发作已启动体外膜肺氧合支持治疗。',
  ja: '小児集中治療室に入室したファロー四徴症の生後3か月の乳児を評価しており、重度の低酸素発作に対して体外式膜型人工肺による管理を開始しました。',
  vi: 'Chúng tôi đang hội chẩn ca bệnh nhi 3 tháng tuổi mắc Tứ chứng Fallot có cơn tím thiếu oxy cấp cần hỗ trợ ECMO tại khoa Hồi sức tích cực Nhi.',
};

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export const App: React.FC = () => {
  const viewMode = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const room = params.get('room')?.trim().toUpperCase() || null;
    const isPresenter =
      params.get('presenter') === '1' ||
      params.get('presenter') === 'true' ||
      window.location.hash.toLowerCase() === '#presenter';
    return { room, isPresenter };
  }, []);

  if (viewMode.isPresenter) {
    return <PresenterWindowView />;
  }

  if (viewMode.room) {
    return <AudienceRoomView roomCode={viewMode.room} />;
  }

  return <InterpreterWorkspace />;
};

const InterpreterWorkspace: React.FC = () => {
  const [tab, setTab] = useState<MainTab>('cabin');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [categories, setCategories] = useState<GlossaryCategory[]>([]);
  const [serverOnline, setServerOnline] = useState(true);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>('server');
  const [nativeShellKind, setNativeShellKind] = useState<NativeShellKind>(() => getNativeShellKind());

  // Auth & RBAC state
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<
    'setup_admin' | 'login' | 'change_password' | null
  >(null);
  const firstRunPromptedRef = useRef(false);

  // Language & Audio controls
  const [sourceLang, setSourceLang] = useState<LanguageCode>('en');
  const [targetLang, setTargetLang] = useState<LanguageCode>('vi');
  const [audioSourceMode, setAudioSourceMode] = useState<AudioSourceMode>('microphone');
  const [devices, setDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [enableTts, setEnableTts] = useState(false);
  const [ttsRate, setTtsRate] = useState(1.0);
  const [ttsVoice, setTtsVoice] = useState('default');
  const [speechPacePreset, setSpeechPacePreset] = useState<SpeechPacePreset>('balanced');
  const [silencePauseMs, setSilencePauseMs] = useState(1050);
  const [maxUtteranceMs, setMaxUtteranceMs] = useState(13000);
  const [noiseSensitivity, setNoiseSensitivity] = useState<NoiseSensitivity>('normal');
  const [sttProvider, setSttProvider] = useState<SttProviderId>('gemini');
  const [groqSttEnabled, setGroqSttEnabled] = useState<boolean>(false);
  const [groqSttAutoFallback, setGroqSttAutoFallback] = useState<boolean>(true);
  const [sttSlowThresholdMs, setSttSlowThresholdMs] = useState<number>(STT_SLOW_THRESHOLD_MS_DEFAULT);
  const [translationQualityMode, setTranslationQualityMode] =
    useState<TranslationQualityMode>('fast');
  const [singlePassGeminiAudio, setSinglePassGeminiAudio] = useState<boolean>(true);
  const [sessionHotwords, setSessionHotwords] = useState<string>('');
  const [audioMetrics, setAudioMetrics] = useState<VadAudioMetrics | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [micMuted, setMicMuted] = useState(false);

  // Live session state
  const [isLive, setIsLive] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [viewerCount, setViewerCount] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [partialText, setPartialText] = useState<{
    sourceText: string;
    translatedText: string;
  } | null>(null);
  const [waveBars, setWaveBars] = useState<number[]>(() => new Array(18).fill(0.1));
  const [notice, setNotice] = useState<{ level: 'info' | 'warning' | 'error'; text: string } | null>(
    null
  );

  // Quick manual/sample text input for immediate conference testing
  const [quickInput, setQuickInput] = useState('');

  // Sidebar & overlays
  const [glossarySearch, setGlossarySearch] = useState('');
  const [selectedTermId, setSelectedTermId] = useState<string | null>(null);
  const [showLed, setShowLed] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [displayPrefs, setDisplayPrefs] = useState<DisplayPreferences>(() =>
    readCachedDisplayPrefs()
  );
  const [customDisplayPresets, setCustomDisplayPresets] = useState<DisplayPreset[]>(() =>
    readCachedCustomPresets()
  );

  // Refs for active WebSocket, standalone Gemini Live, audio capture, browser STT, audio playback
  const wsRef = useRef<WebSocket | null>(null);
  const directLiveRef = useRef<{ sendPcm16: (b64: string) => void; close: () => void } | null>(
    null
  );
  const vadCollectorRef = useRef<VadUtteranceCollector | null>(null);
  const sessionRunIdRef = useRef<number>(0);
  const sourceLangRef = useRef<LanguageCode>(sourceLang);
  const targetLangRef = useRef<LanguageCode>(targetLang);
  const enableTtsRef = useRef<boolean>(enableTts);
  const ttsRateRef = useRef<number>(ttsRate);
  const ttsVoiceRef = useRef<string>(ttsVoice);
  const speechPacePresetRef = useRef<SpeechPacePreset>(speechPacePreset);
  const silencePauseMsRef = useRef<number>(silencePauseMs);
  const maxUtteranceMsRef = useRef<number>(maxUtteranceMs);
  const noiseSensitivityRef = useRef<NoiseSensitivity>(noiseSensitivity);
  const sttProviderRef = useRef<SttProviderId>(sttProvider);
  const groqSttEnabledRef = useRef<boolean>(groqSttEnabled);
  const groqSttAutoFallbackRef = useRef<boolean>(groqSttAutoFallback);
  const sttSlowThresholdMsRef = useRef<number>(sttSlowThresholdMs);
  const translationQualityModeRef = useRef<TranslationQualityMode>(translationQualityMode);
  const singlePassGeminiAudioRef = useRef<boolean>(singlePassGeminiAudio);
  const sessionHotwordsRef = useRef<string>(sessionHotwords);
  const recentContextRef = useRef<RecentContextSegment[]>([]);
  const displayPrefsRef = useRef<DisplayPreferences>(displayPrefs);
  const lastMetricsPushRef = useRef<number>(0);
  const audioSaveTimerRef = useRef<number | null>(null);
  const displaySaveTimerRef = useRef<number | null>(null);
  const presenterChannelRef = useRef<BroadcastChannel | null>(null);
  const presenterStateRef = useRef<PresenterSyncState>({
    updatedAt: Date.now(),
    sourceLang: 'en',
    targetLang: 'vi',
    isLive: false,
    roomCode: null,
    viewerCount: 0,
    segments: [],
    partialText: null,
    displayPrefs: DEFAULT_DISPLAY_PREFERENCES,
  });
  const standaloneSeqRef = useRef<number>(0);
  const standaloneSessionIdRef = useRef<string | null>(null);
  const captureRef = useRef<PcmCaptureHandle | null>(null);
  const browserSttRef = useRef<{ stop: () => void; setLang: (l: LanguageCode) => void } | null>(
    null
  );
  const playerRef = useRef<StreamingAudioPlayer | null>(null);
  const sourceScrollRef = useRef<HTMLDivElement | null>(null);
  const targetScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    sourceLangRef.current = sourceLang;
    targetLangRef.current = targetLang;
  }, [sourceLang, targetLang]);

  useEffect(() => {
    enableTtsRef.current = enableTts;
    ttsRateRef.current = ttsRate;
    ttsVoiceRef.current = ttsVoice;
    speechPacePresetRef.current = speechPacePreset;
    silencePauseMsRef.current = silencePauseMs;
    maxUtteranceMsRef.current = maxUtteranceMs;
    noiseSensitivityRef.current = noiseSensitivity;
    sttProviderRef.current = sttProvider;
    groqSttEnabledRef.current = groqSttEnabled;
    groqSttAutoFallbackRef.current = groqSttAutoFallback;
    sttSlowThresholdMsRef.current = sttSlowThresholdMs;
    translationQualityModeRef.current = translationQualityMode;
    singlePassGeminiAudioRef.current = singlePassGeminiAudio;
    sessionHotwordsRef.current = sessionHotwords;
  }, [
    enableTts,
    ttsRate,
    ttsVoice,
    speechPacePreset,
    silencePauseMs,
    maxUtteranceMs,
    noiseSensitivity,
    sttProvider,
    groqSttEnabled,
    groqSttAutoFallback,
    sttSlowThresholdMs,
    translationQualityMode,
    singlePassGeminiAudio,
    sessionHotwords,
  ]);

  useEffect(() => {
    displayPrefsRef.current = displayPrefs;
  }, [displayPrefs]);

  const persistDisplayPrefs = (nextPrefs: DisplayPreferences, nextPresets?: DisplayPreset[]) => {
    try {
      localStorage.setItem(LOCAL_DISPLAY_PREFS_KEY, JSON.stringify(nextPrefs));
      if (nextPresets) {
        localStorage.setItem(LOCAL_DISPLAY_PRESETS_KEY, JSON.stringify(nextPresets));
      }
    } catch {
      // ignore storage errors
    }

    setSettings((prev) =>
      prev
        ? {
            ...prev,
            fontSizePx: nextPrefs.cabinFontSizePx,
            ledTheme: nextPrefs.ledColorPreset === 'light_ink' ? 'light' : 'dark',
            displayPrefs: nextPrefs,
            ...(nextPresets ? { customDisplayPresets: nextPresets } : {}),
          }
        : prev
    );

    if (currentUser) {
      if (displaySaveTimerRef.current !== null) {
        window.clearTimeout(displaySaveTimerRef.current);
      }
      displaySaveTimerRef.current = window.setTimeout(() => {
        void api
          .updateSettings({
            displayPrefs: nextPrefs,
            fontSizePx: nextPrefs.cabinFontSizePx,
            ledTheme: nextPrefs.ledColorPreset === 'light_ink' ? 'light' : 'dark',
            ...(nextPresets ? { customDisplayPresets: nextPresets } : {}),
          })
          .then((saved) => setSettings(saved))
          .catch(() => undefined);
      }, 280);
    }
  };

  const handleDisplayPrefsChange = (patch: Partial<DisplayPreferences>) => {
    const next = normalizeDisplayPreferences({
      ...displayPrefsRef.current,
      ...patch,
    });
    displayPrefsRef.current = next;
    setDisplayPrefs(next);
    persistDisplayPrefs(next);
  };

  const handleApplyDisplayPreset = (preset: DisplayPreset) => {
    const next = normalizeDisplayPreferences({
      ...preset.prefs,
      activePresetId: preset.id,
    });
    displayPrefsRef.current = next;
    setDisplayPrefs(next);
    persistDisplayPrefs(next);
  };

  const handleSaveCustomPreset = (name: string) => {
    const clean = name.trim().slice(0, 60);
    if (!clean) return;
    const id = `custom-${Date.now().toString(36)}`;
    const newPreset: DisplayPreset = {
      id,
      name: clean,
      builtIn: false,
      prefs: normalizeDisplayPreferences({
        ...displayPrefsRef.current,
        activePresetId: id,
      }),
    };
    const nextList = [newPreset, ...customDisplayPresets].slice(0, MAX_CUSTOM_DISPLAY_PRESETS);
    setCustomDisplayPresets(nextList);
    displayPrefsRef.current = newPreset.prefs;
    setDisplayPrefs(newPreset.prefs);
    persistDisplayPrefs(newPreset.prefs, nextList);
    setNotice({ level: 'info', text: `Đã lưu Preset hiển thị "${clean}".` });
  };

  const handleDeleteCustomPreset = (id: string) => {
    const nextList = customDisplayPresets.filter((p) => p.id !== id);
    setCustomDisplayPresets(nextList);
    const nextPrefs =
      displayPrefsRef.current.activePresetId === id
        ? { ...displayPrefsRef.current, activePresetId: undefined }
        : displayPrefsRef.current;
    displayPrefsRef.current = nextPrefs;
    setDisplayPrefs(nextPrefs);
    persistDisplayPrefs(nextPrefs, nextList);
  };

  const handleOpenPresenterWindow = () => {
    publishPresenterState(presenterStateRef.current, presenterChannelRef.current);
    const popup = openPresenterWindow();
    if (!popup) {
      setNotice({
        level: 'warning',
        text: 'Trình duyệt đang chặn cửa sổ bật lên (Pop-up). Hãy cho phép Pop-up cho trang này để mở Màn hình chiếu rời 2 màn hình.',
      });
    }
  };

  const syncAudioStateFromSettings = (s: AppSettings) => {
    const timing = clampSpeechTimingConfig({
      speechPacePreset: s.speechPacePreset,
      silencePauseMs: s.silencePauseMs,
      maxUtteranceMs: s.maxUtteranceMs,
      noiseSensitivity: s.noiseSensitivity,
      ttsRate: s.ttsRate,
    });
    setEnableTts(s.enableTts);
    setTtsRate(timing.ttsRate);
    setTtsVoice(s.ttsVoice || 'default');
    setSpeechPacePreset(timing.speechPacePreset);
    setSilencePauseMs(timing.silencePauseMs);
    setMaxUtteranceMs(timing.maxUtteranceMs);
    setNoiseSensitivity(timing.noiseSensitivity);
    setSttProvider(s.sttProvider ?? 'gemini');
    setGroqSttEnabled(Boolean(s.groqSttEnabled));
    setGroqSttAutoFallback(s.groqSttAutoFallback !== false);
    setSttSlowThresholdMs(clampSttSlowThresholdMs(s.sttSlowThresholdMs));
    setTranslationQualityMode(s.translationQualityMode ?? 'fast');
    setSinglePassGeminiAudio(s.singlePassGeminiAudio !== false);
    setSessionHotwords(sanitizeSessionHotwords(s.sessionHotwords ?? ''));
    vadCollectorRef.current?.updateConfig({
      silencePauseMs: timing.silencePauseMs,
      maxUtteranceMs: timing.maxUtteranceMs,
      minSpeechMs: resolveSpeechPresetValues(timing.speechPacePreset).minSpeechMs,
      noiseSensitivity: timing.noiseSensitivity,
    });

    const normalizedDisplay = normalizeDisplayPreferences(s.displayPrefs, {
      fontSizePx: s.fontSizePx,
      ledTheme: s.ledTheme,
    });
    displayPrefsRef.current = normalizedDisplay;
    setDisplayPrefs(normalizedDisplay);
    if (Array.isArray(s.customDisplayPresets)) {
      setCustomDisplayPresets(sanitizeCustomDisplayPresets(s.customDisplayPresets));
    }
  };

  const loadInitialData = async () => {
    try {
      const detected = await detectRuntimeMode();
      setRuntimeMode(detected);
      const [s, cats, auth] = await Promise.all([
        api.getSettings(),
        api.listCategories(),
        api.authMe(),
      ]);
      setSettings(s);
      syncAudioStateFromSettings(s);
      setCategories(cats);
      setCurrentUser(auth.user);
      setNeedsAdminSetup(Boolean(auth.needsAdminSetup));
      if (auth.needsAdminSetup && !auth.authenticated && !firstRunPromptedRef.current) {
        firstRunPromptedRef.current = true;
        setAuthModalMode('setup_admin');
      }
      setServerOnline(true);
    } catch {
      setServerOnline(false);
    }
  };

  const handleLogout = async () => {
    if (isLive) stopSession();
    await api.logout();
    setCurrentUser(null);
    if (tab === 'admin') setTab('cabin');
    setNotice({ level: 'info', text: 'Đã đăng xuất khỏi tài khoản.' });
    void loadInitialData();
  };

  useEffect(() => {
    void loadInitialData();
    void listAudioInputDevices().then(setDevices);
    playerRef.current = new StreamingAudioPlayer();

    const host = attachPresenterHostChannel({
      getLatestState: () => presenterStateRef.current,
      onRemoteDisplayPrefsPatch: (patch) => {
        const next = normalizeDisplayPreferences({
          ...displayPrefsRef.current,
          ...patch,
        });
        displayPrefsRef.current = next;
        setDisplayPrefs(next);
        try {
          localStorage.setItem(LOCAL_DISPLAY_PREFS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
      },
    });
    presenterChannelRef.current = host.channel;

    return () => {
      host.cleanup();
      presenterChannelRef.current = null;
      if (audioSaveTimerRef.current !== null) {
        window.clearTimeout(audioSaveTimerRef.current);
      }
      if (displaySaveTimerRef.current !== null) {
        window.clearTimeout(displaySaveTimerRef.current);
      }
      sessionRunIdRef.current += 1;
      captureRef.current?.stop();
      browserSttRef.current?.stop();
      wsRef.current?.close();
      directLiveRef.current?.close();
      vadCollectorRef.current?.reset();
      vadCollectorRef.current = null;
      playerRef.current?.stopAll();
    };
  }, []);

  // Broadcast live subtitle & display state to detached Dual-Screen Presenter window
  useEffect(() => {
    const nextState: PresenterSyncState = {
      updatedAt: Date.now(),
      sourceLang,
      targetLang,
      isLive,
      roomCode,
      viewerCount,
      segments,
      partialText,
      displayPrefs,
    };
    presenterStateRef.current = nextState;
    publishPresenterState(nextState, presenterChannelRef.current);
  }, [sourceLang, targetLang, isLive, roomCode, viewerCount, segments, partialText, displayPrefs]);

  useEffect(() => {
    if (!isLive) return;
    const id = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [isLive]);

  useEffect(() => {
    if (!autoScroll) return;
    const scrollToLatest = (el: HTMLDivElement | null) => {
      if (!el) return;
      el.scrollTop = displayPrefs.order === 'newest_top' ? 0 : el.scrollHeight;
    };
    scrollToLatest(sourceScrollRef.current);
    scrollToLatest(targetScrollRef.current);
  }, [segments, partialText, autoScroll, displayPrefs.order]);

  const enabledCategoryIds = useMemo(
    () => categories.filter((c) => c.enabled).map((c) => c.id),
    [categories]
  );

  const enabledTermCount = useMemo(
    () => categories.filter((c) => c.enabled).reduce((sum, c) => sum + (c.termCount ?? 0), 0),
    [categories]
  );

  // Aggregate unique detected medical terms from the active session for the right sidebar
  const detectedTerms = useMemo(() => {
    const map = new Map<string, MatchedGlossaryTerm>();
    for (const seg of segments) {
      for (const m of seg.matchedTerms) {
        map.set(m.termId, m);
      }
    }
    const all = Array.from(map.values()).reverse();
    if (!glossarySearch.trim()) return all;
    const q = glossarySearch.trim().toLowerCase();
    return all.filter(
      (t) =>
        t.sourceTerm.toLowerCase().includes(q) ||
        t.vietnameseTerm.toLowerCase().includes(q) ||
        (t.abbreviation ?? '').toLowerCase().includes(q)
    );
  }, [segments, glossarySearch]);

  const activeProviderLabel = useMemo(() => {
    if (!settings) return 'Gemini 4 Live Translate';
    if (settings.engineMode === 'live_direct') {
      return settings.liveProvider === 'gemini'
        ? 'Gemini 4 Live Translate'
        : 'OpenAI Realtime 2.1';
    }
    return `${AI_PROVIDER_CATALOG[settings.translationProvider].name} (Chuyên gia)`;
  }, [settings]);

  const foreignLang: ForeignLanguageCode =
    sourceLang !== 'vi' ? sourceLang : targetLang !== 'vi' ? targetLang : 'en';

  const applyLanguageDirection = (nextSrc: LanguageCode, nextDst: LanguageCode) => {
    sourceLangRef.current = nextSrc;
    targetLangRef.current = nextDst;
    setSourceLang(nextSrc);
    setTargetLang(nextDst);
    if (isLive) {
      vadCollectorRef.current?.reset();
      browserSttRef.current?.setLang(nextSrc);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'session.update_direction',
            sourceLang: nextSrc,
            targetLang: nextDst,
          })
        );
      }
    }
  };

  const handleSwapDirection = () => {
    applyLanguageDirection(targetLang, sourceLang);
  };

  const handleQuickForeignSelect = (lang: ForeignLanguageCode) => {
    const nextSrc = sourceLang === 'vi' ? 'vi' : lang;
    const nextDst = sourceLang === 'vi' ? lang : 'vi';
    applyLanguageDirection(nextSrc, nextDst);
  };

  const stopSession = () => {
    sessionRunIdRef.current += 1;
    captureRef.current?.stop();
    captureRef.current = null;
    browserSttRef.current?.stop();
    browserSttRef.current = null;
    directLiveRef.current?.close();
    directLiveRef.current = null;
    vadCollectorRef.current?.reset();
    vadCollectorRef.current = null;
    playerRef.current?.stopAll();
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'session.stop' }));
      wsRef.current.close();
    }
    wsRef.current = null;
    setIsLive(false);
    setMicMuted(false);
    setPartialText(null);
    setAudioMetrics(null);
    setWaveBars(new Array(18).fill(0.1));
  };

  const appendStandaloneSegment = (params: {
    activeSessionId: string;
    src: LanguageCode;
    dst: LanguageCode;
    sourceText: string;
    translatedText: string;
    providerUsed: NonNullable<AppSettings>['translationProvider'];
    latencyMs?: number;
    speakerLabel?: string;
    terms: Awaited<ReturnType<typeof standaloneStore.listTerms>>;
  }) => {
    if (!params.sourceText.trim() && !params.translatedText.trim()) return;
    standaloneSeqRef.current += 1;
    const matchedTerms = matchGlossaryTerms({
      sourceText: params.sourceText,
      translatedText: params.translatedText,
      sourceLang: params.src,
      targetLang: params.dst,
      terms: params.terms,
    });
    const seg: TranscriptSegment = {
      id: `${Date.now()}-${standaloneSeqRef.current}`,
      sessionId: params.activeSessionId,
      sequence: standaloneSeqRef.current,
      timestampMs: Date.now(),
      speakerLabel: params.speakerLabel,
      sourceLang: params.src,
      targetLang: params.dst,
      sourceText: params.sourceText.trim(),
      translatedText: params.translatedText.trim(),
      isFinal: true,
      providerUsed: params.providerUsed,
      latencyMs: params.latencyMs,
      matchedTerms,
    };
    if (settings?.saveHistoryLocally !== false) {
      standaloneStore.addLocalSegment(seg);
    }
    recentContextRef.current = [
      ...recentContextRef.current.slice(-1),
      { sourceText: seg.sourceText, translatedText: seg.translatedText },
    ];
    setPartialText(null);
    setSegments((prev) => [...prev, seg]);
    if (params.latencyMs) setLastLatencyMs(params.latencyMs);
    if (enableTtsRef.current) {
      playerRef.current?.speakText(
        seg.translatedText,
        seg.targetLang,
        ttsRateRef.current,
        ttsVoiceRef.current
      );
    }
  };

  const startSession = async (override?: {
    mode?: 'cabin' | 'two_way';
    src?: LanguageCode;
    dst?: LanguageCode;
    captureAudio?: boolean;
  }) => {
    if (isLive) stopSession();
    setNotice(null);
    recentContextRef.current = [];

    // STRICT GUEST GATE: Unauthenticated users cannot start AI translation or use Admin Default API keys
    if (!currentUser) {
      setNotice({
        level: 'warning',
        text: 'Vui lòng đăng nhập tài khoản để bắt đầu phiên dịch AI. Tài khoản chưa đăng nhập không được phép sử dụng API Quản trị mặc định.',
      });
      setAuthModalMode('login');
      return;
    }

    const runId = ++sessionRunIdRef.current;
    const src = override?.src ?? sourceLangRef.current;
    const dst = override?.dst ?? targetLangRef.current;
    sourceLangRef.current = src;
    targetLangRef.current = dst;
    const sessionMode = override?.mode ?? (tab === 'twoway' ? 'two_way' : 'cabin');
    const shouldCaptureAudio = override?.captureAudio !== false;

    // =================== BROWSER STANDALONE MODE (GitHub Pages / Local) ===================
    if (runtimeMode === 'standalone') {
      const token = getAuthToken();
      const terms = await standaloneStore.listTerms({ enabledOnly: true });
      const preferredProvider =
        settings?.engineMode === 'expert_pipeline'
          ? settings.translationProvider
          : settings?.liveProvider ?? 'gemini';

      const resolved = await resolveStandaloneEffectiveProvider(token, preferredProvider);
      const activeProvider = resolved.provider;
      const activeCandidates = await resolveStandaloneKeyCandidates(token, activeProvider);
      if (activeCandidates.length === 0) {
        setNotice({
          level: 'warning',
          text: `Chưa có API Key cho ${AI_PROVIDER_CATALOG[activeProvider].name} (cả API User bổ sung lẫn API Quản trị mặc định). Hãy mở Cấu hình AI (⚙) để thêm Key.`,
        });
        return;
      }

      const officialGeminiCandidates =
        activeProvider === 'gemini'
          ? activeCandidates.filter((c) => c.apiKey && !c.baseUrl?.trim())
          : [];

      const groqSttCandidates = groqSttEnabledRef.current
        ? await resolveStandaloneKeyCandidates(token, 'groq')
        : [];
      const geminiAudioCandidates = (await resolveStandaloneKeyCandidates(token, 'gemini')).filter(
        (c) =>
          c.apiKey &&
          resolveEffectiveApiFormat({
            provider: 'gemini',
            apiKey: c.apiKey,
            baseUrl: c.baseUrl,
            apiFormat: c.apiFormat,
          }) === 'gemini'
      );
      const openaiSttCandidates = (await resolveStandaloneKeyCandidates(token, 'openai')).filter(
        (c) => c.apiKey
      );
      const hasAudioSttProvider =
        groqSttCandidates.length > 0 ||
        geminiAudioCandidates.length > 0 ||
        openaiSttCandidates.length > 0;

      const localSess = standaloneStore.createLocalSession({
        title: `Hội thảo Y khoa ${new Date().toLocaleDateString('vi-VN')} ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`,
        mode: sessionMode,
        sourceLang: src,
        targetLang: dst,
        provider: activeProvider,
        engineMode: settings?.engineMode ?? 'live_direct',
        activeCategoryIds: enabledCategoryIds,
      });
      standaloneSessionIdRef.current = localSess.id;
      standaloneSeqRef.current = 0;
      setSessionId(localSess.id);
      setRoomCode(null);
      setIsLive(true);
      setElapsedSec(0);

      if (resolved.switchedFrom) {
        setNotice({
          level: 'info',
          text: `Đã tự động dùng API Key ${AI_PROVIDER_CATALOG[activeProvider].name} (${activeCandidates[0]?.model || ''}) thay cho ${AI_PROVIDER_CATALOG[resolved.switchedFrom].name} chưa có Key.`,
        });
      }

      if (!shouldCaptureAudio) return;

      let directLiveConnected = false;
      const triedLiveKeyIds = new Set<string>();

      const connectBrowserGeminiLive = async () => {
        const candidates = (await resolveStandaloneKeyCandidates(token, 'gemini')).filter(
          (c) => c.apiKey && !c.baseUrl?.trim()
        );
        const nextCandidate = candidates.find(
          (c) => !c.keyId || !triedLiveKeyIds.has(c.keyId)
        );
        if (!nextCandidate) {
          setNotice({
            level: 'warning',
            text: 'Luồng Gemini Live đang tạm chuyển sang chế độ phân đoạn âm thanh Gemini 3.5 Flash-Lite để duy trì nhận diện tiếng Việt chuẩn xác.',
          });
          return;
        }
        if (nextCandidate.keyId) triedLiveKeyIds.add(nextCandidate.keyId);
        const sourceLabel =
          nextCandidate.keyScope === 'user' ? 'API User bổ sung' : 'API Quản trị mặc định';

        directLiveRef.current = openBrowserGeminiLiveSocket({
          apiKey: nextCandidate.apiKey,
          model: nextCandidate.liveModel || 'gemini-4-live-translate',
          sourceLang: src,
          targetLang: dst,
          terms,
          enableTts,
          onReady: () => {
            directLiveConnected = true;
            markStandaloneKeySuccess(nextCandidate.keyId);
            setNotice({
              level: 'info',
              text: `Đã kết nối trực tiếp Gemini 4 Live Translate (${sourceLabel}, nạp ${terms.length} thuật ngữ Nhi khoa).`,
            });
          },
          onPartial: (s, t) => setPartialText({ sourceText: s, translatedText: t }),
          onSegment: (s, t, latencyMs) =>
            appendStandaloneSegment({
              activeSessionId: localSess.id,
              src: sourceLangRef.current,
              dst: targetLangRef.current,
              sourceText: s,
              translatedText: t,
              providerUsed: 'gemini',
              latencyMs,
              terms,
            }),
          onAudioOutput: (b64) => {
            if (enableTts) playerRef.current?.enqueuePcm24Base64(b64, 24000);
          },
          onError: (reason) => {
            if (sessionRunIdRef.current !== runId) return;
            directLiveConnected = false;
            directLiveRef.current = null;
            const kind = classifyFailoverError(reason);
            if (kind) markStandaloneKeyFailure(nextCandidate.keyId, reason, kind);
            // Try rotating to next available official Gemini key automatically if more exist
            void resolveStandaloneKeyCandidates(token, 'gemini').then((remaining) => {
              if (sessionRunIdRef.current !== runId) return;
              const hasAnother = remaining.some(
                (c) => c.apiKey && !c.baseUrl?.trim() && (!c.keyId || !triedLiveKeyIds.has(c.keyId))
              );
              if (hasAnother) {
                setNotice({
                  level: 'info',
                  text: 'API Key đang dùng gặp giới hạn/sự cố — đang tự động chuyển sang API Key dự phòng tiếp theo...',
                });
                void connectBrowserGeminiLive();
              } else {
                const isProtocolClose = reason.includes('1007') || reason.includes('đóng kết nối');
                setNotice({
                  level: isProtocolClose ? 'info' : 'warning',
                  text: isProtocolClose
                    ? 'Đã bật chế độ nhận diện câu hoàn chỉnh (VAD 2 bước chống đoán từ) — hãy nói rõ từng câu rồi nghỉ ~1 giây để hệ thống chép nguyên văn và dịch chính xác.'
                    : `${reason}. Đang dùng chế độ nhận diện câu hoàn chỉnh (VAD 2 bước chống đoán từ).`,
                });
              }
            });
          },
        });
      };

      // Open Google's official Live WebSocket only when using official Gemini in live_direct AND not using Groq Whisper primary
      if (
        (settings?.engineMode ?? 'live_direct') === 'live_direct' &&
        activeProvider === 'gemini' &&
        officialGeminiCandidates.length > 0 &&
        !(sttProviderRef.current === 'groq' && groqSttEnabledRef.current && groqSttCandidates.length > 0)
      ) {
        void connectBrowserGeminiLive();
      }

      // Use Browser SpeechRecognition only when explicitly chosen OR when no audio STT keys (Groq/Gemini/OpenAI) exist
      const useBrowserSpeech =
        audioSourceMode === 'microphone' &&
        isBrowserSpeechSupported() &&
        (!hasAudioSttProvider || sttProviderRef.current === 'browser');

      if (useBrowserSpeech) {
        if (!hasAudioSttProvider && !resolved.switchedFrom) {
          setNotice({
            level: 'info',
            text: `Đang phiên dịch qua ${AI_PROVIDER_CATALOG[activeProvider].name} bằng Micro trình duyệt — để thu Zoom/Teams/Mixer hoặc tăng độ chuẩn tiếng Việt, hãy thêm Key Groq Whisper hoặc Gemini.`,
          });
        }
        browserSttRef.current = startBrowserSpeechRecognition({
          lang: src,
          onInterim: (text) => setPartialText({ sourceText: text, translatedText: '' }),
          onFinal: (text) => {
            if (sessionRunIdRef.current !== runId) return;
            const liveSrc = sourceLangRef.current;
            const liveDst = targetLangRef.current;
            setPartialText({ sourceText: text, translatedText: '' });
            void standaloneStore
              .translateLocalText({
                token,
                text,
                sourceLang: liveSrc,
                targetLang: liveDst,
                provider: activeProvider,
                terms,
                hotwords: sessionHotwordsRef.current,
                recentContext: [...recentContextRef.current],
                qualityMode: translationQualityModeRef.current,
                onPartial: (partialDst) => {
                  if (sessionRunIdRef.current === runId) {
                    setPartialText({ sourceText: text, translatedText: partialDst });
                  }
                },
              })
              .then((res) => {
                if (sessionRunIdRef.current !== runId) return;
                if (res.failoverCount > 0) {
                  setNotice({
                    level: 'info',
                    text: 'API Key trước đó hết hạn mức — đã tự động chuyển sang API Key dự phòng thành công!',
                  });
                }
                appendStandaloneSegment({
                  activeSessionId: localSess.id,
                  src: liveSrc,
                  dst: liveDst,
                  sourceText: text,
                  translatedText: res.translatedText,
                  providerUsed: activeProvider,
                  latencyMs: res.latencyMs,
                  terms,
                });
              })
              .catch((err) => {
                if (sessionRunIdRef.current !== runId) return;
                setNotice({
                  level: 'error',
                  text: err instanceof Error ? err.message : 'Lỗi dịch thuật AI',
                });
              });
          },
          onError: (err) => setNotice({ level: 'warning', text: err }),
        });
      } else if (!hasAudioSttProvider) {
        setNotice({
          level: 'warning',
          text: `Cổng ${AI_PROVIDER_CATALOG[activeProvider].name} chỉ dịch văn bản — hãy thêm Key Groq Whisper / Gemini / OpenAI để thu âm Zoom/Mixer, hoặc chọn Micro trên Chrome/Edge.`,
        });
      }

      // Smart Soft-Boundary VAD collector + Unified Hybrid Pipeline (Groq/Gemini/OpenAI STT -> KingOfAPI/Claude/GPT/Gemini with Streaming & Context)
      if (hasAudioSttProvider && !useBrowserSpeech) {
        let isSpeakingNow = false;
        let inFlightCount = 0;
        let audioQueueChain: Promise<void> = Promise.resolve();

        if (activeProvider !== 'gemini' && !resolved.switchedFrom) {
          const sttLabel =
            sttProviderRef.current === 'groq' && groqSttEnabledRef.current && groqSttCandidates.length > 0
              ? 'Groq Whisper'
              : sttProviderRef.current === 'openai' && openaiSttCandidates.length > 0
                ? 'OpenAI STT'
                : geminiAudioCandidates.length > 0
                  ? 'Gemini Audio'
                  : groqSttCandidates.length > 0
                    ? 'Groq Whisper'
                    : 'OpenAI STT';
          setNotice({
            level: 'info',
            text: `Đang chạy chế độ Lai 2 tầng: Nghe bằng ${sttLabel} → Dịch bằng ${AI_PROVIDER_CATALOG[activeProvider].name}.`,
          });
        }

        vadCollectorRef.current = createVadUtteranceCollector({
          silencePauseMs: silencePauseMsRef.current,
          maxUtteranceMs: maxUtteranceMsRef.current,
          minSpeechMs: resolveSpeechPresetValues(speechPacePresetRef.current).minSpeechMs,
          noiseSensitivity: noiseSensitivityRef.current,
          onAudioMetrics: (metrics) => {
            const now = Date.now();
            if (now - lastMetricsPushRef.current >= 80) {
              lastMetricsPushRef.current = now;
              setAudioMetrics(metrics);
            }
          },
          onSpeechStateChange: (speaking) => {
            isSpeakingNow = speaking;
            if (sessionRunIdRef.current !== runId || directLiveConnected) return;
            if (speaking) {
              setPartialText({ sourceText: 'Đang nghe giọng nói...', translatedText: '' });
            } else if (inFlightCount > 0) {
              setPartialText({
                sourceText: 'Đang nhận diện nguyên văn & dịch...',
                translatedText: '',
              });
            } else {
              setPartialText(null);
            }
          },
          onUtteranceReady: (chunks) => {
            if (sessionRunIdRef.current !== runId || directLiveConnected) return;
            const utteranceSrc = sourceLangRef.current;
            const utteranceDst = targetLangRef.current;
            inFlightCount += 1;
            if (!isSpeakingNow) {
              setPartialText({
                sourceText: 'Đang nhận diện nguyên văn & dịch...',
                translatedText: '',
              });
            }

            audioQueueChain = audioQueueChain.then(async () => {
              if (sessionRunIdRef.current !== runId) return;
              try {
                const res = await runStandaloneAudioPipeline({
                  token,
                  pcmBase64Chunks: chunks,
                  sampleRate: 16000,
                  sourceLang: utteranceSrc,
                  targetLang: utteranceDst,
                  sttProvider: sttProviderRef.current,
                  translationProvider: activeProvider,
                  translationQualityMode: translationQualityModeRef.current,
                  groqSttEnabled: groqSttEnabledRef.current,
                  groqSttAutoFallback: groqSttAutoFallbackRef.current,
                  sttSlowThresholdMs: sttSlowThresholdMsRef.current,
                  singlePassGeminiAudio: singlePassGeminiAudioRef.current,
                  hotwords: sessionHotwordsRef.current,
                  recentContext: [...recentContextRef.current],
                  terms,
                  onPartial: (srcText, dstText) => {
                    if (sessionRunIdRef.current === runId) {
                      setPartialText({ sourceText: srcText, translatedText: dstText });
                    }
                  },
                });
                if (sessionRunIdRef.current !== runId) return;
                if (res.failoverCount > 0) {
                  setNotice({
                    level: 'info',
                    text: 'API Key trước đó vừa hết hạn mức — hệ thống đã tự động chuyển sang API Key dự phòng!',
                  });
                } else if (res.usedGroqFallback) {
                  setNotice({
                    level: 'info',
                    text:
                      res.fallbackReason === 'slow'
                        ? `STT chính phản hồi chậm (>${(sttSlowThresholdMsRef.current / 1000).toFixed(1)}s) — đã tự chuyển sang Groq Whisper siêu tốc!`
                        : 'STT chính đang quá tải/lỗi — đã tự chuyển sang Groq Whisper siêu tốc!',
                  });
                }
                if (res.sourceText || res.translatedText) {
                  appendStandaloneSegment({
                    activeSessionId: localSess.id,
                    src: utteranceSrc,
                    dst: utteranceDst,
                    sourceText: res.sourceText,
                    translatedText: res.translatedText,
                    providerUsed: res.providerUsed,
                    latencyMs: res.latencyMs,
                    terms,
                  });
                }
              } catch (err) {
                if (sessionRunIdRef.current !== runId) return;
                setNotice({
                  level: 'error',
                  text: err instanceof Error ? err.message : 'Lỗi dịch luồng âm thanh AI',
                });
              } finally {
                inFlightCount = Math.max(0, inFlightCount - 1);
                if (sessionRunIdRef.current === runId) {
                  if (isSpeakingNow) {
                    setPartialText({ sourceText: 'Đang nghe giọng nói...', translatedText: '' });
                  } else if (inFlightCount > 0) {
                    setPartialText({
                      sourceText: 'Đang nhận diện nguyên văn & dịch...',
                      translatedText: '',
                    });
                  } else {
                    setPartialText(null);
                  }
                }
              }
            });
          },
        });
      }

      try {
        const handle = await startPcmAudioCapture({
          sourceMode: audioSourceMode,
          deviceId: selectedDeviceId || undefined,
          onPcmChunk: (pcm16Base64, _sampleRate, rms, durationMs) => {
            if (directLiveRef.current && directLiveConnected) {
              directLiveRef.current.sendPcm16(pcm16Base64);
              const now = Date.now();
              if (now - lastMetricsPushRef.current >= 80) {
                lastMetricsPushRef.current = now;
                const thresh = getNoiseSensitivityThresholds(noiseSensitivityRef.current).minOnsetRms;
                setAudioMetrics({
                  rms,
                  threshold: thresh,
                  noiseFloor: thresh * 0.4,
                  speaking: rms >= thresh,
                  bufferedMs: 0,
                });
              }
            } else if (!useBrowserSpeech && hasAudioSttProvider) {
              vadCollectorRef.current?.pushFrame(pcm16Base64, rms, durationMs);
            } else {
              const now = Date.now();
              if (now - lastMetricsPushRef.current >= 80) {
                lastMetricsPushRef.current = now;
                const thresh = getNoiseSensitivityThresholds(noiseSensitivityRef.current).minOnsetRms;
                setAudioMetrics({
                  rms,
                  threshold: thresh,
                  noiseFloor: thresh * 0.4,
                  speaking: rms >= thresh,
                  bufferedMs: 0,
                });
              }
            }
          },
          onLevels: setWaveBars,
          onEnded: () => {
            setNotice({ level: 'info', text: 'Nguồn âm thanh đã dừng.' });
            stopSession();
          },
        });
        captureRef.current = handle;
        void listAudioInputDevices().then(setDevices);
      } catch (err) {
        setNotice({
          level: 'warning',
          text:
            err instanceof Error
              ? `${err.message} (Bạn vẫn có thể nhập câu mẫu bên dưới để kiểm thử phiên dịch.)`
              : 'Không thể mở micro — vẫn có thể nhập văn bản để kiểm thử dịch.',
        });
      }
      return;
    }

    // =================== HOSPITAL SERVER WEBSOCKET MODE ===================
    const ws = new WebSocket(resolveWsUrl());
    wsRef.current = ws;

    ws.onopen = async () => {
      ws.send(
        JSON.stringify({
          type: 'session.start',
          authToken: getAuthToken(),
          mode: sessionMode,
          sourceLang: src,
          targetLang: dst,
          engineMode: settings?.engineMode ?? 'live_direct',
          liveProvider: settings?.liveProvider ?? 'gemini',
          sttProvider: sttProviderRef.current,
          groqSttEnabled: groqSttEnabledRef.current,
          groqSttAutoFallback: groqSttAutoFallbackRef.current,
          sttSlowThresholdMs: sttSlowThresholdMsRef.current,
          translationProvider: settings?.translationProvider ?? 'gemini',
          translationQualityMode: translationQualityModeRef.current,
          singlePassGeminiAudio: singlePassGeminiAudioRef.current,
          sessionHotwords: sessionHotwordsRef.current,
          activeCategoryIds: enabledCategoryIds,
          enableTts: enableTtsRef.current,
          silencePauseMs: silencePauseMsRef.current,
          maxUtteranceMs: maxUtteranceMsRef.current,
          noiseSensitivity: noiseSensitivityRef.current,
        })
      );

      setIsLive(true);
      setElapsedSec(0);

      if (!shouldCaptureAudio) return;

      const useBrowserStt =
        settings?.engineMode === 'expert_pipeline' &&
        sttProviderRef.current === 'browser' &&
        audioSourceMode === 'microphone' &&
        isBrowserSpeechSupported();

      if (useBrowserStt) {
        browserSttRef.current = startBrowserSpeechRecognition({
          lang: src,
          onInterim: (text) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'text.translate',
                  text,
                  sourceLang: sourceLangRef.current,
                  targetLang: targetLangRef.current,
                  isFinal: false,
                })
              );
            }
          },
          onFinal: (text) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'text.translate',
                  text,
                  sourceLang: sourceLangRef.current,
                  targetLang: targetLangRef.current,
                  isFinal: true,
                })
              );
            }
          },
          onError: (err) => setNotice({ level: 'warning', text: err }),
        });
      }

      try {
        const handle = await startPcmAudioCapture({
          sourceMode: audioSourceMode,
          deviceId: selectedDeviceId || undefined,
          onPcmChunk: (pcm16Base64, sampleRate, rms) => {
            const now = Date.now();
            if (now - lastMetricsPushRef.current >= 80) {
              lastMetricsPushRef.current = now;
              const thresh = getNoiseSensitivityThresholds(
                noiseSensitivityRef.current
              ).serverRmsThreshold;
              setAudioMetrics({
                rms,
                threshold: thresh,
                noiseFloor: thresh * 0.4,
                speaking: rms >= thresh,
                bufferedMs: 0,
              });
            }
            if (!useBrowserStt && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'audio.chunk', pcm16Base64, sampleRate }));
            }
          },
          onLevels: setWaveBars,
          onEnded: () => {
            setNotice({
              level: 'info',
              text: 'Nguồn âm thanh đã dừng. Bấm "Bắt đầu phiên dịch" để kết nối lại.',
            });
            stopSession();
          },
        });
        captureRef.current = handle;
        void listAudioInputDevices().then(setDevices);
      } catch (err) {
        setNotice({
          level: 'warning',
          text:
            err instanceof Error
              ? `${err.message} (Bạn vẫn có thể nhập câu mẫu bên dưới để kiểm thử phiên dịch.)`
              : 'Không thể mở micro — vẫn có thể nhập văn bản để kiểm thử dịch.',
        });
      }
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as WsServerMessage;
        if (msg.type === 'session.ready') {
          setSessionId(msg.sessionId);
          setRoomCode(msg.roomCode);
          if (msg.fallbackReason) {
            setNotice({ level: 'warning', text: msg.fallbackReason });
          } else {
            setNotice({
              level: 'info',
              text: `Phiên dịch đã sẵn sàng · Phòng QR: ${msg.roomCode} · Đã nạp ${msg.glossaryCount} thuật ngữ Y khoa.`,
            });
          }
        } else if (msg.type === 'transcript.partial') {
          setPartialText({
            sourceText: msg.sourceText,
            translatedText: msg.translatedText,
          });
        } else if (msg.type === 'transcript.segment') {
          setPartialText(null);
          setSegments((prev) => [...prev, msg.segment]);
          recentContextRef.current = [
            ...recentContextRef.current.slice(-1),
            { sourceText: msg.segment.sourceText, translatedText: msg.segment.translatedText },
          ];
          if (msg.segment.latencyMs) setLastLatencyMs(msg.segment.latencyMs);
          if (enableTtsRef.current && settings?.engineMode === 'expert_pipeline') {
            playerRef.current?.speakText(
              msg.segment.translatedText,
              msg.segment.targetLang,
              ttsRateRef.current,
              ttsVoiceRef.current
            );
          }
        } else if (msg.type === 'audio.output') {
          if (enableTtsRef.current) {
            playerRef.current?.enqueuePcm24Base64(msg.pcm24Base64, msg.sampleRate);
          }
        } else if (msg.type === 'room.viewers') {
          setViewerCount(msg.viewerCount);
        } else if (msg.type === 'status') {
          setNotice({ level: msg.level, text: msg.message });
        }
      } catch {
        // ignore invalid json
      }
    };

    ws.onerror = () => {
      setNotice({
        level: 'error',
        text: 'Không kết nối được WebSocket máy chủ. Hãy kiểm tra lại trạng thái server.',
      });
      setIsLive(false);
    };
  };

  const sendTextTurn = async (
    text: string,
    src: LanguageCode,
    dst: LanguageCode,
    speakerLabel?: string
  ) => {
    const clean = text.trim();
    if (!clean) return;

    if (!currentUser) {
      setNotice({
        level: 'warning',
        text: 'Vui lòng đăng nhập tài khoản để dịch AI. Tài khoản chưa đăng nhập không được phép sử dụng API Quản trị mặc định.',
      });
      setAuthModalMode('login');
      return;
    }

    if (runtimeMode === 'standalone') {
      const token = getAuthToken();
      const terms = await standaloneStore.listTerms({ enabledOnly: true });
      const preferredProvider =
        settings?.engineMode === 'expert_pipeline'
          ? settings.translationProvider
          : settings?.liveProvider ?? 'gemini';
      const resolved = await resolveStandaloneEffectiveProvider(token, preferredProvider);
      const activeProvider = resolved.provider;

      let sid = standaloneSessionIdRef.current;
      if (!sid) {
        const created = standaloneStore.createLocalSession({
          title: `Hội thảo Y khoa ${new Date().toLocaleDateString('vi-VN')} ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`,
          mode: tab === 'twoway' ? 'two_way' : 'cabin',
          sourceLang: src,
          targetLang: dst,
          provider: activeProvider,
          engineMode: settings?.engineMode ?? 'live_direct',
          activeCategoryIds: enabledCategoryIds,
        });
        sid = created.id;
        standaloneSessionIdRef.current = sid;
        setSessionId(sid);
      }

      try {
        setPartialText({ sourceText: clean, translatedText: '' });
        const res = await standaloneStore.translateLocalText({
          token,
          text: clean,
          sourceLang: src,
          targetLang: dst,
          provider: activeProvider,
          terms,
          hotwords: sessionHotwordsRef.current,
          recentContext: [...recentContextRef.current],
          qualityMode: translationQualityModeRef.current,
          onPartial: (partialDst) => setPartialText({ sourceText: clean, translatedText: partialDst }),
        });
        appendStandaloneSegment({
          activeSessionId: sid,
          src,
          dst,
          sourceText: clean,
          translatedText: res.translatedText,
          providerUsed: activeProvider,
          latencyMs: res.latencyMs,
          speakerLabel,
          terms,
        });
        if (res.failoverCount > 0) {
          setNotice({
            level: 'info',
            text: 'API Key trước đó vừa hết hạn mức — hệ thống đã tự động chuyển sang API Key dự phòng thành công!',
          });
        }
      } catch (err) {
        setNotice({
          level: 'error',
          text: err instanceof Error ? err.message : 'Lỗi dịch thuật AI',
        });
      }
      return;
    }

    if (!isLive || wsRef.current?.readyState !== WebSocket.OPEN) {
      await startSession({ src, dst, captureAudio: false });
      setTimeout(() => {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'text.translate',
              text: clean,
              sourceLang: src,
              targetLang: dst,
              speakerLabel,
              isFinal: true,
            })
          );
        }
      }, 450);
      return;
    }

    wsRef.current.send(
      JSON.stringify({
        type: 'text.translate',
        text: clean,
        sourceLang: src,
        targetLang: dst,
        speakerLabel,
        isFinal: true,
      })
    );
  };

  const handleQuickSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickInput.trim()) return;
    void sendTextTurn(quickInput, sourceLang, targetLang);
    setQuickInput('');
  };

  const handleTryMedicalSample = () => {
    const sample = SAMPLE_MEDICAL_SENTENCES[sourceLang];
    void sendTextTurn(sample, sourceLang, targetLang, 'Diễn giả mẫu');
  };

  const handleToggleMute = () => {
    const next = !micMuted;
    setMicMuted(next);
    captureRef.current?.setMuted(next);
    if (next) {
      vadCollectorRef.current?.flushNow();
    }
  };

  const handleAudioConfigChange = (patch: AudioPaceChangePatch) => {
    const nextPreset = patch.speechPacePreset ?? speechPacePresetRef.current;
    const presetDefaults = resolveSpeechPresetValues(nextPreset);
    const nextSilence =
      patch.silencePauseMs ??
      (patch.speechPacePreset && patch.speechPacePreset !== 'custom'
        ? presetDefaults.silencePauseMs
        : silencePauseMsRef.current);
    const nextMaxUtterance =
      patch.maxUtteranceMs ??
      (patch.speechPacePreset && patch.speechPacePreset !== 'custom'
        ? presetDefaults.maxUtteranceMs
        : maxUtteranceMsRef.current);
    const nextNoise = patch.noiseSensitivity ?? noiseSensitivityRef.current;
    const nextTtsEnabled = patch.enableTts ?? enableTtsRef.current;
    const nextTtsRate = patch.ttsRate ?? ttsRateRef.current;
    const nextTtsVoice = patch.ttsVoice ?? ttsVoiceRef.current;

    const clamped = clampSpeechTimingConfig({
      speechPacePreset: nextPreset,
      silencePauseMs: nextSilence,
      maxUtteranceMs: nextMaxUtterance,
      noiseSensitivity: nextNoise,
      ttsRate: nextTtsRate,
    });

    setSpeechPacePreset(clamped.speechPacePreset);
    setSilencePauseMs(clamped.silencePauseMs);
    setMaxUtteranceMs(clamped.maxUtteranceMs);
    setNoiseSensitivity(clamped.noiseSensitivity);
    setEnableTts(nextTtsEnabled);
    setTtsRate(clamped.ttsRate);
    setTtsVoice(nextTtsVoice);

    speechPacePresetRef.current = clamped.speechPacePreset;
    silencePauseMsRef.current = clamped.silencePauseMs;
    maxUtteranceMsRef.current = clamped.maxUtteranceMs;
    noiseSensitivityRef.current = clamped.noiseSensitivity;
    enableTtsRef.current = nextTtsEnabled;
    ttsRateRef.current = clamped.ttsRate;
    ttsVoiceRef.current = nextTtsVoice;

    if (!nextTtsEnabled) {
      playerRef.current?.stopAll();
    }

    // Apply immediately to active VAD collector (Standalone mode)
    vadCollectorRef.current?.updateConfig({
      silencePauseMs: clamped.silencePauseMs,
      maxUtteranceMs: clamped.maxUtteranceMs,
      minSpeechMs: resolveSpeechPresetValues(clamped.speechPacePreset).minSpeechMs,
      noiseSensitivity: clamped.noiseSensitivity,
    });

    // Apply immediately to active Server WebSocket session (if open)
    if (
      wsRef.current?.readyState === WebSocket.OPEN &&
      (patch.speechPacePreset !== undefined ||
        patch.silencePauseMs !== undefined ||
        patch.maxUtteranceMs !== undefined ||
        patch.noiseSensitivity !== undefined)
    ) {
      wsRef.current.send(
        JSON.stringify({
          type: 'session.update_audio_config',
          silencePauseMs: clamped.silencePauseMs,
          maxUtteranceMs: clamped.maxUtteranceMs,
          noiseSensitivity: clamped.noiseSensitivity,
        })
      );
    }

    setSettings((prev) =>
      prev
        ? {
            ...prev,
            speechPacePreset: clamped.speechPacePreset,
            silencePauseMs: clamped.silencePauseMs,
            maxUtteranceMs: clamped.maxUtteranceMs,
            noiseSensitivity: clamped.noiseSensitivity,
            enableTts: nextTtsEnabled,
            ttsRate: clamped.ttsRate,
            ttsVoice: nextTtsVoice,
          }
        : prev
    );

    // Debounced persistence to Server / Standalone store when signed in
    if (currentUser) {
      if (audioSaveTimerRef.current !== null) {
        window.clearTimeout(audioSaveTimerRef.current);
      }
      audioSaveTimerRef.current = window.setTimeout(() => {
        void api
          .updateSettings({
            speechPacePreset: clamped.speechPacePreset,
            silencePauseMs: clamped.silencePauseMs,
            maxUtteranceMs: clamped.maxUtteranceMs,
            noiseSensitivity: clamped.noiseSensitivity,
            enableTts: nextTtsEnabled,
            ttsRate: clamped.ttsRate,
            ttsVoice: nextTtsVoice,
          })
          .then((saved) => setSettings(saved))
          .catch(() => undefined);
      }, 320);
    }
  };

  const handleRuntimeConfigChange = (patch: TranslationModePatch) => {
    const nextStt = patch.sttProvider ?? sttProviderRef.current;
    const nextGroqEnabled =
      patch.groqSttEnabled !== undefined ? patch.groqSttEnabled : groqSttEnabledRef.current;
    const nextGroqFallback =
      patch.groqSttAutoFallback !== undefined
        ? patch.groqSttAutoFallback
        : groqSttAutoFallbackRef.current;
    const nextSlowMs = clampSttSlowThresholdMs(
      patch.sttSlowThresholdMs ?? sttSlowThresholdMsRef.current
    );
    const nextQuality = patch.translationQualityMode ?? translationQualityModeRef.current;
    const nextSinglePass =
      patch.singlePassGeminiAudio !== undefined
        ? patch.singlePassGeminiAudio
        : singlePassGeminiAudioRef.current;
    const nextHotwords =
      patch.sessionHotwords !== undefined
        ? sanitizeSessionHotwords(patch.sessionHotwords)
        : sessionHotwordsRef.current;

    sttProviderRef.current = nextStt;
    groqSttEnabledRef.current = nextGroqEnabled;
    groqSttAutoFallbackRef.current = nextGroqFallback;
    sttSlowThresholdMsRef.current = nextSlowMs;
    translationQualityModeRef.current = nextQuality;
    singlePassGeminiAudioRef.current = nextSinglePass;
    sessionHotwordsRef.current = nextHotwords;

    setSttProvider(nextStt);
    setGroqSttEnabled(nextGroqEnabled);
    setGroqSttAutoFallback(nextGroqFallback);
    setSttSlowThresholdMs(nextSlowMs);
    setTranslationQualityMode(nextQuality);
    setSinglePassGeminiAudio(nextSinglePass);
    setSessionHotwords(nextHotwords);

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'session.update_runtime_config',
          sttProvider: nextStt,
          groqSttEnabled: nextGroqEnabled,
          groqSttAutoFallback: nextGroqFallback,
          sttSlowThresholdMs: nextSlowMs,
          translationQualityMode: nextQuality,
          singlePassGeminiAudio: nextSinglePass,
          sessionHotwords: nextHotwords,
        })
      );
    }

    setSettings((prev) =>
      prev
        ? {
            ...prev,
            sttProvider: nextStt,
            groqSttEnabled: nextGroqEnabled,
            groqSttAutoFallback: nextGroqFallback,
            sttSlowThresholdMs: nextSlowMs,
            translationQualityMode: nextQuality,
            singlePassGeminiAudio: nextSinglePass,
            sessionHotwords: nextHotwords,
          }
        : prev
    );

    if (currentUser) {
      void api
        .updateSettings({
          sttProvider: nextStt,
          groqSttEnabled: nextGroqEnabled,
          groqSttAutoFallback: nextGroqFallback,
          sttSlowThresholdMs: nextSlowMs,
          translationQualityMode: nextQuality,
          singlePassGeminiAudio: nextSinglePass,
          sessionHotwords: nextHotwords,
        })
        .then((saved) => setSettings(saved))
        .catch(() => undefined);
    }
  };

  // 2-Way Chrome Extension Sync (v1.8.0):
  // - Pushes account, AI settings, runtime key pool (authenticated only), hotwords & medical glossary to Extension.
  // - Receives live settings patches from Chrome Side Panel (Haiku/Sonnet/GPT-Astra, Groq Whisper, VAD pace, Hotwords).
  const extensionSyncHandlersRef = useRef<{
    pushSnapshot: () => Promise<void>;
    applyPatch: (patch: ExtensionToWebSettingsPatch) => void;
  }>({
    pushSnapshot: async () => undefined,
    applyPatch: () => undefined,
  });

  extensionSyncHandlersRef.current = {
    pushSnapshot: async () => {
      if (getNativeShellKind() !== 'extension') return;
      const latestSettings = settings ?? (await api.getSettings().catch(() => null));
      if (!latestSettings) return;
      const token = getAuthToken();
      const [terms, standaloneKeys] = await Promise.all([
        api.listTerms({ enabledOnly: true }).catch(() => []),
        runtimeMode === 'standalone' && token
          ? exportStandaloneKeyPoolForExtension(token).catch(() => ({}))
          : Promise.resolve(undefined),
      ]);
      const basePath = `${window.location.origin}${window.location.pathname.replace(/\/[^/]*\.html$/i, '/')}`;
      publishWebSyncSnapshot({
        syncedAt: Date.now(),
        webOrigin: window.location.origin,
        webUrl: basePath,
        runtimeMode,
        serverUrl: getStoredServerUrl(),
        authToken: token,
        user: currentUser,
        needsAdminSetup,
        settings: latestSettings,
        glossaryTerms: terms,
        standaloneKeys,
      });
    },
    applyPatch: (patch) => {
      const hasRuntimePatch =
        patch.sttProvider !== undefined ||
        patch.groqSttEnabled !== undefined ||
        patch.groqSttAutoFallback !== undefined ||
        patch.sttSlowThresholdMs !== undefined ||
        patch.translationQualityMode !== undefined ||
        patch.singlePassGeminiAudio !== undefined ||
        patch.sessionHotwords !== undefined;
      if (hasRuntimePatch) {
        handleRuntimeConfigChange({
          sttProvider: patch.sttProvider,
          groqSttEnabled: patch.groqSttEnabled,
          groqSttAutoFallback: patch.groqSttAutoFallback,
          sttSlowThresholdMs: patch.sttSlowThresholdMs,
          translationQualityMode: patch.translationQualityMode,
          singlePassGeminiAudio: patch.singlePassGeminiAudio,
          sessionHotwords: patch.sessionHotwords,
        });
      }
      const hasAudioPatch =
        patch.speechPacePreset !== undefined ||
        patch.silencePauseMs !== undefined ||
        patch.maxUtteranceMs !== undefined ||
        patch.noiseSensitivity !== undefined ||
        patch.enableTts !== undefined ||
        patch.ttsRate !== undefined;
      if (hasAudioPatch) {
        handleAudioConfigChange({
          speechPacePreset: patch.speechPacePreset,
          silencePauseMs: patch.silencePauseMs,
          maxUtteranceMs: patch.maxUtteranceMs,
          noiseSensitivity: patch.noiseSensitivity,
          enableTts: patch.enableTts,
          ttsRate: patch.ttsRate,
        });
      }
    },
  };

  useEffect(() => {
    const unsubShell = onExtensionBridgeChange(() => {
      setNativeShellKind(getNativeShellKind());
      void extensionSyncHandlersRef.current.pushSnapshot();
    });
    const unsubSync = attachExtensionSyncListener({
      onBridgeReady: () => {
        setNativeShellKind(getNativeShellKind());
        void extensionSyncHandlersRef.current.pushSnapshot();
      },
      onSyncRequested: () => {
        void extensionSyncHandlersRef.current.pushSnapshot();
      },
      onSettingsPatchFromExtension: (patch) => {
        extensionSyncHandlersRef.current.applyPatch(patch);
      },
    });
    const onSyncNeeded = () => {
      void extensionSyncHandlersRef.current.pushSnapshot();
    };
    window.addEventListener('nch:sync-extension-needed', onSyncNeeded);
    return () => {
      unsubShell();
      unsubSync();
      window.removeEventListener('nch:sync-extension-needed', onSyncNeeded);
    };
  }, []);

  useEffect(() => {
    if (nativeShellKind === 'extension' && settings) {
      void extensionSyncHandlersRef.current.pushSnapshot();
    }
  }, [nativeShellKind, settings, currentUser?.id, currentUser?.role, needsAdminSetup, runtimeMode]);

  const handleToggleTts = () => {
    handleAudioConfigChange({ enableTts: !enableTts });
  };

  const handleForceFlushTranslate = () => {
    if (!isLive) return;
    if (runtimeMode === 'standalone') {
      if (vadCollectorRef.current) {
        const emitted = vadCollectorRef.current.flushNow();
        if (emitted) {
          setPartialText({
            sourceText: 'Đang chốt câu & dịch ngay...',
            translatedText: '',
          });
        } else {
          setNotice({
            level: 'info',
            text: 'Chưa có đoạn âm thanh nào đang chờ ngắt — hãy nói vào Micro rồi bấm "Ngắt & Dịch ngay" (hoặc phím Space).',
          });
        }
      } else if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'audio.commit' }));
      }
      return;
    }

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'audio.commit' }));
      setPartialText({
        sourceText: 'Đang chốt câu & dịch ngay...',
        translatedText: '',
      });
    }
  };

  useEffect(() => {
    if (!isLive || tab !== 'cabin' || authModalMode || showQrModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() ?? '';
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        tag === 'A' ||
        target?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      handleForceFlushTranslate();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLive, tab, authModalMode, showQrModal, runtimeMode]);

  const activeTwoWayDirection: 'vi_to_foreign' | 'foreign_to_vi' =
    sourceLang === 'vi' ? 'vi_to_foreign' : 'foreign_to_vi';

  const handleStartTwoWaySide = (dir: 'vi_to_foreign' | 'foreign_to_vi') => {
    const src: LanguageCode = dir === 'vi_to_foreign' ? 'vi' : foreignLang;
    const dst: LanguageCode = dir === 'vi_to_foreign' ? foreignLang : 'vi';
    sourceLangRef.current = src;
    targetLangRef.current = dst;
    setSourceLang(src);
    setTargetLang(dst);
    void startSession({ mode: 'two_way', src, dst, captureAudio: true });
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Activity size={22} strokeWidth={2.5} />
          </div>
          <div>
            <h1 className="brand-title">NCH-AgentTranslate</h1>
            <p className="brand-subtitle">Hệ thống Phiên dịch AI Y tế Real-time</p>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Điều hướng chính">
          <button
            id="nav-cabin"
            type="button"
            className={`nav-tab ${tab === 'cabin' ? 'nav-tab--active' : ''}`}
            onClick={() => setTab('cabin')}
          >
            <Radio size={15} /> Phiên dịch Cabin
          </button>
          <button
            id="nav-twoway"
            type="button"
            className={`nav-tab ${tab === 'twoway' ? 'nav-tab--active' : ''}`}
            onClick={() => setTab('twoway')}
          >
            <MessageSquare size={15} /> Hội thoại 2 chiều
          </button>
          <button
            id="nav-glossary"
            type="button"
            className={`nav-tab ${tab === 'glossary' ? 'nav-tab--active' : ''}`}
            onClick={() => setTab('glossary')}
          >
            <BookOpen size={15} /> Từ điển Y khoa
          </button>
          <button
            id="nav-history"
            type="button"
            className={`nav-tab ${tab === 'history' ? 'nav-tab--active' : ''}`}
            onClick={() => setTab('history')}
          >
            <History size={15} /> Lịch sử & Biên bản
          </button>
          {currentUser?.role === 'admin' && (
            <button
              id="nav-admin"
              type="button"
              className={`nav-tab ${tab === 'admin' ? 'nav-tab--active' : ''}`}
              onClick={() => setTab('admin')}
            >
              <Shield size={15} /> Quản trị
            </button>
          )}
        </nav>

        <div className="topbar-right">
          <button
            id="btn-engine-badge"
            type="button"
            className="engine-badge"
            onClick={() => setTab('settings')}
            title="Nhấn để chuyển đổi giữa Gemini, OpenAI GPT, Claude, Grok"
          >
            <Sparkles size={14} />
            {activeProviderLabel}
          </button>

          <span
            className={`status-chip ${serverOnline ? '' : 'status-chip--offline'}`}
            title={
              runtimeMode === 'standalone'
                ? nativeShellKind === 'desktop'
                  ? 'Ứng dụng Desktop Windows/macOS — kết nối Native HTTP không bị chặn CORS'
                  : nativeShellKind === 'mobile'
                    ? 'Ứng dụng Mobile Android/iOS — kết nối Native HTTP không bị chặn CORS'
                    : nativeShellKind === 'extension'
                      ? 'Chrome Extension NCH-AgentTranslate — kết nối trực tiếp không bị chặn CORS & đồng bộ 2 chiều'
                      : 'Đang chạy trên Trình duyệt Web (GitHub Pages)'
                : 'Trạng thái máy chủ trung tâm'
            }
          >
            {serverOnline ? <Wifi size={13} /> : <WifiOff size={13} />}
            {serverOnline
              ? lastLatencyMs
                ? `${lastLatencyMs}ms · Kết nối tốt`
                : runtimeMode === 'standalone'
                  ? nativeShellKind === 'desktop'
                    ? 'Ứng dụng Desktop (Không CORS)'
                    : nativeShellKind === 'mobile'
                      ? 'Ứng dụng Mobile (Không CORS)'
                      : nativeShellKind === 'extension'
                        ? 'Chrome Extension (Không CORS)'
                        : 'Chạy trên Web (Trình duyệt)'
                  : 'Máy chủ sẵn sàng'
              : 'Mất kết nối server'}
          </span>

          {currentUser ? (
            <div className="user-pill">
              <strong style={{ fontSize: 12.5 }}>{currentUser.displayName}</strong>
              <span
                className={`role-badge ${
                  currentUser.role === 'admin'
                    ? 'role-badge--admin'
                    : currentUser.role === 'editor'
                      ? 'role-badge--editor'
                      : 'role-badge--viewer'
                }`}
              >
                {currentUser.role === 'admin'
                  ? 'Quản trị'
                  : currentUser.role === 'editor'
                    ? 'Biên tập viên'
                    : 'Thành viên'}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                title="Đổi mật khẩu"
                onClick={() => setAuthModalMode('change_password')}
              >
                <KeyRound size={13} />
              </button>
              <button
                id="btn-logout"
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                title="Đăng xuất"
                onClick={() => void handleLogout()}
              >
                <LogOut size={13} />
              </button>
            </div>
          ) : (
            <button
              id="btn-open-login"
              type="button"
              className="btn btn--sm"
              onClick={() => setAuthModalMode(needsAdminSetup ? 'setup_admin' : 'login')}
            >
              <LogIn size={14} /> {needsAdminSetup ? 'Thiết lập Quản trị' : 'Đăng nhập'}
            </button>
          )}

          <button
            id="nav-settings"
            type="button"
            className="icon-btn"
            title="Cài đặt AI & Hệ thống"
            onClick={() => setTab('settings')}
          >
            <Settings size={17} />
          </button>
        </div>
      </header>

      <main className="main-container">
        {currentUser?.mustChangePassword && (
          <div className="notice-banner notice-banner--warning">
            <span>
              <strong>Bảo mật tài khoản Quản trị:</strong> Tài khoản đang yêu cầu đặt mật khẩu mạnh riêng để bảo vệ hệ thống.
            </span>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setAuthModalMode('change_password')}
            >
              <KeyRound size={14} /> Đổi mật khẩu ngay
            </button>
          </div>
        )}

        {notice && (
          <div
            className={`notice-banner ${
              notice.level === 'warning'
                ? 'notice-banner--warning'
                : notice.level === 'error'
                  ? 'notice-banner--error'
                  : ''
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} onClick={() => setNotice(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        {!currentUser && needsAdminSetup && (
          <div className="notice-banner notice-banner--warning">
            <span>
              <strong>Khởi tạo lần đầu chưa hoàn tất:</strong> Hệ thống chưa có tài khoản Quản trị viên
              (không dùng mật khẩu mặc định công khai). Hãy tự đặt tên đăng nhập và mật khẩu mạnh riêng
              cho chủ sở hữu để kích hoạt hệ thống.
            </span>
            <button
              id="btn-banner-setup-admin"
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setAuthModalMode('setup_admin')}
            >
              <Shield size={13} /> Thiết lập Quản trị lần đầu
            </button>
          </div>
        )}

        {!currentUser && !needsAdminSetup && (tab === 'cabin' || tab === 'twoway') && (
          <div className="notice-banner notice-banner--warning">
            <span>
              <strong>Chưa đăng nhập tài khoản:</strong> Người dùng chưa đăng nhập không thể sử dụng{' '}
              <strong>API Quản trị mặc định</strong> và không thể thêm{' '}
              <strong>API User bổ sung</strong>. Vui lòng đăng nhập tài khoản do Quản trị viên cấp để
              bắt đầu phiên dịch AI.
            </span>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setAuthModalMode('login')}
            >
              <LogIn size={13} /> Đăng nhập ngay
            </button>
          </div>
        )}

        {tab === 'cabin' && (
          <>
            <section className="control-card" aria-label="Bảng điều khiển phiên dịch">
              <div className="lang-group">
                <div className="lang-pair-box">
                  <select
                    id="select-source-lang"
                    className="lang-select"
                    value={sourceLang}
                    onChange={(e) => {
                      const val = e.target.value as LanguageCode;
                      const nextDst = val === targetLang ? (val === 'vi' ? 'en' : 'vi') : targetLang;
                      applyLanguageDirection(val, nextDst);
                    }}
                  >
                    {Object.values(LANGUAGES).map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.nativeName} ({l.shortCode})
                      </option>
                    ))}
                  </select>

                  <button
                    id="btn-swap-lang"
                    type="button"
                    className="swap-btn"
                    title="Đảo chiều ngôn ngữ dịch"
                    onClick={handleSwapDirection}
                  >
                    <ArrowLeftRight size={15} />
                  </button>

                  <select
                    id="select-target-lang"
                    className="lang-select"
                    value={targetLang}
                    onChange={(e) => {
                      const val = e.target.value as LanguageCode;
                      const nextSrc = val === sourceLang ? (val === 'vi' ? 'en' : 'vi') : sourceLang;
                      applyLanguageDirection(nextSrc, val);
                    }}
                  >
                    {Object.values(LANGUAGES).map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.nativeName} ({l.shortCode})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="quick-lang-pills" aria-label="Chọn nhanh ngôn ngữ nước ngoài">
                  {FOREIGN_LANGUAGES.map((code) => (
                    <button
                      key={code}
                      id={`pill-lang-${code}`}
                      type="button"
                      className={`lang-pill ${foreignLang === code ? 'lang-pill--active' : ''}`}
                      onClick={() => handleQuickForeignSelect(code)}
                    >
                      {LANGUAGES[code].shortCode}
                    </button>
                  ))}
                </div>
              </div>

              <div className="device-stack">
                <div className="input-pill-row">
                  <Mic size={15} color="#0f766e" />
                  <select
                    id="select-audio-device"
                    value={selectedDeviceId}
                    disabled={audioSourceMode === 'system_audio'}
                    onChange={(e) => setSelectedDeviceId(e.target.value)}
                  >
                    <option value="">Micro / Bàn Mixer hội trường (Mặc định)</option>
                    {devices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                  <button
                    id="btn-toggle-system-audio"
                    type="button"
                    className={`system-audio-btn ${
                      audioSourceMode === 'system_audio' ? 'system-audio-btn--active' : ''
                    }`}
                    title="Thu âm trực tiếp từ cuộc họp Zoom, MS Teams hoặc Google Meet"
                    onClick={() =>
                      setAudioSourceMode((m) =>
                        m === 'microphone' ? 'system_audio' : 'microphone'
                      )
                    }
                  >
                    <Monitor size={13} />
                    {audioSourceMode === 'system_audio' ? 'Đang chọn Zoom/Teams' : 'Zoom / Teams'}
                  </button>
                </div>

                <div
                  className="input-pill-row"
                  style={{ cursor: 'pointer' }}
                  onClick={() => setTab('glossary')}
                  title="Nhấn để bật/tắt chuyên khoa hoặc nhập file Excel từ điển"
                >
                  <BookOpen size={15} color="#0f766e" />
                  <span style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>
                    Nhi khoa & Hồi sức ({enabledTermCount} thuật ngữ đang áp dụng)
                  </span>
                </div>
              </div>

              <div className="live-actions-group">
                {isLive ? (
                  <>
                    <button
                      id="btn-stop-live"
                      type="button"
                      className="btn-primary-live btn-primary-live--stop"
                      onClick={stopSession}
                    >
                      <span className="live-dot" />
                      <Square size={14} /> Dừng phiên dịch
                    </button>
                    <button
                      id="btn-flush-translate-now"
                      type="button"
                      className="btn btn--sm btn-flush-now"
                      onClick={handleForceFlushTranslate}
                      title="Chốt ngay đoạn âm thanh đang thu để dịch tức thì không cần chờ ngắt nghỉ (phím tắt: Space)"
                    >
                      <Zap size={14} />
                      <span>Ngắt & Dịch ngay</span>
                      <span className="kbd-hint">Space</span>
                    </button>
                  </>
                ) : (
                  <button
                    id="btn-start-live"
                    type="button"
                    className="btn-primary-live"
                    onClick={() => void startSession({ mode: 'cabin', captureAudio: true })}
                  >
                    <Mic size={16} /> Bắt đầu phiên dịch
                  </button>
                )}

                <div
                  className="waveform-wrap"
                  title="Sóng âm Micro & vạch đỏ ngưỡng lọc ồn nền"
                >
                  <div className={`waveform ${isLive ? '' : 'waveform--idle'}`} aria-hidden="true">
                    {waveBars.map((level, idx) => (
                      <span
                        key={idx}
                        className="waveform-bar"
                        style={{ height: `${Math.round(level * 28)}px` }}
                      />
                    ))}
                  </div>
                  <div className="waveform-threshold-line" aria-hidden="true">
                    <div
                      className={`waveform-threshold-fill ${
                        audioMetrics?.speaking ? 'waveform-threshold-fill--active' : ''
                      }`}
                      style={{
                        width: `${
                          isLive
                            ? Math.min(100, Math.round(((audioMetrics?.rms ?? 0) / 0.12) * 100))
                            : 0
                        }%`,
                      }}
                    />
                    <div
                      className="waveform-threshold-marker"
                      style={{
                        left: `${Math.min(
                          95,
                          Math.max(
                            5,
                            Math.round(
                              ((audioMetrics?.threshold ??
                                getNoiseSensitivityThresholds(noiseSensitivity).minOnsetRms) /
                                0.12) *
                                100
                            )
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>

                <AudioPacePopover
                  speechPacePreset={speechPacePreset}
                  silencePauseMs={silencePauseMs}
                  maxUtteranceMs={maxUtteranceMs}
                  noiseSensitivity={noiseSensitivity}
                  enableTts={enableTts}
                  ttsRate={ttsRate}
                  ttsVoice={ttsVoice}
                  targetLang={targetLang}
                  isLive={isLive}
                  audioMetrics={audioMetrics}
                  onChange={handleAudioConfigChange}
                  onTestVoice={(sample) => {
                    playerRef.current?.stopAll();
                    playerRef.current?.speakText(sample, targetLang, ttsRate, ttsVoice);
                  }}
                />

                {(() => {
                  const preferredProvider: AIProviderId =
                    settings?.engineMode === 'expert_pipeline'
                      ? settings.translationProvider
                      : settings?.liveProvider ?? 'gemini';
                  let activeProvider: AIProviderId = preferredProvider;
                  if (settings) {
                    const preferredStatus = settings.providers[preferredProvider];
                    const hasPreferred =
                      (preferredStatus?.effectiveSource &&
                        preferredStatus.effectiveSource !== 'none') ||
                      Boolean(preferredStatus?.hasServerKey);
                    if (!hasPreferred) {
                      const fallbackOrder: AIProviderId[] = [
                        'custom',
                        'claude',
                        'openai',
                        'gemini',
                        'grok',
                        'groq',
                      ];
                      const found = fallbackOrder.find((pid) => {
                        const st = settings.providers[pid];
                        return (
                          (st?.effectiveSource && st.effectiveSource !== 'none') ||
                          Boolean(st?.hasServerKey)
                        );
                      });
                      if (found) activeProvider = found;
                    }
                  }
                  const activeProviderConfig = settings?.providers[activeProvider];
                  const hasGroqKey = Boolean(
                    (settings?.providers.groq?.effectiveSource &&
                      settings.providers.groq.effectiveSource !== 'none') ||
                      settings?.providers.groq?.hasServerKey
                  );
                  return (
                    <TranslationModePopover
                      translationProvider={activeProvider}
                      configuredModel={
                        activeProviderConfig?.model ||
                        AI_PROVIDER_CATALOG[activeProvider].defaultTextModel
                      }
                      configuredBaseUrl={activeProviderConfig?.baseUrl}
                      translationQualityMode={translationQualityMode}
                      sttProvider={sttProvider}
                      groqSttEnabled={groqSttEnabled}
                      groqSttAutoFallback={groqSttAutoFallback}
                      sttSlowThresholdMs={sttSlowThresholdMs}
                      singlePassGeminiAudio={singlePassGeminiAudio}
                      sessionHotwords={sessionHotwords}
                      hasGroqKey={hasGroqKey}
                      isLive={isLive}
                      onChange={handleRuntimeConfigChange}
                    />
                  );
                })()}

                <DisplayCustomizePopover
                  prefs={displayPrefs}
                  customPresets={customDisplayPresets}
                  onChange={handleDisplayPrefsChange}
                  onApplyPreset={handleApplyDisplayPreset}
                  onSaveCustomPreset={handleSaveCustomPreset}
                  onDeleteCustomPreset={handleDeleteCustomPreset}
                  onOpenPresenterWindow={handleOpenPresenterWindow}
                />

                <button
                  type="button"
                  className="icon-btn"
                  title={micMuted ? 'Bật lại Micro' : 'Tạm tắt Micro'}
                  onClick={handleToggleMute}
                  disabled={!isLive}
                >
                  {micMuted ? <MicOff size={16} color="#dc2626" /> : <Mic size={16} />}
                </button>

                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--ink-secondary)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={autoScroll}
                    onChange={(e) => setAutoScroll(e.target.checked)}
                  />
                  Tự động cuộn
                </label>
              </div>
            </section>

            {(() => {
              const orderedSegments =
                displayPrefs.order === 'newest_top' ? [...segments].reverse() : segments;
              const targetTextStyle: React.CSSProperties = {
                fontSize: `${displayPrefs.cabinFontSizePx}px`,
                lineHeight: displayPrefs.lineHeight,
                fontWeight: displayPrefs.fontWeight === 'normal' ? 500 : 700,
                textAlign: displayPrefs.textAlign,
              };
              const sourceTextStyle: React.CSSProperties = {
                lineHeight: displayPrefs.lineHeight,
                textAlign: displayPrefs.textAlign,
              };
              const panelColorClass = `transcript-panel--${displayPrefs.cabinColorPreset}`;
              const bumpCabinFont = (delta: number) =>
                handleDisplayPrefsChange({
                  cabinFontSizePx: Math.max(
                    CABIN_FONT_SIZE_MIN,
                    Math.min(CABIN_FONT_SIZE_MAX, displayPrefs.cabinFontSizePx + delta)
                  ),
                  activePresetId: undefined,
                });

              if (displayPrefs.layout === 'lower_third') {
                const recent = segments.slice(-displayPrefs.ledMaxSegments);
                const lowerOrdered =
                  displayPrefs.order === 'newest_top' ? [...recent].reverse() : recent;
                const isChroma = displayPrefs.lowerThirdBg === 'chroma_green';
                return (
                  <section
                    className={`lower-third-stage ${isChroma ? 'lower-third-stage--chroma' : ''}`}
                    aria-label="Thanh phụ đề Lower-Third"
                  >
                    <div className="lower-third-stage-bar">
                      <span>
                        <strong>Lower-Third · {LANGUAGES[sourceLang].shortCode} → {LANGUAGES[targetLang].shortCode}</strong>
                        {' · '}
                        {isChroma ? 'Nền Chroma Key (#00B140 cho OBS / Livestream)' : 'Nền tối mờ hội trường'}
                      </span>
                      <div className="panel-header-tools">
                        <button
                          type="button"
                          className="panel-font-btn"
                          onClick={() =>
                            handleDisplayPrefsChange({
                              lowerThirdBg: isChroma ? 'translucent_dark' : 'chroma_green',
                              ...(isChroma ? {} : { ledColorPreset: 'chroma_green' }),
                              activePresetId: undefined,
                            })
                          }
                        >
                          {isChroma ? 'Chuyển nền tối mờ' : 'Bật Chroma Key xanh lá'}
                        </button>
                        <button
                          id="btn-cabin-font-dec"
                          type="button"
                          className="panel-font-btn"
                          title="Giảm cỡ chữ"
                          onClick={() => bumpCabinFont(-2)}
                        >
                          A-
                        </button>
                        <span className="panel-timer">{displayPrefs.cabinFontSizePx}px</span>
                        <button
                          id="btn-cabin-font-inc"
                          type="button"
                          className="panel-font-btn"
                          title="Tăng cỡ chữ"
                          onClick={() => bumpCabinFont(2)}
                        >
                          A+
                        </button>
                      </div>
                    </div>

                    <div className="lower-third-stage-dock">
                      {lowerOrdered.length === 0 && !partialText ? (
                        <div style={{ textAlign: displayPrefs.textAlign, opacity: 0.72, fontSize: 20 }}>
                          Thanh phụ đề Lower-Third sẵn sàng — phụ đề dịch sẽ xuất hiện tại đây ({displayPrefs.ledMaxSegments} dòng gần nhất).
                        </div>
                      ) : (
                        <>
                          {displayPrefs.order === 'newest_top' && partialText?.translatedText && (
                            <div style={{ ...targetTextStyle, color: '#ffffff', opacity: 0.82, fontStyle: 'italic' }}>
                              {partialText.translatedText}
                            </div>
                          )}
                          {lowerOrdered.map((seg, idx) => (
                            <div
                              key={seg.id}
                              style={{
                                opacity:
                                  (displayPrefs.order === 'newest_top' ? idx === 0 : idx === lowerOrdered.length - 1)
                                    ? 1
                                    : 0.68,
                              }}
                            >
                              {displayPrefs.ledShowSource && seg.sourceText && (
                                <p className="stacked-source-line" style={{ textAlign: displayPrefs.textAlign, color: '#cbd5e1' }}>
                                  {seg.sourceText}
                                </p>
                              )}
                              <p className="segment-target-text" style={{ ...targetTextStyle, color: '#ffffff' }}>
                                {renderHighlightedMedicalText(
                                  seg.translatedText,
                                  seg.matchedTerms,
                                  'target',
                                  (t) => setSelectedTermId(t.termId)
                                )}
                              </p>
                            </div>
                          ))}
                          {displayPrefs.order === 'newest_bottom' && partialText?.translatedText && (
                            <div style={{ ...targetTextStyle, color: '#ffffff', opacity: 0.82, fontStyle: 'italic' }}>
                              {partialText.translatedText}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </section>
                );
              }

              const showSourcePanel =
                displayPrefs.layout === 'three_col' || displayPrefs.layout === 'two_col';
              const showGlossarySidebar = displayPrefs.layout === 'three_col';
              const isStacked = displayPrefs.layout === 'stacked_bilingual';

              return (
                <section
                  className={`stage-grid stage-grid--${displayPrefs.layout}`}
                  aria-label="Khung phiên dịch song ngữ"
                >
                  {/* Left: Source Language */}
                  {showSourcePanel && (
                    <div className="transcript-panel">
                      <div className="panel-header panel-header--source">
                        <span>
                          Ngôn ngữ gốc ({LANGUAGES[sourceLang].nativeName})
                        </span>
                        <span className="panel-timer">{formatDuration(elapsedSec)}</span>
                      </div>
                      <div ref={sourceScrollRef} className="transcript-body">
                        {segments.length === 0 && !partialText ? (
                          <div className="transcript-empty">
                            <Mic size={28} color="#94a3b8" />
                            <h3>Chưa có tín hiệu giọng nói</h3>
                            <p>
                              Nhấn <strong>"Bắt đầu phiên dịch"</strong> để thu âm từ Micro / Bàn Mixer / Zoom, hoặc bấm <strong>"Dịch câu y khoa mẫu"</strong> bên dưới để xem thử ngay.
                            </p>
                          </div>
                        ) : (
                          <>
                            {displayPrefs.order === 'newest_top' && partialText?.sourceText && (
                              <article className="segment-item segment-partial">
                                <p className="segment-source-text" style={sourceTextStyle}>
                                  {partialText.sourceText}
                                </p>
                              </article>
                            )}
                            {orderedSegments.map((seg) => (
                              <article key={seg.id} className="segment-item">
                                <p className="segment-source-text" style={sourceTextStyle}>
                                  {renderHighlightedMedicalText(
                                    seg.sourceText,
                                    seg.matchedTerms,
                                    'source',
                                    (t) => setSelectedTermId(t.termId)
                                  )}
                                </p>
                                <div className="segment-meta">
                                  <span className="segment-speaker-badge">#{seg.sequence}</span>
                                  <span>{new Date(seg.timestampMs).toTimeString().slice(0, 8)}</span>
                                  <span className="segment-live-pill">
                                    {LANGUAGES[seg.sourceLang].shortCode}
                                  </span>
                                  {seg.speakerLabel && (
                                    <span className="segment-speaker-badge">{seg.speakerLabel}</span>
                                  )}
                                </div>
                              </article>
                            ))}
                            {displayPrefs.order === 'newest_bottom' && partialText?.sourceText && (
                              <article className="segment-item segment-partial">
                                <p className="segment-source-text" style={sourceTextStyle}>
                                  {partialText.sourceText}
                                </p>
                              </article>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Center / Main: Translated Output (High-Readability Text with instant A-/A+) */}
                  <div className={`transcript-panel ${panelColorClass}`}>
                    <div className="panel-header panel-header--target">
                      <span>
                        {isStacked
                          ? `Song ngữ xếp dọc (${LANGUAGES[sourceLang].shortCode} → ${LANGUAGES[targetLang].nameVi})`
                          : `Bản dịch ${LANGUAGES[targetLang].nameVi}`}
                      </span>
                      <div className="panel-header-tools">
                        <span className="panel-timer">
                          {segments.length} đoạn
                          {!showSourcePanel ? ` · ${formatDuration(elapsedSec)}` : ''}
                        </span>
                        <button
                          id="btn-cabin-font-dec"
                          type="button"
                          className="panel-font-btn"
                          title="Thu nhỏ chữ bản dịch (A-)"
                          onClick={() => bumpCabinFont(-2)}
                        >
                          A-
                        </button>
                        <span className="panel-timer">{displayPrefs.cabinFontSizePx}px</span>
                        <button
                          id="btn-cabin-font-inc"
                          type="button"
                          className="panel-font-btn"
                          title="Phóng to chữ bản dịch (A+)"
                          onClick={() => bumpCabinFont(2)}
                        >
                          A+
                        </button>
                      </div>
                    </div>
                    <div ref={targetScrollRef} className="transcript-body">
                      {segments.length === 0 && !partialText ? (
                        <div className="transcript-empty">
                          <Sparkles size={28} color="#0d9488" />
                          <h3>Bản dịch Y khoa sẽ hiển thị tại đây</h3>
                          <p>
                            Thuật ngữ thuộc bộ từ điển <strong>Nhi khoa & Hồi sức</strong> sẽ được tự động ưu tiên dịch chuẩn và tô sáng để bác sĩ dễ theo dõi.
                          </p>
                        </div>
                      ) : (
                        <>
                          {displayPrefs.order === 'newest_top' &&
                            (partialText?.translatedText || (isStacked && partialText?.sourceText)) && (
                              <article className="segment-item segment-partial">
                                {isStacked && partialText?.sourceText && (
                                  <p className="stacked-source-line" style={sourceTextStyle}>
                                    {partialText.sourceText}
                                  </p>
                                )}
                                {partialText?.translatedText && (
                                  <p className="segment-target-text" style={targetTextStyle}>
                                    {partialText.translatedText}
                                  </p>
                                )}
                              </article>
                            )}
                          {orderedSegments.map((seg) => (
                            <article key={seg.id} className="segment-item">
                              {isStacked && seg.sourceText && (
                                <p className="stacked-source-line" style={sourceTextStyle}>
                                  {renderHighlightedMedicalText(
                                    seg.sourceText,
                                    seg.matchedTerms,
                                    'source',
                                    (t) => setSelectedTermId(t.termId)
                                  )}
                                </p>
                              )}
                              <p className="segment-target-text" style={targetTextStyle}>
                                {renderHighlightedMedicalText(
                                  seg.translatedText,
                                  seg.matchedTerms,
                                  'target',
                                  (t) => setSelectedTermId(t.termId)
                                )}
                              </p>
                              <div className="segment-meta">
                                <span className="segment-speaker-badge">#{seg.sequence}</span>
                                <span>{new Date(seg.timestampMs).toTimeString().slice(0, 8)}</span>
                                <span className="segment-live-pill">
                                  {LANGUAGES[seg.sourceLang].shortCode} → {LANGUAGES[seg.targetLang].shortCode}
                                </span>
                                {seg.speakerLabel && (
                                  <span className="segment-speaker-badge">{seg.speakerLabel}</span>
                                )}
                              </div>
                              {seg.matchedTerms.length > 0 && (
                                <div className="term-chip-row">
                                  {seg.matchedTerms.map((m) => (
                                    <span
                                      key={m.termId}
                                      className="term-chip"
                                      style={{ cursor: 'pointer' }}
                                      onClick={() => setSelectedTermId(m.termId)}
                                    >
                                      {m.abbreviation || m.sourceTerm} → {m.vietnameseTerm}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </article>
                          ))}
                          {displayPrefs.order === 'newest_bottom' &&
                            (partialText?.translatedText || (isStacked && partialText?.sourceText)) && (
                              <article className="segment-item segment-partial">
                                {isStacked && partialText?.sourceText && (
                                  <p className="stacked-source-line" style={sourceTextStyle}>
                                    {partialText.sourceText}
                                  </p>
                                )}
                                {partialText?.translatedText && (
                                  <p className="segment-target-text" style={targetTextStyle}>
                                    {partialText.translatedText}
                                  </p>
                                )}
                              </article>
                            )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Right: Live Detected Medical Glossary Sidebar */}
                  {showGlossarySidebar && (
                    <aside className="glossary-sidebar" aria-label="Thuật ngữ Y khoa đang áp dụng">
                      <div className="panel-header panel-header--glossary">
                        <span>Từ điển Y khoa đang áp dụng</span>
                        <span className="term-chip">{detectedTerms.length} phát hiện</span>
                      </div>
                      <div className="sidebar-search">
                        <div className="search-input-wrap">
                          <Search size={14} color="#64748b" />
                          <input
                            placeholder="Lọc thuật ngữ đã xuất hiện..."
                            value={glossarySearch}
                            onChange={(e) => setGlossarySearch(e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="glossary-card-list">
                        {detectedTerms.length === 0 ? (
                          <div style={{ padding: '18px 8px', fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.55 }}>
                            Khi diễn giả nhắc tới các thuật ngữ Y khoa trong bộ từ điển ({enabledTermCount} từ đang bật), thẻ giải nghĩa nhanh sẽ xuất hiện tự động tại đây.
                          </div>
                        ) : (
                          detectedTerms.map((term) => (
                            <div
                              key={term.termId}
                              className={`glossary-hit-card ${
                                selectedTermId === term.termId ? 'glossary-hit-card--selected' : ''
                              }`}
                              onClick={() => setSelectedTermId(term.termId)}
                            >
                              <p className="glossary-hit-source">
                                {term.sourceTerm}
                                {term.abbreviation ? ` (${term.abbreviation})` : ''}
                              </p>
                              <p className="glossary-hit-target">→ {term.vietnameseTerm}</p>
                              {term.notes && <p className="glossary-hit-note">{term.notes}</p>}
                            </div>
                          ))
                        )}
                      </div>
                    </aside>
                  )}
                </section>
              );
            })()}

            {/* Quick text input & instant medical conference demo */}
            <form className="quick-input-bar" onSubmit={handleQuickSubmit}>
              <input
                id="input-quick-translate"
                className="quick-input-field"
                value={quickInput}
                onChange={(e) => setQuickInput(e.target.value)}
                placeholder={`Nhập nhanh câu bằng ${LANGUAGES[sourceLang].nameVi} để dịch thử ngay (hoặc nói vào Micro phía trên)...`}
              />
              <button id="btn-quick-send" type="submit" className="btn btn--primary btn--sm">
                <Send size={14} /> Dịch ngay
              </button>
              <button
                id="btn-try-sample"
                type="button"
                className="btn btn--sm"
                onClick={handleTryMedicalSample}
              >
                <Sparkles size={14} /> Dịch câu y khoa mẫu ({LANGUAGES[sourceLang].shortCode})
              </button>
            </form>

            <footer className="bottom-bar">
              <div className="bottom-meta">
                <span>
                  Trạng thái: <strong>{isLive ? 'Đang phiên dịch trực tiếp' : 'Sẵn sàng'}</strong>
                </span>
                {lastLatencyMs && <span>• Độ trễ: {(lastLatencyMs / 1000).toFixed(2)}s</span>}
                {roomCode && <span>• Phòng QR: <strong>{roomCode}</strong> ({viewerCount} người xem)</span>}
              </div>

              <div className="bottom-actions">
                <button
                  id="btn-open-led"
                  type="button"
                  className="btn"
                  onClick={() => setShowLed(true)}
                >
                  <Maximize2 size={15} /> Phóng to màn hình chiếu LED
                </button>

                <button
                  id="btn-open-presenter-window"
                  type="button"
                  className="btn"
                  onClick={handleOpenPresenterWindow}
                  title="Mở cửa sổ trình chiếu độc lập để kéo sang màn hình thứ 2 / Máy chiếu / TV HDMI"
                >
                  <ExternalLink size={15} /> Mở màn hình chiếu rời
                </button>

                <button
                  id="btn-open-qr"
                  type="button"
                  className="btn"
                  disabled={!roomCode}
                  title={
                    roomCode
                      ? 'Mở mã QR cho đại biểu hội trường quét xem trên điện thoại'
                      : 'Hãy bấm "Bắt đầu phiên dịch" để tạo mã phòng QR hội trường'
                  }
                  onClick={() => setShowQrModal(true)}
                >
                  <QrCode size={15} /> Mã QR Hội trường
                </button>

                <button
                  id="btn-toggle-tts"
                  type="button"
                  className={`btn ${enableTts ? 'btn--active-toggle' : ''}`}
                  onClick={handleToggleTts}
                >
                  {enableTts ? <Volume2 size={15} /> : <VolumeX size={15} />}
                  Đọc giọng nói ({enableTts ? 'Bật' : 'Tắt'})
                </button>

                {sessionId ? (
                  <button
                    id="btn-download-current-docx"
                    type="button"
                    className="btn"
                    onClick={() => api.downloadSessionExport(sessionId, 'docx')}
                  >
                    <Download size={15} /> Xuất biên bản Word
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setTab('history')}
                  >
                    <Download size={15} /> Xuất biên bản Word/PDF
                  </button>
                )}
              </div>
            </footer>
          </>
        )}

        {tab === 'twoway' && (
          <TwoWayView
            foreignLang={foreignLang}
            onChangeForeignLang={handleQuickForeignSelect}
            isLive={isLive}
            activeDirection={activeTwoWayDirection}
            onStartSide={handleStartTwoWaySide}
            onStop={stopSession}
            onSendManualTurn={(txt, src, dst, label) => void sendTextTurn(txt, src, dst, label)}
            segments={segments}
            partialText={partialText}
            onSpeakText={(txt, lang) =>
              playerRef.current?.speakText(txt, lang, ttsRateRef.current, ttsVoiceRef.current)
            }
            onSelectTerm={(t) => setSelectedTermId(t.termId)}
          />
        )}

        {tab === 'glossary' && (
          <GlossaryView
            categories={categories}
            currentUser={currentUser}
            onOpenLogin={() => setAuthModalMode(needsAdminSetup ? 'setup_admin' : 'login')}
            onChanged={() => void loadInitialData()}
          />
        )}

        {tab === 'history' && <HistoryView settings={settings} />}

        {tab === 'admin' && currentUser?.role === 'admin' && (
          <AdminView
            currentUser={currentUser}
            settings={settings}
            onSettingsUpdated={(next) => {
              setSettings(next);
              syncAudioStateFromSettings(next);
            }}
            onGlossaryChanged={() => void loadInitialData()}
          />
        )}

        {tab === 'settings' && settings && (
          <SettingsView
            settings={settings}
            currentUser={currentUser}
            onOpenLogin={() => setAuthModalMode(needsAdminSetup ? 'setup_admin' : 'login')}
            onUpdated={(next) => {
              setSettings(next);
              syncAudioStateFromSettings(next);
            }}
          />
        )}
      </main>

      {showLed && (
        <LedProjectionOverlay
          sourceLang={sourceLang}
          targetLang={targetLang}
          segments={segments}
          partialText={partialText}
          roomCode={roomCode}
          displayPrefs={displayPrefs}
          onUpdateDisplayPrefs={handleDisplayPrefsChange}
          onOpenQr={() => setShowQrModal(true)}
          onClose={() => setShowLed(false)}
        />
      )}

      {showQrModal && roomCode && (
        <QrRoomModal
          roomCode={roomCode}
          viewerCount={viewerCount}
          onClose={() => setShowQrModal(false)}
        />
      )}

      {authModalMode && (
        <AuthModal
          mode={authModalMode}
          needsAdminSetup={needsAdminSetup}
          currentUserRole={currentUser?.role}
          onSuccessLogin={(user) => {
            setCurrentUser(user);
            setNeedsAdminSetup(false);
            void loadInitialData();
            setNotice({
              level: 'info',
              text: `Xin chào ${user.displayName}! Bạn đã đăng nhập với quyền ${
                user.role === 'admin'
                  ? 'Quản trị viên'
                  : user.role === 'editor'
                    ? 'Biên tập viên Từ điển'
                    : 'Thành viên'
              }. ${
                user.role !== 'admin'
                  ? 'Tài khoản của bạn mặc định dùng được bộ API Quản trị (đã bảo mật) hoặc bạn có thể thêm API User bổ sung trong Cài đặt.'
                  : ''
              }`,
            });
            if (user.role === 'admin') setTab('admin');
          }}
          onSuccessPasswordChange={() => {
            setCurrentUser((prev) => (prev ? { ...prev, mustChangePassword: false } : null));
            setNotice({ level: 'info', text: 'Đã cập nhật mật khẩu tài khoản thành công.' });
          }}
          onClose={() => setAuthModalMode(null)}
        />
      )}
    </div>
  );
};
