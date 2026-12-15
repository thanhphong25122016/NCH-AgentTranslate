import { LANGUAGES, TTS_RATE_MAX, TTS_RATE_MIN, type LanguageCode } from '@nch/shared';

export interface SpeechVoiceOption {
  name: string;
  lang: string;
  localService: boolean;
}

/**
 * Lists available Web Speech Synthesis voices, optionally filtered by target language code.
 */
export function listSpeechVoices(lang?: LanguageCode): SpeechVoiceOption[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  try {
    const all = window.speechSynthesis.getVoices();
    if (!all.length) return [];
    const mapped = all.map((v) => ({
      name: v.name,
      lang: v.lang,
      localService: v.localService,
    }));
    if (!lang) return mapped;
    const prefix = LANGUAGES[lang].bcp47.slice(0, 2).toLowerCase();
    const matched = mapped.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    return matched.length > 0 ? matched : mapped;
  } catch {
    return [];
  }
}

/**
 * Gapless 24kHz PCM16 streaming player for Gemini Live / OpenAI Realtime voice output
 * plus Web Speech Synthesis fallback when optional TTS reading is toggled ON.
 */
export class StreamingAudioPlayer {
  private ctx: AudioContext | null = null;
  private nextStartTime = 0;

  enqueuePcm24Base64(base64: string, sampleRate = 24000): void {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate });
      this.nextStartTime = this.ctx.currentTime;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768;
    }

    const buffer = this.ctx.createBuffer(1, float32.length, sampleRate);
    buffer.copyToChannel(float32, 0);

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);

    const startAt = Math.max(this.ctx.currentTime + 0.02, this.nextStartTime);
    src.start(startAt);
    this.nextStartTime = startAt + buffer.duration;
  }

  speakText(text: string, lang: LanguageCode, rate = 1.0, voiceName?: string): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) return;
    try {
      const utter = new SpeechSynthesisUtterance(text);
      const bcp47 = LANGUAGES[lang].bcp47;
      utter.lang = bcp47;
      utter.rate = Math.max(TTS_RATE_MIN, Math.min(TTS_RATE_MAX, rate));

      const voices = window.speechSynthesis.getVoices();
      if (voices.length > 0) {
        const cleanName = (voiceName ?? '').trim();
        let chosen: SpeechSynthesisVoice | undefined;
        if (cleanName && cleanName !== 'default') {
          chosen = voices.find((v) => v.name === cleanName || v.voiceURI === cleanName);
        }
        if (!chosen) {
          const langPrefix = bcp47.slice(0, 2).toLowerCase();
          chosen =
            voices.find((v) => v.lang.toLowerCase() === bcp47.toLowerCase()) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
        }
        if (chosen) {
          utter.voice = chosen;
        }
      }

      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore synthesis unavailability
    }
  }

  stopAll(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.nextStartTime = 0;
    }
  }
}
