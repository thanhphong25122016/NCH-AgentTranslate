import { LANGUAGES, type LanguageCode } from '@nch/shared';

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

  speakText(text: string, lang: LanguageCode, rate = 1.0): void {
    if (!('speechSynthesis' in window) || !text.trim()) return;
    try {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = LANGUAGES[lang].bcp47;
      utter.rate = Math.max(0.7, Math.min(1.5, rate));
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore synthesis unavailability
    }
  }

  stopAll(): void {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.nextStartTime = 0;
    }
  }
}
