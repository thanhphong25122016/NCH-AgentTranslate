import WebSocket from 'ws';
import {
  buildMedicalSystemInstruction,
  type GlossaryTerm,
  type LanguageCode,
} from '@nch/shared';
import type { LiveBridgeCallbacks, LiveSessionBridge } from './geminiLiveBridge.js';

/**
 * Direct WebSocket bridge to OpenAI Realtime API (gpt-realtime-2.1 / gpt-realtime-2.1-mini).
 * Supports medical glossary system prompt injection, bilingual transcription, and optional audio output.
 */
export function createOpenAIRealtimeBridge(params: {
  apiKey: string;
  model: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  glossaryTerms: GlossaryTerm[];
  enableTts: boolean;
  callbacks: LiveBridgeCallbacks;
}): LiveSessionBridge {
  const wsUrl = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(params.model)}`;
  const ws = new WebSocket(wsUrl, {
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
    },
  });

  let ready = false;
  let closed = false;
  let currentSource = '';
  let currentTranslated = '';
  let lastAudioSentAt = Date.now();

  ws.on('open', () => {
    const instructions = buildMedicalSystemInstruction({
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      terms: params.glossaryTerms,
      maxTerms: 30,
    });

    ws.send(
      JSON.stringify({
        type: 'session.update',
        session: {
          type: 'realtime',
          instructions,
          output_modalities: params.enableTts ? ['audio', 'text'] : ['text'],
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: 24000 },
              transcription: { model: 'gpt-4o-mini-transcribe', language: params.sourceLang },
              turn_detection: {
                type: 'server_vad',
                threshold: 0.5,
                silence_duration_ms: 650,
              },
            },
            output: {
              format: { type: 'audio/pcm', rate: 24000 },
              voice: 'alloy',
            },
          },
        },
      })
    );
    ready = true;
    params.callbacks.onReady();
  });

  ws.on('message', (rawData) => {
    if (closed) return;
    try {
      const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
      const evt = JSON.parse(text) as {
        type: string;
        delta?: string;
        transcript?: string;
        text?: string;
        error?: { message?: string };
      };

      switch (evt.type) {
        case 'conversation.item.input_audio_transcription.completed':
          if (evt.transcript) {
            currentSource = evt.transcript.trim();
            params.callbacks.onPartial(currentSource, currentTranslated);
          }
          break;
        case 'response.output_text.delta':
        case 'response.output_audio_transcript.delta':
          if (evt.delta) {
            currentTranslated += evt.delta;
            params.callbacks.onPartial(currentSource, currentTranslated.trim());
          }
          break;
        case 'response.output_audio.delta':
          if (params.enableTts && evt.delta) {
            params.callbacks.onAudioOutput(evt.delta);
          }
          break;
        case 'response.done': {
          const src = currentSource.trim();
          const dst = currentTranslated.trim();
          if (src || dst) {
            const latency = Math.max(150, Date.now() - lastAudioSentAt);
            currentSource = '';
            currentTranslated = '';
            params.callbacks.onFinalSegment(src, dst, latency);
          }
          break;
        }
        case 'error':
          params.callbacks.onError(evt.error?.message || 'Lỗi OpenAI Realtime API');
          break;
      }
    } catch {
      // Ignore malformed events
    }
  });

  ws.on('error', (err) => {
    if (closed) return;
    params.callbacks.onError(err.message || 'Lỗi kết nối OpenAI Realtime WebSocket');
  });

  ws.on('close', (code, reasonBuf) => {
    if (closed) return;
    closed = true;
    const reason = reasonBuf.toString('utf8');
    if (!ready) {
      params.callbacks.onError(
        `OpenAI Realtime đóng kết nối (code ${code}${reason ? `: ${reason}` : ''})`
      );
    }
    params.callbacks.onClose();
  });

  return {
    sendAudioChunk(pcm16Base64: string) {
      if (closed || !ready || ws.readyState !== WebSocket.OPEN) return;
      lastAudioSentAt = Date.now();
      ws.send(
        JSON.stringify({
          type: 'input_audio_buffer.append',
          audio: pcm16Base64,
        })
      );
    },
    close() {
      if (closed) return;
      closed = true;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    },
  };
}
