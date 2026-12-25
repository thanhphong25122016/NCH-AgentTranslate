import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  clampSpeechTimingConfig,
  clampSttSlowThresholdMs,
  classifyFailoverError,
  getNoiseSensitivityThresholds,
  isValidTranslationQualityMode,
  matchGlossaryTerms,
  NOISE_SENSITIVITY_CONFIG,
  sanitizeSessionHotwords,
  TRANSLATION_QUALITY_MODES,
  type AIProviderId,
  type EngineMode,
  type GlossaryTerm,
  type LanguageCode,
  type NoiseSensitivity,
  type RecentContextSegment,
  type SessionMode,
  type SttProviderId,
  type TranscriptSegment,
  type TranslationQualityMode,
  type UserAccount,
  type WsClientMessage,
  type WsServerMessage,
} from '@nch/shared';
import { createGeminiLiveBridge, type LiveSessionBridge } from './ai/geminiLiveBridge.js';
import { createOpenAIRealtimeBridge } from './ai/openaiRealtimeBridge.js';
import {
  executeWithKeyPoolFailover,
  processAudioChunkPipeline,
  translateMedicalText,
  type ProviderAuth,
} from './ai/textProviders.js';
import { computePcm16Rms } from './ai/wav.js';
import type { TranslateDatabase } from './db.js';
import type { LiveRoomManager } from './rooms.js';

interface ActiveInterpreterState {
  sessionId: string;
  roomCode: string;
  user: UserAccount;
  mode: SessionMode;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  engineMode: EngineMode;
  liveProvider: 'gemini' | 'openai';
  sttProvider: SttProviderId;
  groqSttEnabled: boolean;
  groqSttAutoFallback: boolean;
  sttSlowThresholdMs: number;
  translationProvider: AIProviderId;
  translationQualityMode: TranslationQualityMode;
  singlePassGeminiAudio: boolean;
  sessionHotwords: string;
  recentContext: RecentContextSegment[];
  enableTts: boolean;
  silencePauseMs: number;
  maxUtteranceMs: number;
  noiseSensitivity: NoiseSensitivity;
  rmsThreshold: number;
  minFlushRms: number;
  glossaryTerms: GlossaryTerm[];
  clientBaseUrl?: string;
  clientModel?: string;
  sequence: number;
  liveBridge: LiveSessionBridge | null;
  liveConnected: boolean;
  liveAttemptedKeyIds: Set<string>;
  pcmBuffers: Buffer[];
  pcmSampleRate: number;
  pcmBytesQueued: number;
  lastVoiceAt: number;
  flushingAudio: boolean;
  flushInterval: NodeJS.Timeout | null;
}

