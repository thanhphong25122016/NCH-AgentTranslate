import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  BookOpen,
  Download,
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
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  classifyFailoverError,
  FOREIGN_LANGUAGES,
  LANGUAGES,
  matchGlossaryTerms,
  resolveEffectiveApiFormat,
  type AppSettings,
  type AudioSourceMode,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type TranscriptSegment,
  type UserAccount,
  type WsServerMessage,
} from '@nch/shared';
import { AdminView } from './components/AdminView';
import { AudienceRoomView } from './components/AudienceRoomView';
import { AuthModal } from './components/AuthModal';
import { GlossaryView } from './components/GlossaryView';
import { HistoryView } from './components/HistoryView';
import { LedProjectionOverlay } from './components/LedProjectionOverlay';
import { QrRoomModal } from './components/QrRoomModal';
import { SettingsView } from './components/SettingsView';
import { TwoWayView } from './components/TwoWayView';
import {
  api,
  detectRuntimeMode,
  getAuthToken,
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
import { renderHighlightedMedicalText } from './lib/highlight';
import { getNativeShellKind } from './lib/nativeHttp';
import {
  callDirectGeminiAudioTranslate,
  executeStandaloneWithFailover,
  markStandaloneKeyFailure,
  markStandaloneKeySuccess,
  openBrowserGeminiLiveSocket,
  resolveStandaloneEffectiveProvider,
  resolveStandaloneKeyCandidates,
  standaloneStore,
} from './lib/standaloneRuntime';

type MainTab = 'cabin' | 'twoway' | 'glossary' | 'history' | 'admin' | 'settings';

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
  const roomQuery = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('room')?.trim().toUpperCase() || null;
  }, []);

  if (roomQuery) {
    return <AudienceRoomView roomCode={roomQuery} />;
  }

  return <InterpreterWorkspace />;
};

