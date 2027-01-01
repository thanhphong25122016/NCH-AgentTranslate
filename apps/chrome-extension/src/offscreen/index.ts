import {
  createVadUtteranceCollector,
  LANGUAGES,
  resolveSpeechPresetValues,
  type LanguageCode,
  type NoiseSensitivity,
  type SpeechPacePreset,
  type VadUtteranceCollector,
} from '@nch/shared';

/**
 * MV3 Offscreen Document Audio Engine:
 * - Captures tab audio via `chromeMediaSource: 'tab'` streamId from `chrome.tabCapture`.
 * - Preserves live speaker playback (`passthroughGain -> audioCtx.destination`) so users
 *   keep hearing YouTube / Google Meet / Zoom / MS Teams while translating!
 * - Resamples audio to 16kHz PCM16 mono and feeds `@nch/shared` Smart Soft-Boundary VAD v1.7.0.
 * - Also provides `speechSynthesis` TTS playback since MV3 service workers lack Web Speech API.
 */

interface ActiveCapture {
  stream: MediaStream;
  audioCtx: AudioContext;
  sourceNode: MediaStreamAudioSourceNode;
  passthroughGain: GainNode;
  processor: ScriptProcessorNode;
  silentGain: GainNode;
  vad: VadUtteranceCollector;
  stop: () => void;
}

let activeCapture: ActiveCapture | null = null;
let lastMetricsSentAt = 0;

function downsampleTo16kPcm(float32Input: Float32Array, inputRate: number): Int16Array {
  const targetRate = 16000;
  if (inputRate === targetRate) {
    const out = new Int16Array(float32Input.length);
    for (let i = 0; i < float32Input.length; i++) {
      const clamped = Math.max(-1, Math.min(1, float32Input[i]));
      out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }
    return out;
  }

  const ratio = inputRate / targetRate;
  const outputLength = Math.floor(float32Input.length / ratio);
  const out = new Int16Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(float32Input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += float32Input[j];
      count++;
    }
    const sample = count > 0 ? sum / count : float32Input[start] ?? 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

function int16ToBase64(int16: Int16Array): string {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function stopCurrentCapture(): void {
  if (!activeCapture) return;
  const prev = activeCapture;
  activeCapture = null;
  prev.stop();
}

async function startTabAudioCapture(params: {
  streamId: string;
  tabId: number;
  passthroughTabAudio: boolean;
  streamRawPcm: boolean;
  vadConfig: {
    speechPacePreset?: SpeechPacePreset;
    silencePauseMs?: number;
    maxUtteranceMs?: number;
    noiseSensitivity?: NoiseSensitivity;
  };
}): Promise<void> {
  stopCurrentCapture();

  const constraints = {
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: params.streamId,
      },
    },
    video: false,
  } as unknown as MediaStreamConstraints;

  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => undefined);
  }

  const sourceNode = audioCtx.createMediaStreamSource(stream);
  // Keep tab audio audible to the user's speakers/headphones!
  const passthroughGain = audioCtx.createGain();
  passthroughGain.gain.value = params.passthroughTabAudio ? 1 : 0;
  sourceNode.connect(passthroughGain);
  passthroughGain.connect(audioCtx.destination);

  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  const presetMinSpeech = params.vadConfig.speechPacePreset
    ? resolveSpeechPresetValues(params.vadConfig.speechPacePreset).minSpeechMs
    : 420;

  const vad = createVadUtteranceCollector({
    silencePauseMs: params.vadConfig.silencePauseMs ?? 1050,
    maxUtteranceMs: params.vadConfig.maxUtteranceMs ?? 13000,
    minSpeechMs: presetMinSpeech,
    noiseSensitivity: params.vadConfig.noiseSensitivity ?? 'normal',
    onAudioMetrics: (metrics) => {
      const now = Date.now();
      if (now - lastMetricsSentAt < 130) return;
      lastMetricsSentAt = now;
      chrome.runtime.sendMessage({
        type: 'NCH_OFFSCREEN_METRICS',
        payload: {
          tabId: params.tabId,
          rms: metrics.rms,
          threshold: metrics.threshold,
          speaking: metrics.speaking,
          bufferedMs: metrics.bufferedMs,
        },
      });
    },
    onUtteranceReady: (pcmBase64Chunks, peakRms, speechMs) => {
      chrome.runtime.sendMessage({
        type: 'NCH_OFFSCREEN_UTTERANCE',
        payload: {
          tabId: params.tabId,
          pcmBase64Chunks,
          sampleRate: 16000,
          peakRms,
          speechMs,
        },
      });
    },
  });

  let stopped = false;

  processor.onaudioprocess = (event) => {
    if (stopped) return;
    const channelData = event.inputBuffer.getChannelData(0);
    const pcm16 = downsampleTo16kPcm(channelData, audioCtx.sampleRate);
    let sumSq = 0;
    for (let i = 0; i < pcm16.length; i++) {
      const s = pcm16[i] / 32768;
      sumSq += s * s;
    }
    const rms = pcm16.length > 0 ? Math.sqrt(sumSq / pcm16.length) : 0;
    const durationMs = (pcm16.length / 16000) * 1000;
    const b64 = int16ToBase64(pcm16);

    if (params.streamRawPcm) {
      chrome.runtime.sendMessage({
        type: 'NCH_OFFSCREEN_PCM_CHUNK',
        payload: {
          tabId: params.tabId,
          base64Pcm16: b64,
          sampleRate: 16000,
          rms,
        },
      });
    }
    vad.pushFrame(b64, rms, durationMs);
  };

  sourceNode.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    vad.reset();
    try {
      processor.disconnect();
      passthroughGain.disconnect();
      sourceNode.disconnect();
      silentGain.disconnect();
    } catch {
      // ignore disconnect errors
    }
    stream.getTracks().forEach((t) => t.stop());
    void audioCtx.close().catch(() => undefined);
  };

  for (const track of stream.getAudioTracks()) {
    track.onended = () => {
      if (!stopped) {
        stopCurrentCapture();
        chrome.runtime.sendMessage({
          type: 'NCH_OFFSCREEN_ENDED',
          payload: { tabId: params.tabId },
        });
      }
    };
  }

  activeCapture = {
    stream,
    audioCtx,
    sourceNode,
    passthroughGain,
    processor,
    silentGain,
    vad,
    stop,
  };
}

