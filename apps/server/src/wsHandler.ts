import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  matchGlossaryTerms,
  type AIProviderId,
  type EngineMode,
  type GlossaryTerm,
  type LanguageCode,
  type SessionMode,
  type SttProviderId,
  type TranscriptSegment,
  type WsClientMessage,
  type WsServerMessage,
} from '@nch/shared';
import { createGeminiLiveBridge, type LiveSessionBridge } from './ai/geminiLiveBridge.js';
import { createOpenAIRealtimeBridge } from './ai/openaiRealtimeBridge.js';
import {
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
  mode: SessionMode;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  engineMode: EngineMode;
  liveProvider: 'gemini' | 'openai';
  sttProvider: SttProviderId;
  translationProvider: AIProviderId;
  enableTts: boolean;
  glossaryTerms: GlossaryTerm[];
  clientApiKeys?: Partial<Record<AIProviderId, string>>;
  clientBaseUrl?: string;
  clientModel?: string;
  sequence: number;
  liveBridge: LiveSessionBridge | null;
  liveConnected: boolean;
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

  const resolveAuth = (provider: AIProviderId): ProviderAuth => {
    const creds = db.resolveProviderCredentials(provider, {
      apiKey: active?.clientApiKeys?.[provider],
      baseUrl: provider === 'custom' ? active?.clientBaseUrl : undefined,
      model: active?.translationProvider === provider ? active?.clientModel : undefined,
    });
    return {
      provider,
      apiKey: creds.apiKey,
      model: creds.model,
      sttModel: creds.sttModel,
      baseUrl: creds.baseUrl,
    };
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

    const settings = db.getPublicSettings();
    if (settings.saveHistoryLocally) {
      db.addSegment(segment);
    }

    send({ type: 'transcript.segment', segment });
    roomManager.publishSegment(active.roomCode, segment);
  };

  const flushBufferedAudio = async (force = false, speakerLabel?: string) => {
    if (!active || active.flushingAudio || active.pcmBuffers.length === 0) return;

    // Wait for at least ~1.2s of audio unless forced
    const minBytes = active.pcmSampleRate * 2 * 1.2;
    if (!force && active.pcmBytesQueued < minBytes) return;

    active.flushingAudio = true;
    const combined = Buffer.concat(active.pcmBuffers);
    active.pcmBuffers = [];
    active.pcmBytesQueued = 0;

    try {
      const rms = computePcm16Rms(combined);
      if (rms < 0.008) {
        return; // Skip silence
      }

      const sttProviderChoice: 'gemini' | 'openai' =
        active.sttProvider === 'openai' ? 'openai' : 'gemini';
      const sttAuth = resolveAuth(sttProviderChoice);
      const transAuth = resolveAuth(active.translationProvider);

      if (!sttAuth.apiKey) {
        send({
          type: 'status',
          level: 'warning',
          message: `Chưa có API Key cho ${sttProviderChoice.toUpperCase()} để nghe âm thanh. Hãy nhập API Key trong Cài đặt hoặc dùng chế độ Nhận diện Giọng nói Trình duyệt.`,
        });
        return;
      }

      if (!transAuth.apiKey && transAuth.provider !== 'custom') {
        send({
          type: 'status',
          level: 'warning',
          message: `Chưa có API Key cho ${transAuth.provider.toUpperCase()}. Hãy nhập API Key trong mục Cài đặt.`,
        });
        return;
      }

      const result = await processAudioChunkPipeline({
        sttAuth,
        translationAuth: transAuth,
        pcm16: combined,
        sampleRate: active.pcmSampleRate,
        sourceLang: active.sourceLang,
        targetLang: active.targetLang,
        glossaryTerms: active.glossaryTerms,
      });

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

    const provider = active.liveProvider;
    const creds = db.resolveProviderCredentials(provider, {
      apiKey: active.clientApiKeys?.[provider],
    });

    if (!creds.apiKey) {
      return {
        connected: false,
        fallbackReason: `Chưa nhập API Key cho ${provider.toUpperCase()} — đang ở chế độ chờ nhập khóa hoặc dịch bằng nhận diện trình duyệt.`,
      };
    }

    const callbacks = {
      onReady: () => {
        if (!active) return;
        active.liveConnected = true;
        send({
          type: 'status',
          level: 'info',
          message: `Đã kết nối luồng trực tiếp ${provider === 'gemini' ? 'Gemini 4 Live Translate' : 'OpenAI Realtime'} (từ điển ${active.glossaryTerms.length} thuật ngữ).`,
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
          apiKey: creds.apiKey,
          model: creds.liveModel || 'gemini-4-live-translate',
          sourceLang: active.sourceLang,
          targetLang: active.targetLang,
          glossaryTerms: active.glossaryTerms,
          enableTts: active.enableTts,
          callbacks,
        });
      } else {
        active.liveBridge = createOpenAIRealtimeBridge({
          apiKey: creds.apiKey,
          model: creds.liveModel || 'gpt-realtime-2.1-mini',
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

        const settings = db.getPublicSettings();
        const engineMode = msg.engineMode || settings.engineMode;
        const liveProvider = msg.liveProvider || settings.liveProvider;
        const sttProvider = msg.sttProvider || settings.sttProvider;
        const translationProvider: AIProviderId =
          engineMode === 'live_direct'
            ? liveProvider
            : msg.translationProvider || settings.translationProvider;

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

        active = {
          sessionId,
          roomCode: room.roomCode,
          mode: msg.mode,
          sourceLang: msg.sourceLang,
          targetLang: msg.targetLang,
          engineMode,
          liveProvider,
          sttProvider,
          translationProvider,
          enableTts: msg.enableTts,
          glossaryTerms,
          clientApiKeys: msg.clientApiKeys,
          clientBaseUrl: msg.clientBaseUrl,
          clientModel: msg.clientModel,
          sequence: 0,
          liveBridge: null,
          liveConnected: false,
          pcmBuffers: [],
          pcmSampleRate: 16000,
          pcmBytesQueued: 0,
          lastVoiceAt: Date.now(),
          flushingAudio: false,
          flushInterval: null,
        };

        const bridgeResult = startLiveBridgeIfApplicable();

        // Background flush loop for Expert Pipeline or Live fallback chunked audio
        active.flushInterval = setInterval(() => {
          if (!active || active.liveConnected || active.pcmBuffers.length === 0) return;
          const elapsedSinceVoice = Date.now() - active.lastVoiceAt;
          const fourSecondsBytes = active.pcmSampleRate * 2 * 4.2;
          if (active.pcmBytesQueued >= fourSecondsBytes || elapsedSinceVoice > 1300) {
            void flushBufferedAudio(false);
          }
        }, 650);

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
          startLiveBridgeIfApplicable();
        }
        send({
          type: 'status',
          level: 'info',
          message: `Đã đảo chiều phiên dịch: ${msg.sourceLang.toUpperCase()} → ${msg.targetLang.toUpperCase()}.`,
        });
        break;
      }

      case 'audio.chunk': {
        if (!active) return;
        if (active.liveBridge && active.liveConnected) {
          active.liveBridge.sendAudioChunk(msg.pcm16Base64);
          return;
        }
        // Buffer PCM16 chunks for Expert Pipeline (Gemini / OpenAI STT -> Any LLM)
        const buf = Buffer.from(msg.pcm16Base64, 'base64');
        active.pcmSampleRate = msg.sampleRate || 16000;
        active.pcmBuffers.push(buf);
        active.pcmBytesQueued += buf.length;
        if (computePcm16Rms(buf) >= 0.01) {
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
            message: 'Hãy bấm "Bắt đầu phiên dịch" trước khi gửi nội dung dịch.',
          });
          return;
        }

        const sourceLang = msg.sourceLang ?? active.sourceLang;
        const targetLang = msg.targetLang ?? active.targetLang;

        if (!msg.isFinal) {
          const partialMsg: Extract<WsServerMessage, { type: 'transcript.partial' }> = {
            type: 'transcript.partial',
            sessionId: active.sessionId,
            sourceText: msg.text,
            translatedText: '',
            sourceLang,
            targetLang,
          };
          send(partialMsg);
          roomManager.publishPartial(active.roomCode, partialMsg);
          return;
        }

        const providerToUse: AIProviderId = active.translationProvider;
        const auth = resolveAuth(providerToUse);

        if (!auth.apiKey && auth.provider !== 'custom') {
          // Helpful offline/demo glossary-only preview when no API key is configured yet
          const matched = matchGlossaryTerms({
            sourceText: msg.text,
            translatedText: '',
            sourceLang,
            targetLang,
            terms: active.glossaryTerms,
          });
          let preview = msg.text;
          for (const m of matched) {
            const from = sourceLang === 'vi' ? m.vietnameseTerm : m.sourceTerm;
            const to = sourceLang === 'vi' ? m.sourceTerm : m.vietnameseTerm;
            preview = preview.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), to);
          }
          emitFinalSegment({
            sourceText: msg.text,
            translatedText: `[Chế độ thử chưa có API Key ${providerToUse.toUpperCase()}] ${preview}`,
            sourceLang,
            targetLang,
            providerUsed: providerToUse,
            latencyMs: 5,
            speakerLabel: msg.speakerLabel,
          });
          send({
            type: 'status',
            level: 'warning',
            message: `Chưa có API Key cho ${providerToUse.toUpperCase()}. Đang dùng khớp từ điển nội bộ — hãy nhập API Key trong Cài đặt để dịch AI đầy đủ.`,
          });
          return;
        }

        try {
          const result = await translateMedicalText({
            auth,
            text: msg.text,
            sourceLang,
            targetLang,
            glossaryTerms: active.glossaryTerms,
          });
          emitFinalSegment({
            sourceText: msg.text,
            translatedText: result.translatedText,
            sourceLang,
            targetLang,
            providerUsed: providerToUse,
            latencyMs: result.latencyMs,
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
