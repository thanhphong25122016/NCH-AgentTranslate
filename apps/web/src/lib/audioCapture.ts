import { LANGUAGES, type AudioSourceMode, type LanguageCode } from '@nch/shared';

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Micro / Thiết bị thu âm #${idx + 1}`,
      }));
  } catch {
    return [];
  }
}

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

export interface PcmCaptureHandle {
  stop: () => void;
  setMuted: (muted: boolean) => void;
  sourceLabel: string;
}

export interface VadUtteranceCollector {
  pushFrame: (pcm16Base64: string, rms: number, frameDurationMs: number) => void;
  flushNow: () => void;
  reset: () => void;
}

/**
 * Pause-based Voice Activity Detection (VAD) utterance collector:
 * - Keeps a rolling ~450ms pre-roll buffer so the first syllable is never clipped.
 * - Adapts to ambient room/fan noise floor so silent background hum never triggers AI calls.
 * - Buffers the ENTIRE spoken sentence smoothly and emits it ONLY after a natural pause (~1.05s)
 *   or when reaching the max safety cap (~13s) for continuous conference speeches.
 */
export function createVadUtteranceCollector(params: {
  onSpeechStateChange?: (speaking: boolean) => void;
  onUtteranceReady: (pcmBase64Chunks: string[], peakRms: number, speechMs: number) => void;
  silencePauseMs?: number;
  maxUtteranceMs?: number;
  minSpeechMs?: number;
}): VadUtteranceCollector {
  const silencePauseMs = params.silencePauseMs ?? 1050;
  const maxUtteranceMs = params.maxUtteranceMs ?? 13000;
  const minSpeechMs = params.minSpeechMs ?? 420;

  let noiseFloor = 0.008;
  let preRoll: Array<{ b64: string; ms: number }> = [];
  let preRollMs = 0;

  let activeChunks: string[] = [];
  let utteranceMs = 0;
  let speechMs = 0;
  let trailingSilenceMs = 0;
  let peakRms = 0;
  let inSpeech = false;

  const emitAndReset = () => {
    const chunks = activeChunks;
    const finalPeak = peakRms;
    const finalSpeechMs = speechMs;

    activeChunks = [];
    utteranceMs = 0;
    speechMs = 0;
    trailingSilenceMs = 0;
    peakRms = 0;
    if (inSpeech) {
      inSpeech = false;
      params.onSpeechStateChange?.(false);
    }

    if (chunks.length > 0 && finalSpeechMs >= minSpeechMs && finalPeak >= 0.02) {
      params.onUtteranceReady(chunks, finalPeak, finalSpeechMs);
    }
  };

  return {
    pushFrame(pcm16Base64: string, rms: number, frameDurationMs: number) {
      const onsetThreshold = Math.max(0.018, Math.min(0.055, noiseFloor * 2.5));
      const holdThreshold = Math.max(0.012, onsetThreshold * 0.7);

      if (!inSpeech) {
        if (rms >= onsetThreshold) {
          inSpeech = true;
          params.onSpeechStateChange?.(true);
          // Prepend pre-roll so the very beginning of the first word is preserved cleanly
          activeChunks = preRoll.map((p) => p.b64);
          utteranceMs = preRollMs;
          preRoll = [];
          preRollMs = 0;

          activeChunks.push(pcm16Base64);
          utteranceMs += frameDurationMs;
          speechMs = frameDurationMs;
          trailingSilenceMs = 0;
          peakRms = rms;
        } else {
          // Track ambient noise floor gently while quiet
          noiseFloor = noiseFloor * 0.94 + Math.min(rms, 0.03) * 0.06;
          preRoll.push({ b64: pcm16Base64, ms: frameDurationMs });
          preRollMs += frameDurationMs;
          while (preRollMs > 480 && preRoll.length > 1) {
            const removed = preRoll.shift();
            if (removed) preRollMs -= removed.ms;
          }
        }
        return;
      }

      // Currently inside a spoken utterance
      activeChunks.push(pcm16Base64);
      utteranceMs += frameDurationMs;
      if (rms > peakRms) peakRms = rms;

      if (rms >= holdThreshold) {
        speechMs += frameDurationMs;
        trailingSilenceMs = 0;
      } else {
        trailingSilenceMs += frameDurationMs;
      }

      if (trailingSilenceMs >= silencePauseMs || utteranceMs >= maxUtteranceMs) {
        emitAndReset();
      }
    },

    flushNow() {
      emitAndReset();
    },

    reset() {
      preRoll = [];
      preRollMs = 0;
      activeChunks = [];
      utteranceMs = 0;
      speechMs = 0;
      trailingSilenceMs = 0;
      peakRms = 0;
      if (inSpeech) {
        inSpeech = false;
        params.onSpeechStateChange?.(false);
      }
    },
  };
}

/**
 * Captures live audio from either Microphone / Hall Mixer Line-in OR System/Tab Audio (Zoom/Teams/Meet),
 * resamples to 16kHz PCM16 mono chunks, and emits real-time waveform bars.
 */