export function attachWebSocketHandler(
  socket: WebSocket,
  db: TranslateDatabase,
  roomManager: LiveRoomManager
): void {
  let active: ActiveInterpreterState | null = null;

  const send = (msg: WsServerMessage) => {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(msg));
    }
  };

  const publishPartial = (sourceText: string, translatedText: string, src?: LanguageCode, dst?: LanguageCode) => {
    if (!active) return;
    const partialMsg: Extract<WsServerMessage, { type: 'transcript.partial' }> = {
      type: 'transcript.partial',
      sessionId: active.sessionId,
      sourceText,
      translatedText,
      sourceLang: src ?? active.sourceLang,
      targetLang: dst ?? active.targetLang,
    };
    send(partialMsg);
    roomManager.publishPartial(active.roomCode, partialMsg);
  };

  const getCandidateAuthList = (provider: AIProviderId): ProviderAuth[] => {
    if (!active) return [];
    const candidates = db.getDecryptedKeyCandidates(provider, active.user, {
      baseUrl: provider === 'custom' ? active.clientBaseUrl : undefined,
      model: active.translationProvider === provider ? active.clientModel : undefined,
    });
    return candidates.map((c) => ({
      provider,
      apiKey: c.apiKey,
      model: c.model,
      sttModel: c.sttModel,
      baseUrl: c.baseUrl,
      apiFormat: c.apiFormat,
      keyId: c.id || undefined,
      keyScope: c.scope,
      keyLabel: c.label,
    }));
  };

  const emitFinalSegment = (params: {
    sourceText: string;
    translatedText: string;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
    providerUsed: AIProviderId;
    latencyMs?: number;
    speakerLabel?: string;
  }) => {
    if (!active) return;
    if (!params.sourceText.trim() && !params.translatedText.trim()) return;

    const matchedTerms = matchGlossaryTerms({
      sourceText: params.sourceText,
      translatedText: params.translatedText,
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: active.glossaryTerms,
    });

    active.sequence += 1;
    const segment: TranscriptSegment = {
      id: crypto.randomUUID(),
      sessionId: active.sessionId,
      sequence: active.sequence,
      timestampMs: Date.now(),
      speakerLabel: params.speakerLabel,
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      sourceText: params.sourceText.trim(),
      translatedText: params.translatedText.trim(),
      isFinal: true,
      providerUsed: params.providerUsed,
      latencyMs: params.latencyMs,
      matchedTerms,
    };

    // Maintain a rolling 2-sentence context window for coherent multi-segment translation
    active.recentContext = [
      ...active.recentContext.slice(-1),
      { sourceText: segment.sourceText, translatedText: segment.translatedText },
    ];

    const settings = db.getPublicSettings(active.user);
    if (settings.saveHistoryLocally) {
      db.addSegment(segment);
    }

    send({ type: 'transcript.segment', segment });
    roomManager.publishSegment(active.roomCode, segment);
  };

  const flushBufferedAudio = async (
    force = false,
    speakerLabel?: string,
    retainOverlap = false
  ) => {
    if (!active || active.flushingAudio || active.pcmBuffers.length === 0) return;

    // Wait for at least ~1.0s of audio unless forced
    const minBytes = active.pcmSampleRate * 2 * 1.0;
    if (!force && active.pcmBytesQueued < minBytes) return;

    active.flushingAudio = true;
    const combined = Buffer.concat(active.pcmBuffers);
    if (retainOverlap) {
      // Retain ~260ms tail overlap on hard-cap splits so boundary syllables are never lost
      const overlapBytes = Math.min(combined.length, Math.round(active.pcmSampleRate * 2 * 0.26));
      const tail = overlapBytes > 0 ? Buffer.from(combined.subarray(combined.length - overlapBytes)) : null;
      active.pcmBuffers = tail ? [tail] : [];
      active.pcmBytesQueued = tail ? tail.length : 0;
    } else {
      active.pcmBuffers = [];
      active.pcmBytesQueued = 0;
    }

    try {
      const rms = computePcm16Rms(combined);
      const minRms = force ? active.minFlushRms * 0.65 : active.minFlushRms;
      if (rms < minRms) {
        return; // Skip ambient noise / silence
      }

      const groqCandidates = active.groqSttEnabled ? getCandidateAuthList('groq') : [];
      let sttProviderChoice: 'gemini' | 'openai' | 'groq' =
        active.sttProvider === 'groq' && active.groqSttEnabled && groqCandidates.length > 0
          ? 'groq'
          : active.sttProvider === 'openai'
            ? 'openai'
            : 'gemini';

      let sttCandidates = getCandidateAuthList(sttProviderChoice);
      // If selected primary STT has no keys but Groq Whisper is enabled & has keys, automatically use Groq
      if (sttCandidates.length === 0 && active.groqSttEnabled && groqCandidates.length > 0) {
        sttProviderChoice = 'groq';
        sttCandidates = groqCandidates;
      }
      const transCandidates = getCandidateAuthList(active.translationProvider);

      if (sttCandidates.length === 0) {
        send({
          type: 'status',
          level: 'warning',
          message: `Chưa có API Key cho bộ nghe ${sttProviderChoice.toUpperCase()} (cả trong API User bổ sung lẫn API Quản trị mặc định).`,
        });
        return;
      }

      if (transCandidates.length === 0) {
        send({
          type: 'status',
          level: 'warning',
          message: `Chưa có API Key cho ${active.translationProvider.toUpperCase()}. Hãy thêm API User bổ sung hoặc liên hệ Quản trị viên.`,
        });
        return;
      }

      const groqFallbackAuth =
        active.groqSttEnabled &&
        active.groqSttAutoFallback &&
        sttProviderChoice !== 'groq' &&
        groqCandidates.length > 0
          ? groqCandidates[0]
          : undefined;

      const sameProvider = sttProviderChoice === active.translationProvider;
      const contextSnapshot = [...active.recentContext];
      const hotwordsSnapshot = active.sessionHotwords;
      const qualitySnapshot = active.translationQualityMode;
      const singlePassSnapshot = active.singlePassGeminiAudio;
      const slowThresholdSnapshot = active.sttSlowThresholdMs;

      const execResult = sameProvider
        ? await executeWithKeyPoolFailover({
            candidates: transCandidates,
            run: (auth) =>
              processAudioChunkPipeline({
                sttAuth: auth,
                translationAuth: auth,
                groqFallbackAuth,
                sttSlowThresholdMs: slowThresholdSnapshot,
                singlePassGeminiAudio: singlePassSnapshot,
                pcm16: combined,
                sampleRate: active!.pcmSampleRate,
                sourceLang: active!.sourceLang,
                targetLang: active!.targetLang,
                glossaryTerms: active!.glossaryTerms,
                hotwords: hotwordsSnapshot,
                recentContext: contextSnapshot,
                qualityMode: qualitySnapshot,
                onPartial: (src, dst) => publishPartial(src, dst),
              }),
            onSuccess: (keyId) => db.markApiKeySuccess(keyId),
            onFailover: (keyId, msg, kind) => db.markApiKeyFailure(keyId, msg, kind),
          })
        : await executeWithKeyPoolFailover({
            candidates: transCandidates,
            run: async (transAuth) => {
              const sttExec = await executeWithKeyPoolFailover({
                candidates: sttCandidates,
                run: (sttAuth) =>
                  processAudioChunkPipeline({
                    sttAuth,
                    translationAuth: transAuth,
                    groqFallbackAuth,
                    sttSlowThresholdMs: slowThresholdSnapshot,
                    singlePassGeminiAudio: false,
                    pcm16: combined,
                    sampleRate: active!.pcmSampleRate,
                    sourceLang: active!.sourceLang,
                    targetLang: active!.targetLang,
                    glossaryTerms: active!.glossaryTerms,
                    hotwords: hotwordsSnapshot,
                    recentContext: contextSnapshot,
                    qualityMode: qualitySnapshot,
                    onPartial: (src, dst) => publishPartial(src, dst),
                  }),
                onSuccess: (keyId) => db.markApiKeySuccess(keyId),
                onFailover: (keyId, msg, kind) => db.markApiKeyFailure(keyId, msg, kind),
              });
              return sttExec.result;
            },
            onSuccess: (keyId) => db.markApiKeySuccess(keyId),
            onFailover: (keyId, msg, kind) => db.markApiKeyFailure(keyId, msg, kind),
          });

      if (execResult.failoverCount > 0) {
        send({
          type: 'status',
          level: 'info',
          message:
            'API Key trước đó vừa hết hạn mức — hệ thống đã tự động chuyển sang API Key dự phòng thành công!',
        });
      }

      const result = execResult.result;
      if (result.usedGroqFallback) {
        if (groqFallbackAuth?.keyId) db.markApiKeySuccess(groqFallbackAuth.keyId);
        send({
          type: 'status',
          level: 'info',
          message:
            result.fallbackReason === 'slow'
              ? `STT chính phản hồi chậm (>${(slowThresholdSnapshot / 1000).toFixed(1)}s) — đã tự động chuyển sang Groq Whisper siêu tốc!`
              : 'STT chính đang quá tải/lỗi — đã tự động chuyển sang Groq Whisper siêu tốc!',
        });
      }

      if (result.sourceText || result.translatedText) {
        emitFinalSegment({
          sourceText: result.sourceText,
          translatedText: result.translatedText,
          sourceLang: active.sourceLang,
          targetLang: active.targetLang,
          providerUsed: active.translationProvider,
          latencyMs: result.latencyMs,
          speakerLabel,
        });
      }
    } catch (err) {
      send({
        type: 'status',
        level: 'error',
        message: err instanceof Error ? err.message : 'Lỗi xử lý luồng âm thanh AI',
      });
    } finally {
      if (active) active.flushingAudio = false;
    }
  };

  const startLiveBridgeIfApplicable = (): { connected: boolean; fallbackReason?: string } => {
    if (!active || active.engineMode !== 'live_direct') {
      return { connected: false };
    }

    // If translationProvider was auto-switched to a REST-only provider (custom/claude/grok), skip Live WS
    if (active.translationProvider !== active.liveProvider) {
      return {
        connected: false,
        fallbackReason: `Đang tự động dùng API Key ${active.translationProvider.toUpperCase()} đã cấu hình (chế độ dịch thông minh qua cổng API).`,
      };
    }

    const provider = active.liveProvider;
    const allCandidates = db.getDecryptedKeyCandidates(provider, active.user);
    const officialCandidates = allCandidates.filter((c) => !c.baseUrl?.trim());
    const candidate = officialCandidates.find((c) => !active!.liveAttemptedKeyIds.has(c.id));

    if (!candidate) {
      if (allCandidates.length > 0) {
        return {
          connected: false,
          fallbackReason:
            'API Key đang dùng cổng bên thứ 3 (Base URL tùy chỉnh) — tự động dùng chế độ nhận diện giọng nói + dịch qua REST API.',
        };
      }
      return {
        connected: false,
        fallbackReason: `Chưa có API Key khả dụng cho ${provider.toUpperCase()} — hãy kiểm tra mục Cấu hình AI.`,
      };
    }

    active.liveAttemptedKeyIds.add(candidate.id);
    const sourceBadge = candidate.scope === 'user' ? 'API User bổ sung' : 'API Quản trị mặc định';

    const callbacks = {
      onReady: () => {
        if (!active) return;
        active.liveConnected = true;
        if (candidate.id) db.markApiKeySuccess(candidate.id);
        send({
          type: 'status',
          level: 'info',
          message: `Đã kết nối luồng trực tiếp ${provider === 'gemini' ? 'Gemini 4 Live Translate' : 'OpenAI Realtime'} (${sourceBadge}, từ điển ${active.glossaryTerms.length} thuật ngữ).`,
        });
      },
      onPartial: (sourceText: string, translatedText: string) => {
        if (!active) return;
        const partialMsg: Extract<WsServerMessage, { type: 'transcript.partial' }> = {
          type: 'transcript.partial',
          sessionId: active.sessionId,
          sourceText,
          translatedText,
          sourceLang: active.sourceLang,
          targetLang: active.targetLang,
        };
        send(partialMsg);
        roomManager.publishPartial(active.roomCode, partialMsg);
      },
      onFinalSegment: (sourceText: string, translatedText: string, latencyMs: number) => {
        if (!active) return;
        emitFinalSegment({
          sourceText,
          translatedText,
          sourceLang: active.sourceLang,
          targetLang: active.targetLang,
          providerUsed: provider,
          latencyMs,
        });
      },
      onAudioOutput: (pcm24Base64: string) => {
        if (!active?.enableTts) return;
        send({ type: 'audio.output', pcm24Base64, sampleRate: 24000 });
      },
      onError: (reason: string) => {
        if (!active) return;
        active.liveConnected = false;
        active.liveBridge = null;

        const failKind = classifyFailoverError(reason);
        if (candidate.id && failKind) {
          db.markApiKeyFailure(candidate.id, reason, failKind);
        }

        // Automatically rotate to the next available official key in the pool if quota/auth error occurred!
        const nextCandidates = db
          .getDecryptedKeyCandidates(provider, active.user)
          .filter((c) => !c.baseUrl?.trim() && !active!.liveAttemptedKeyIds.has(c.id));

        if (nextCandidates.length > 0 && (failKind || reason.includes('trước khi sẵn sàng'))) {
          send({
            type: 'status',
            level: 'info',
            message: 'API Key đang dùng gặp giới hạn/lỗi kết nối — đang tự động chuyển sang API Key dự phòng tiếp theo...',
          });
          startLiveBridgeIfApplicable();
          return;
        }

        send({
          type: 'status',
          level: 'warning',
          message: `Luồng trực tiếp gián đoạn (${reason}). Tự động chuyển sang chế độ phân đoạn thông minh để không gián đoạn hội thảo.`,
        });
      },
      onClose: () => {
        if (!active) return;
        active.liveConnected = false;
        active.liveBridge = null;
      },
    };

    try {
      if (provider === 'gemini') {
        active.liveBridge = createGeminiLiveBridge({
          apiKey: candidate.apiKey,
          model: candidate.liveModel || 'gemini-4-live-translate',
          sourceLang: active.sourceLang,
          targetLang: active.targetLang,
          glossaryTerms: active.glossaryTerms,
          enableTts: active.enableTts,
          callbacks,
        });
      } else {
        active.liveBridge = createOpenAIRealtimeBridge({
          apiKey: candidate.apiKey,
          model: candidate.liveModel || 'gpt-realtime-2.1-mini',
          sourceLang: active.sourceLang,
          targetLang: active.targetLang,
          glossaryTerms: active.glossaryTerms,
          enableTts: active.enableTts,
          callbacks,
        });
      }
      return { connected: true };
    } catch (err) {
      return {
        connected: false,
        fallbackReason: err instanceof Error ? err.message : 'Không thể mở kết nối Live WebSocket',
      };
    }
  };

  const cleanupActiveSession = () => {
    if (!active) return;
    if (active.flushInterval) {
      clearInterval(active.flushInterval);
      active.flushInterval = null;
    }
    if (active.liveBridge) {
      active.liveBridge.close();
      active.liveBridge = null;
    }
    db.endSession(active.sessionId);
    roomManager.closeRoom(active.roomCode);
    const stoppedId = active.sessionId;
    active = null;
    send({ type: 'session.stopped', sessionId: stoppedId });
  };

  socket.on('message', async (raw) => {
    let msg: WsClientMessage;
    try {
      msg = JSON.parse(raw.toString()) as WsClientMessage;
    } catch {
      send({ type: 'status', level: 'error', message: 'Gói tin WebSocket không hợp lệ.' });
      return;
    }

    switch (msg.type) {
      case 'room.join': {
        const info = roomManager.joinViewer(msg.roomCode, socket);
        if (!info) {
          send({
            type: 'status',
            level: 'error',
            message: `Không tìm thấy mã phòng hội thảo "${msg.roomCode}". Vui lòng kiểm tra lại mã QR.`,
          });
        }
        break;
      }

      case 'session.start': {
        if (active) cleanupActiveSession();

        // STRICT AUTH GATE: Unauthenticated guests cannot use Admin Default API keys or start AI sessions
        const user = msg.authToken ? db.getUserByToken(msg.authToken) : null;
        if (!user) {
          send({
            type: 'status',
            level: 'error',
            message:
              'Vui lòng đăng nhập tài khoản để bắt đầu phiên dịch AI. Người dùng chưa đăng nhập không được phép sử dụng API Quản trị mặc định.',
          });
          return;
        }

        const settings = db.getPublicSettings(user);
        const engineMode = msg.engineMode || settings.engineMode;
        const liveProvider = msg.liveProvider || settings.liveProvider;
        const sttProvider = msg.sttProvider || settings.sttProvider;
        let translationProvider: AIProviderId =
          engineMode === 'live_direct'
            ? liveProvider
            : msg.translationProvider || settings.translationProvider;

        // If the selected provider has 0 configured keys, auto-fallback to any configured provider (e.g. custom / claude)
        const poolOverview = db.listApiKeysForUser(user);
        if (poolOverview.effectiveSourceByProvider[translationProvider] === 'none') {
          const fallbackOrder: AIProviderId[] = ['custom', 'gemini', 'claude', 'openai', 'grok'];
          const foundConfigured = fallbackOrder.find(
            (p) => poolOverview.effectiveSourceByProvider[p] !== 'none'
          );
          if (foundConfigured) {
            translationProvider = foundConfigured;
          }
        }

        const glossaryTerms = db.listTerms(
          msg.activeCategoryIds.length > 0
            ? { categoryIds: msg.activeCategoryIds }
            : { enabledOnly: true }
        );

        const sessionId = msg.sessionId || crypto.randomUUID();
        const title =
          msg.title?.trim() ||
          `Hội thảo Y khoa ${new Date().toLocaleDateString('vi-VN')} ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`;

        const room = roomManager.createRoom({
          sessionId,
          title,
          sourceLang: msg.sourceLang,
          targetLang: msg.targetLang,
        });

        db.createSession({
          id: sessionId,
          title,
          mode: msg.mode,
          sourceLang: msg.sourceLang,
          targetLang: msg.targetLang,
          provider: translationProvider,
          engineMode,
          activeCategoryIds: msg.activeCategoryIds,
          roomCode: room.roomCode,
        });

        const audioCfg = clampSpeechTimingConfig({
          speechPacePreset: settings.speechPacePreset,
          silencePauseMs: msg.silencePauseMs ?? settings.silencePauseMs,
          maxUtteranceMs: msg.maxUtteranceMs ?? settings.maxUtteranceMs,
          noiseSensitivity: msg.noiseSensitivity ?? settings.noiseSensitivity,
          ttsRate: settings.ttsRate,
        });
        const noiseSpec = getNoiseSensitivityThresholds(audioCfg.noiseSensitivity);

        active = {
          sessionId,
          roomCode: room.roomCode,
          user,
          mode: msg.mode,
          sourceLang: msg.sourceLang,
          targetLang: msg.targetLang,
          engineMode,
          liveProvider,
          sttProvider,
          groqSttEnabled:
            typeof msg.groqSttEnabled === 'boolean' ? msg.groqSttEnabled : settings.groqSttEnabled,
          groqSttAutoFallback:
            typeof msg.groqSttAutoFallback === 'boolean'
              ? msg.groqSttAutoFallback
              : settings.groqSttAutoFallback,
          sttSlowThresholdMs: clampSttSlowThresholdMs(
            msg.sttSlowThresholdMs ?? settings.sttSlowThresholdMs
          ),
          translationProvider,
          translationQualityMode: isValidTranslationQualityMode(msg.translationQualityMode)
            ? msg.translationQualityMode
            : settings.translationQualityMode,
          singlePassGeminiAudio:
            typeof msg.singlePassGeminiAudio === 'boolean'
              ? msg.singlePassGeminiAudio
              : settings.singlePassGeminiAudio,
          sessionHotwords: sanitizeSessionHotwords(msg.sessionHotwords ?? settings.sessionHotwords),
          recentContext: [],
          enableTts: msg.enableTts,
          silencePauseMs: audioCfg.silencePauseMs,
          maxUtteranceMs: audioCfg.maxUtteranceMs,
          noiseSensitivity: audioCfg.noiseSensitivity,
          rmsThreshold: noiseSpec.serverRmsThreshold,
          minFlushRms: noiseSpec.serverMinFlushRms,
          glossaryTerms,
          clientBaseUrl: user.role === 'admin' ? msg.clientBaseUrl : undefined,
          clientModel: msg.clientModel,
          sequence: 0,
          liveBridge: null,
          liveConnected: false,
          liveAttemptedKeyIds: new Set<string>(),
          pcmBuffers: [],
          pcmSampleRate: 16000,
          pcmBytesQueued: 0,
          lastVoiceAt: Date.now(),
          flushingAudio: false,
          flushInterval: null,
        };

        const bridgeResult = startLiveBridgeIfApplicable();

        // Background flush loop with Soft-Boundary Window + 260ms hard-cap overlap:
        // Once past 65% of maxUtteranceMs, split cleanly on any natural 240-450ms breath pause
        // instead of waiting for maxUtteranceMs and hard-chopping mid-word!
        active.flushInterval = setInterval(() => {
          if (!active || active.liveConnected || active.pcmBuffers.length === 0) return;
          const elapsedSinceVoice = Date.now() - active.lastVoiceAt;
          const maxUtteranceBytes = active.pcmSampleRate * 2 * (active.maxUtteranceMs / 1000);
          const softWindowBytes = maxUtteranceBytes * 0.65;
          const softPauseMs = Math.min(
            active.silencePauseMs,
            Math.max(240, Math.round(active.silencePauseMs * 0.3))
          );

          if (elapsedSinceVoice >= active.silencePauseMs) {
            void flushBufferedAudio(false, undefined, false);
          } else if (
            active.pcmBytesQueued >= softWindowBytes &&
            elapsedSinceVoice >= softPauseMs
          ) {
            void flushBufferedAudio(false, undefined, false);
          } else if (active.pcmBytesQueued >= maxUtteranceBytes) {
            void flushBufferedAudio(false, undefined, true);
          }
        }, 200);

        send({
          type: 'session.ready',
          sessionId,
          roomCode: room.roomCode,
          mode: engineMode,
          provider: translationProvider,
          liveConnected: bridgeResult.connected,
          fallbackReason: bridgeResult.fallbackReason,
          glossaryCount: glossaryTerms.length,
        });
        break;
      }

      case 'session.update_direction': {
        if (!active) return;
        active.sourceLang = msg.sourceLang;
        active.targetLang = msg.targetLang;
        roomManager.updateDirection(active.roomCode, msg.sourceLang, msg.targetLang);

        // Reconnect live bridge for new target language
        if (active.liveBridge) {
          active.liveBridge.close();
          active.liveBridge = null;
          active.liveConnected = false;
          active.liveAttemptedKeyIds.clear();
          startLiveBridgeIfApplicable();
        }
        send({
          type: 'status',
          level: 'info',
          message: `Đã đảo chiều phiên dịch: ${msg.sourceLang.toUpperCase()} → ${msg.targetLang.toUpperCase()}.`,
        });
        break;
      }

      case 'session.update_audio_config': {
        if (!active) return;
        const clamped = clampSpeechTimingConfig({
          speechPacePreset: 'custom',
          silencePauseMs: msg.silencePauseMs ?? active.silencePauseMs,
          maxUtteranceMs: msg.maxUtteranceMs ?? active.maxUtteranceMs,
          noiseSensitivity: msg.noiseSensitivity ?? active.noiseSensitivity,
        });
        const nextNoise = getNoiseSensitivityThresholds(clamped.noiseSensitivity);
        active.silencePauseMs = clamped.silencePauseMs;
        active.maxUtteranceMs = clamped.maxUtteranceMs;
        active.noiseSensitivity = clamped.noiseSensitivity;
        active.rmsThreshold = nextNoise.serverRmsThreshold;
        active.minFlushRms = nextNoise.serverMinFlushRms;
        send({
          type: 'status',
          level: 'info',
          message: `Đã cập nhật nhịp nghe trực tiếp: ngắt câu ${(clamped.silencePauseMs / 1000).toFixed(2)}s · tối đa ${Math.round(clamped.maxUtteranceMs / 1000)}s · lọc ồn ${NOISE_SENSITIVITY_CONFIG[clamped.noiseSensitivity].shortLabelVi}.`,
        });
        break;
      }

      case 'session.update_runtime_config': {
        if (!active) return;
        const changes: string[] = [];
        if (msg.sttProvider) {
          active.sttProvider = msg.sttProvider;
          changes.push(`STT: ${msg.sttProvider.toUpperCase()}`);
        }
        if (typeof msg.groqSttEnabled === 'boolean') {
          active.groqSttEnabled = msg.groqSttEnabled;
          changes.push(`Groq Whisper: ${msg.groqSttEnabled ? 'Bật' : 'Tắt'}`);
        }
        if (typeof msg.groqSttAutoFallback === 'boolean') {
          active.groqSttAutoFallback = msg.groqSttAutoFallback;
        }
        if (typeof msg.sttSlowThresholdMs === 'number') {
          active.sttSlowThresholdMs = clampSttSlowThresholdMs(msg.sttSlowThresholdMs);
        }
        if (msg.translationProvider) {
          active.translationProvider = msg.translationProvider;
          changes.push(`Dịch: ${msg.translationProvider.toUpperCase()}`);
        }
        if (isValidTranslationQualityMode(msg.translationQualityMode)) {
          active.translationQualityMode = msg.translationQualityMode;
          const spec = TRANSLATION_QUALITY_MODES[msg.translationQualityMode];
          changes.push(`Chế độ dịch: ${spec.shortLabelVi} (${spec.badgeModelVi})`);
        }
        if (typeof msg.singlePassGeminiAudio === 'boolean') {
          active.singlePassGeminiAudio = msg.singlePassGeminiAudio;
        }
        if (typeof msg.sessionHotwords === 'string') {
          active.sessionHotwords = sanitizeSessionHotwords(msg.sessionHotwords);
          changes.push(
            active.sessionHotwords ? 'Đã cập nhật từ khóa / tên riêng phiên' : 'Đã xóa từ khóa phiên'
          );
        }
        if (changes.length > 0) {
          send({
            type: 'status',
            level: 'info',
            message: `Cập nhật nóng: ${changes.join(' · ')}.`,
          });
        }
        break;
      }

      case 'audio.chunk': {
        if (!active) return;
        if (active.liveBridge && active.liveConnected) {
          active.liveBridge.sendAudioChunk(msg.pcm16Base64);
          return;
        }
        // Buffer PCM16 chunks for Expert Pipeline (Groq / Gemini / OpenAI STT -> Any LLM)
        const buf = Buffer.from(msg.pcm16Base64, 'base64');
        active.pcmSampleRate = msg.sampleRate || 16000;
        active.pcmBuffers.push(buf);
        active.pcmBytesQueued += buf.length;
        if (computePcm16Rms(buf) >= active.rmsThreshold) {
          active.lastVoiceAt = Date.now();
        }
        break;
      }

      case 'audio.commit': {
        await flushBufferedAudio(true, msg.speakerLabel);
        break;
      }

      case 'text.translate': {
        if (!active) {
          send({
            type: 'status',
            level: 'warning',
            message: 'Hãy đăng nhập và bấm "Bắt đầu phiên dịch" trước khi gửi nội dung dịch.',
          });
          return;
        }

        const sourceLang = msg.sourceLang ?? active.sourceLang;
        const targetLang = msg.targetLang ?? active.targetLang;

        if (!msg.isFinal) {
          publishPartial(msg.text, '', sourceLang, targetLang);
          return;
        }

        const providerToUse: AIProviderId = active.translationProvider;
        const candidates = getCandidateAuthList(providerToUse);

        if (candidates.length === 0) {
          send({
            type: 'status',
            level: 'warning',
            message: `Chưa có API Key cho ${providerToUse.toUpperCase()} (cả trong API User bổ sung lẫn API Quản trị mặc định). Hãy thêm API Key trong mục Cấu hình AI.`,
          });
          return;
        }

        try {
          publishPartial(msg.text, '', sourceLang, targetLang);
          const contextSnapshot = [...active.recentContext];
          const hotwordsSnapshot = active.sessionHotwords;
          const qualitySnapshot = active.translationQualityMode;

          const execRes = await executeWithKeyPoolFailover({
            candidates,
            run: (auth) =>
              translateMedicalText({
                auth,
                text: msg.text,
                sourceLang,
                targetLang,
                glossaryTerms: active!.glossaryTerms,
                hotwords: hotwordsSnapshot,
                recentContext: contextSnapshot,
                qualityMode: qualitySnapshot,
                onPartial: (partialDst) => publishPartial(msg.text, partialDst, sourceLang, targetLang),
              }),
            onSuccess: (keyId) => db.markApiKeySuccess(keyId),
            onFailover: (keyId, errMsg, kind) => db.markApiKeyFailure(keyId, errMsg, kind),
          });

          if (execRes.failoverCount > 0) {
            send({
              type: 'status',
              level: 'info',
              message:
                'API Key vừa hết hạn mức — đã tự động chuyển sang API Key dự phòng tiếp theo.',
            });
          }

          emitFinalSegment({
            sourceText: msg.text,
            translatedText: execRes.result.translatedText,
            sourceLang,
            targetLang,
            providerUsed: providerToUse,
            latencyMs: execRes.result.latencyMs,
            speakerLabel: msg.speakerLabel,
          });
        } catch (err) {
          send({
            type: 'status',
            level: 'error',
            message: err instanceof Error ? err.message : 'Lỗi dịch thuật AI',
          });
        }
        break;
      }

      case 'session.stop': {
        await flushBufferedAudio(true);
        cleanupActiveSession();
        break;
      }
    }
  });

  socket.on('close', () => {
    roomManager.leaveViewer(socket);
    if (active) {
      cleanupActiveSession();
    }
  });
}