function speakTts(text: string, lang: LanguageCode, rate = 1.0): void {
  if (!('speechSynthesis' in window) || !text.trim()) return;
  try {
    const utter = new SpeechSynthesisUtterance(text.trim());
    utter.lang = LANGUAGES[lang]?.bcp47 || 'vi-VN';
    utter.rate = Math.max(0.8, Math.min(1.4, rate));
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech errors
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') return;

  if (message.type === 'NCH_OFFSCREEN_START') {
    startTabAudioCapture(message.payload)
      .then(() => sendResponse({ ok: true }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (message.type === 'NCH_OFFSCREEN_STOP') {
    stopCurrentCapture();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    sendResponse({ ok: true });
    return;
  }

  if (message.type === 'NCH_OFFSCREEN_UPDATE_VAD') {
    if (activeCapture && message.payload) {
      const p = message.payload as {
        speechPacePreset?: SpeechPacePreset;
        silencePauseMs?: number;
        maxUtteranceMs?: number;
        noiseSensitivity?: NoiseSensitivity;
        passthroughTabAudio?: boolean;
      };
      activeCapture.vad.updateConfig({
        silencePauseMs: p.silencePauseMs,
        maxUtteranceMs: p.maxUtteranceMs,
        minSpeechMs: p.speechPacePreset
          ? resolveSpeechPresetValues(p.speechPacePreset).minSpeechMs
          : undefined,
        noiseSensitivity: p.noiseSensitivity,
      });
      if (typeof p.passthroughTabAudio === 'boolean') {
        activeCapture.passthroughGain.gain.value = p.passthroughTabAudio ? 1 : 0;
      }
    }
    sendResponse({ ok: true });
    return;
  }

  if (message.type === 'NCH_OFFSCREEN_FLUSH') {
    const emitted = activeCapture?.vad.flushNow() ?? false;
    sendResponse({ ok: true, emitted });
    return;
  }

  if (message.type === 'NCH_OFFSCREEN_SPEAK') {
    const { text, lang, rate } = message.payload as {
      text: string;
      lang: LanguageCode;
      rate?: number;
    };
    speakTts(text, lang, rate);
    sendResponse({ ok: true });
  }
});