const InterpreterWorkspace: React.FC = () => {
  const [tab, setTab] = useState<MainTab>('cabin');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [categories, setCategories] = useState<GlossaryCategory[]>([]);
  const [serverOnline, setServerOnline] = useState(true);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>('server');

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

  // Refs for active WebSocket, standalone Gemini Live, audio capture, browser STT, audio playback
  const wsRef = useRef<WebSocket | null>(null);
  const directLiveRef = useRef<{ sendPcm16: (b64: string) => void; close: () => void } | null>(
    null
  );
  const vadCollectorRef = useRef<VadUtteranceCollector | null>(null);
  const sessionRunIdRef = useRef<number>(0);
  const sourceLangRef = useRef<LanguageCode>(sourceLang);
  const targetLangRef = useRef<LanguageCode>(targetLang);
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
      setEnableTts(s.enableTts);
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
    return () => {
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

  useEffect(() => {
    if (!isLive) return;
    const id = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [isLive]);

  useEffect(() => {
    if (!autoScroll) return;
    if (sourceScrollRef.current) {
      sourceScrollRef.current.scrollTop = sourceScrollRef.current.scrollHeight;
    }
    if (targetScrollRef.current) {
      targetScrollRef.current.scrollTop = targetScrollRef.current.scrollHeight;
    }
  }, [segments, partialText, autoScroll]);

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
    setPartialText(null);
    setSegments((prev) => [...prev, seg]);
    if (params.latencyMs) setLastLatencyMs(params.latencyMs);
    if (enableTts) {
      playerRef.current?.speakText(seg.translatedText, seg.targetLang, settings?.ttsRate ?? 1);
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

      const nativeGeminiAudioCandidates =
        activeProvider === 'gemini'
          ? activeCandidates.filter(
              (c) =>
                c.apiKey &&
                resolveEffectiveApiFormat({
                  provider: 'gemini',
                  apiKey: c.apiKey,
                  baseUrl: c.baseUrl,
                  apiFormat: c.apiFormat,
                }) === 'gemini'
            )
          : [];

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

      // Only open Google's official Live WebSocket when using an official Gemini key (no custom Base URL)
      if (
        (settings?.engineMode ?? 'live_direct') === 'live_direct' &&
        activeProvider === 'gemini' &&
        officialGeminiCandidates.length > 0
      ) {
        void connectBrowserGeminiLive();
      }

      // Use Browser SpeechRecognition when explicitly selected OR when using REST-only / third-party gateway keys (KingOfAPI / Claude / GPT / Grok / Custom)
      const needsRestSpeechToText = nativeGeminiAudioCandidates.length === 0;
      const useBrowserSpeech =
        audioSourceMode === 'microphone' &&
        isBrowserSpeechSupported() &&
        (needsRestSpeechToText ||
          (settings?.engineMode === 'expert_pipeline' && settings.sttProvider === 'browser'));

      if (useBrowserSpeech) {
        if (needsRestSpeechToText && !resolved.switchedFrom) {
          setNotice({
            level: 'info',
            text: `Đang phiên dịch qua ${AI_PROVIDER_CATALOG[activeProvider].name} (${activeCandidates[0]?.model || ''}) — hãy nói vào Micro hoặc gửi văn bản bên dưới.`,
          });
        }
        browserSttRef.current = startBrowserSpeechRecognition({
          lang: src,
          onInterim: (text) => setPartialText({ sourceText: text, translatedText: '' }),
          onFinal: (text) => {
            if (sessionRunIdRef.current !== runId) return;
            const liveSrc = sourceLangRef.current;
            const liveDst = targetLangRef.current;
            void standaloneStore
              .translateLocalText({
                token,
                text,
                sourceLang: liveSrc,
                targetLang: liveDst,
                provider: activeProvider,
                terms,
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
      } else if (needsRestSpeechToText) {
        setNotice({
          level: 'warning',
          text: `Cổng ${AI_PROVIDER_CATALOG[activeProvider].name} dùng chế độ REST văn bản — hãy chọn nguồn "Micro" trên Chrome/Edge để nhận diện giọng nói tự động, hoặc nhập/dán câu phát biểu bên dưới.`,
        });
      }

      // Pause-based VAD utterance collector + ordered 2-step Verbatim STT -> Relevant-Glossary Translation queue
      if (nativeGeminiAudioCandidates.length > 0 && !useBrowserSpeech) {
        let isSpeakingNow = false;
        let inFlightCount = 0;
        let audioQueueChain: Promise<void> = Promise.resolve();

        vadCollectorRef.current = createVadUtteranceCollector({
          silencePauseMs: 1050,
          maxUtteranceMs: 13000,
          minSpeechMs: 420,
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
                const poolCandidates = await resolveStandaloneKeyCandidates(token, 'gemini');
                const audioCandidates = poolCandidates.filter(
                  (c) =>
                    c.apiKey &&
                    resolveEffectiveApiFormat({
                      provider: 'gemini',
                      apiKey: c.apiKey,
                      baseUrl: c.baseUrl,
                      apiFormat: c.apiFormat,
                    }) === 'gemini'
                );
                const execRes = await executeStandaloneWithFailover({
                  candidates: audioCandidates,
                  run: (creds) =>
                    callDirectGeminiAudioTranslate({
                      apiKey: creds.apiKey,
                      model: creds.model || 'gemini-3.5-flash-lite',
                      baseUrl: creds.baseUrl,
                      pcmBase64Chunks: chunks,
                      sampleRate: 16000,
                      sourceLang: utteranceSrc,
                      targetLang: utteranceDst,
                      terms,
                    }),
                });
                if (sessionRunIdRef.current !== runId) return;
                if (execRes.failoverCount > 0) {
                  setNotice({
                    level: 'info',
                    text: 'API Key trước đó vừa hết hạn mức — hệ thống đã tự động chuyển sang API Key dự phòng!',
                  });
                }
                const res = execRes.result;
                if (res.sourceText || res.translatedText) {
                  appendStandaloneSegment({
                    activeSessionId: localSess.id,
                    src: utteranceSrc,
                    dst: utteranceDst,
                    sourceText: res.sourceText,
                    translatedText: res.translatedText,
                    providerUsed: 'gemini',
                    latencyMs: res.latencyMs,
                    terms,
                  });
                }
              } catch (err) {
                if (sessionRunIdRef.current !== runId) return;
                setNotice({
                  level: 'error',
                  text: err instanceof Error ? err.message : 'Lỗi dịch luồng âm thanh Gemini',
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
            } else if (!useBrowserSpeech && nativeGeminiAudioCandidates.length > 0) {
              vadCollectorRef.current?.pushFrame(pcm16Base64, rms, durationMs);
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
          sttProvider: settings?.sttProvider ?? 'gemini',
          translationProvider: settings?.translationProvider ?? 'gemini',
          activeCategoryIds: enabledCategoryIds,
          enableTts,
        })
      );

      setIsLive(true);
      setElapsedSec(0);

      if (!shouldCaptureAudio) return;

      const useBrowserStt =
        settings?.engineMode === 'expert_pipeline' &&
        settings.sttProvider === 'browser' &&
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
          onPcmChunk: (pcm16Base64, sampleRate) => {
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
          if (msg.segment.latencyMs) setLastLatencyMs(msg.segment.latencyMs);
          if (enableTts && settings?.engineMode === 'expert_pipeline') {
            playerRef.current?.speakText(
              msg.segment.translatedText,
              msg.segment.targetLang,
              settings.ttsRate
            );
          }
        } else if (msg.type === 'audio.output') {
          if (enableTts) {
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
        const res = await standaloneStore.translateLocalText({
          token,
          text: clean,
          sourceLang: src,
          targetLang: dst,
          provider: activeProvider,
          terms,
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

  const handleToggleTts = () => {
    const next = !enableTts;
    setEnableTts(next);
    if (!next) playerRef.current?.stopAll();
  };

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
                ? getNativeShellKind() === 'desktop'
                  ? 'Ứng dụng Desktop Windows/macOS — kết nối Native HTTP không bị chặn CORS'
                  : getNativeShellKind() === 'mobile'
                    ? 'Ứng dụng Mobile Android/iOS — kết nối Native HTTP không bị chặn CORS'
                    : 'Đang chạy trên Trình duyệt Web (GitHub Pages)'
                : 'Trạng thái máy chủ trung tâm'
            }
          >
            {serverOnline ? <Wifi size={13} /> : <WifiOff size={13} />}
            {serverOnline
              ? lastLatencyMs
                ? `${lastLatencyMs}ms · Kết nối tốt`
                : runtimeMode === 'standalone'
                  ? getNativeShellKind() === 'desktop'
                    ? 'Ứng dụng Desktop (Không CORS)'
                    : getNativeShellKind() === 'mobile'
                      ? 'Ứng dụng Mobile (Không CORS)'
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
                  <button
                    id="btn-stop-live"
                    type="button"
                    className="btn-primary-live btn-primary-live--stop"
                    onClick={stopSession}
                  >
                    <span className="live-dot" />
                    <Square size={14} /> Dừng phiên dịch
                  </button>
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

                <div className={`waveform ${isLive ? '' : 'waveform--idle'}`} aria-hidden="true">
                  {waveBars.map((level, idx) => (
                    <span
                      key={idx}
                      className="waveform-bar"
                      style={{ height: `${Math.round(level * 28)}px` }}
                    />
                  ))}
                </div>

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

            <section className="stage-grid" aria-label="Khung phiên dịch song ngữ">
              {/* Left: Source Language */}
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
                      {segments.map((seg) => (
                        <article key={seg.id} className="segment-item">
                          <p className="segment-source-text">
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
                      {partialText?.sourceText && (
                        <article className="segment-item segment-partial">
                          <p className="segment-source-text">{partialText.sourceText}</p>
                        </article>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Center: Translated Vietnamese (Larger High-Readability Text) */}
              <div className="transcript-panel">
                <div className="panel-header panel-header--target">
                  <span>Bản dịch {LANGUAGES[targetLang].nameVi}</span>
                  <span className="panel-timer">
                    {segments.length} đoạn · {settings?.fontSizePx ?? 26}px
                  </span>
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
                      {segments.map((seg) => (
                        <article key={seg.id} className="segment-item">
                          <p
                            className="segment-target-text"
                            style={{ fontSize: `${settings?.fontSizePx ?? 26}px` }}
                          >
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
                      {partialText?.translatedText && (
                        <article className="segment-item segment-partial">
                          <p
                            className="segment-target-text"
                            style={{ fontSize: `${settings?.fontSizePx ?? 26}px` }}
                          >
                            {partialText.translatedText}
                          </p>
                        </article>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Right: Live Detected Medical Glossary Sidebar */}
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
            </section>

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
            onSpeakText={(txt, lang) => playerRef.current?.speakText(txt, lang, settings?.ttsRate ?? 1)}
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
            onSettingsUpdated={setSettings}
            onGlossaryChanged={() => void loadInitialData()}
          />
        )}

        {tab === 'settings' && settings && (
          <SettingsView
            settings={settings}
            currentUser={currentUser}
            onOpenLogin={() => setAuthModalMode(needsAdminSetup ? 'setup_admin' : 'login')}
            onUpdated={setSettings}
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
          initialTheme={settings?.ledTheme ?? 'dark'}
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
