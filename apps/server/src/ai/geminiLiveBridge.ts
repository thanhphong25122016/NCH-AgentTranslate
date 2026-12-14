import WebSocket from 'ws';
import {
  buildMedicalSystemInstruction,
  LANGUAGES,
  type GlossaryTerm,
  type LanguageCode,
} from '@nch/shared';

export interface LiveBridgeCallbacks {
  onReady: () => void;
  onPartial: (sourceText: string, translatedText: string) => void;
  onFinalSegment: (sourceText: string, translatedText: string, latencyMs: number) => void;
  onAudioOutput: (pcm24Base64: string) => void;
  onError: (reason: string) => void;
  onClose: () => void;
}

export interface LiveSessionBridge {
  sendAudioChunk(pcm16Base64: string): void;
  close(): void;
}

/**
 * Direct WebSocket bridge to Google Gemini Live API (gemini-4-live-translate).
 * Streams 16kHz PCM audio and receives simultaneous bilingual transcripts + optional 24kHz PCM translated voice.
 */
export function createGeminiLiveBridge(params: {
  apiKey: string;
  model: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  glossaryTerms: GlossaryTerm[];
  enableTts: boolean;
  callbacks: LiveBridgeCallbacks;
}): LiveSessionBridge {
  const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(
    params.apiKey
  )}`;

  const ws = new WebSocket(wsUrl);
  let setupComplete = false;
  let closed = false;
  let pendingSource = '';
  let pendingTranslated = '';
  let lastAudioSentAt = Date.now();
  let flushTimer: NodeJS.Timeout | null = null;

  const flushIfNeeded = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    const src = pendingSource.trim();
    const dst = pendingTranslated.trim();
    if (src || dst) {
      const latency = Math.max(150, Date.now() - lastAudioSentAt);
      pendingSource = '';
      pendingTranslated = '';
      params.callbacks.onFinalSegment(src, dst, latency);
    }
  };

  const scheduleFlush = () => {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(flushIfNeeded, 2400);
  };

  ws.on('open', () => {
    const modelName = params.model.startsWith('models/')
      ? params.model
      : `models/${params.model}`;

    const systemInstructionText = buildMedicalSystemInstruction({
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.glossaryTerms,
      maxTerms: 0,
    });

    const isTranslateModel = modelName.includes('live-translate');
    const setupPayload: Record<string, unknown> = {
      model: modelName,
      systemInstruction: {
        parts: [{ text: systemInstructionText }],
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      generationConfig: {
        responseModalities: ['AUDIO'],
      },
    };

    if (isTranslateModel) {
      setupPayload.translationConfig = {
        targetLanguageCode: LANGUAGES[params.targetLang].geminiCode,
      };
    }

    ws.send(JSON.stringify({ setup: setupPayload }));
  });

  ws.on('message', (rawData) => {
    if (closed) return;
    try {
      const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
      const msg = JSON.parse(text) as {
        setupComplete?: unknown;
        serverContent?: {
          inputTranscription?: { text?: string };
          outputTranscription?: { text?: string };
          turnComplete?: boolean;
          modelTurn?: {
            parts?: Array<{
              text?: string;
              inlineData?: { mimeType?: string; data?: string };
            }>;
          };
        };
      };

      if (msg.setupComplete && !setupComplete) {
        setupComplete = true;
        params.callbacks.onReady();
        return;
      }

      const sc = msg.serverContent;
      if (!sc) return;

      let updated = false;
      if (sc.inputTranscription?.text) {
        pendingSource += sc.inputTranscription.text;
        updated = true;
      }
      if (sc.outputTranscription?.text) {
        pendingTranslated += sc.outputTranscription.text;
        updated = true;
      }

      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.text) {
            pendingTranslated += part.text;
            updated = true;
          }
          if (params.enableTts && part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm')) {
            params.callbacks.onAudioOutput(part.inlineData.data);
          }
        }
      }

      if (updated) {
        params.callbacks.onPartial(pendingSource.trim(), pendingTranslated.trim());
        scheduleFlush();
      }

      if (sc.turnComplete) {
        flushIfNeeded();
      }
    } catch {
      // Ignore non-JSON control frames
    }
  });

  ws.on('error', (err) => {
    if (closed) return;
    params.callbacks.onError(err.message || 'Lỗi kết nối Gemini Live WebSocket');
  });

  ws.on('close', (code, reasonBuf) => {
    if (flushTimer) clearTimeout(flushTimer);
    if (closed) return;
    closed = true;
    const reason = reasonBuf.toString('utf8');
    if (!setupComplete) {
      params.callbacks.onError(
        `Gemini Live đóng kết nối trước khi sẵn sàng (code ${code}${reason ? `: ${reason}` : ''})`
      );
    }
    params.callbacks.onClose();
  });

  return {
    sendAudioChunk(pcm16Base64: string) {
      if (closed || !setupComplete || ws.readyState !== WebSocket.OPEN) return;
      lastAudioSentAt = Date.now();
      ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              mimeType: 'audio/pcm;rate=16000',
              data: pcm16Base64,
            },
          },
        })
      );
    },
    close() {
      if (closed) return;
      closed = true;
      if (flushTimer) clearTimeout(flushTimer);
      flushIfNeeded();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    },
  };
}