export async function startPcmAudioCapture(params: {
  sourceMode: AudioSourceMode;
  deviceId?: string;
  onPcmChunk: (base64Pcm16: string, sampleRate: number, rms: number, durationMs: number) => void;
  onLevels: (bars: number[]) => void;
  onEnded?: () => void;
}): Promise<PcmCaptureHandle> {
  if (!navigator.mediaDevices) {
    throw new Error(
      'Trình duyệt không hỗ trợ thu âm hoặc trang chưa chạy trên HTTPS / localhost. Hãy kiểm tra kết nối HTTPS của máy chủ.'
    );
  }

  let stream: MediaStream;
  let sourceLabel = 'Micro mặc định';

  if (params.sourceMode === 'system_audio') {
    if (!navigator.mediaDevices.getDisplayMedia) {
      throw new Error(
        'Trình duyệt hiện tại không hỗ trợ thu âm thanh cuộc họp Zoom/Teams trực tiếp. Hãy dùng Chrome/Edge trên máy tính.'
      );
    }
    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      } as MediaTrackConstraints,
    });

    const audioTracks = displayStream.getAudioTracks();
    if (audioTracks.length === 0) {
      displayStream.getTracks().forEach((t) => t.stop());
      throw new Error(
        'Bạn chưa tích chọn "Chia sẻ âm thanh hệ thống / Share tab audio" trong hộp thoại trình duyệt.'
      );
    }

    // Stop unnecessary video capture track while preserving audio track where supported
    stream = displayStream;
    sourceLabel = audioTracks[0].label || 'Âm thanh cuộc họp (Zoom / Teams / Meet)';
  } else {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: params.deviceId ? { exact: params.deviceId } : undefined,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const audioTrack = stream.getAudioTracks()[0];
    sourceLabel = audioTrack?.label || 'Micro / Mixer hội trường';
  }

  const audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => undefined);
  }
  const sourceNode = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 64;

  // ScriptProcessorNode provides broad WebView/Safari/Chrome compatibility for 16kHz PCM streaming
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  let muted = false;
  let stopped = false;

  processor.onaudioprocess = (event) => {
    if (stopped || muted) return;
    const channelData = event.inputBuffer.getChannelData(0);
    const pcm16 = downsampleTo16kPcm(channelData, audioCtx.sampleRate);
    let sumSq = 0;
    for (let i = 0; i < pcm16.length; i++) {
      const s = pcm16[i] / 32768;
      sumSq += s * s;
    }
    const rms = pcm16.length > 0 ? Math.sqrt(sumSq / pcm16.length) : 0;
    const durationMs = (pcm16.length / 16000) * 1000;
    params.onPcmChunk(int16ToBase64(pcm16), 16000, rms, durationMs);
  };

  sourceNode.connect(analyser);
  sourceNode.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  let rafId = 0;
  const pumpLevels = () => {
    if (stopped) return;
    if (muted) {
      params.onLevels(new Array(18).fill(0.08));
    } else {
      analyser.getByteFrequencyData(freqData);
      const bars: number[] = [];
      for (let i = 0; i < 18; i++) {
        const val = (freqData[i] ?? 0) / 255;
        bars.push(Math.max(0.08, Math.min(1, val * 1.25)));
      }
      params.onLevels(bars);
    }
    rafId = requestAnimationFrame(pumpLevels);
  };
  rafId = requestAnimationFrame(pumpLevels);

  for (const track of stream.getAudioTracks()) {
    track.onended = () => {
      if (!stopped) {
        stop();
        params.onEnded?.();
      }
    };
  }

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    params.onLevels(new Array(18).fill(0.08));
    try {
      processor.disconnect();
      analyser.disconnect();
      sourceNode.disconnect();
      silentGain.disconnect();
    } catch {
      // ignore disconnect errors
    }
    stream.getTracks().forEach((t) => t.stop());
    void audioCtx.close().catch(() => undefined);
  };

  return {
    stop,
    setMuted: (next: boolean) => {
      muted = next;
    },
    sourceLabel,
  };
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface BrowserSpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function isBrowserSpeechSupported(): boolean {
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognitionLike;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognitionLike;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/**
 * Starts continuous Web Speech API dictation (useful for zero-cost STT paired with Claude / Grok / Gemini text translation).
 */
export function startBrowserSpeechRecognition(params: {
  lang: LanguageCode;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError?: (err: string) => void;
}): { stop: () => void; setLang: (lang: LanguageCode) => void } | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognitionLike;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognitionLike;
  };
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) return null;

  let active = true;
  let currentLang = params.lang;
  let rec: BrowserSpeechRecognitionLike | null = null;

  const spawn = () => {
    if (!active) return;
    rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = LANGUAGES[currentLang].bcp47;

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript ?? '';
        if (res.isFinal) {
          if (text.trim()) params.onFinal(text.trim());
        } else {
          interim += text;
        }
      }
      if (interim.trim()) params.onInterim(interim.trim());
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        active = false;
        params.onError?.('Chưa cấp quyền Micro cho nhận diện giọng nói trình duyệt.');
      }
    };

    rec.onend = () => {
      if (active) {
        setTimeout(spawn, 220);
      }
    };

    try {
      rec.start();
    } catch {
      // Ignore duplicate start
    }
  };

  spawn();

  return {
    stop() {
      active = false;
      try {
        rec?.stop();
      } catch {
        // ignore
      }
    },
    setLang(lang: LanguageCode) {
      currentLang = lang;
      try {
        rec?.stop();
      } catch {
        // ignore
      }
    },
  };
}
