import {
  clampSpeechTimingConfig,
  getNoiseSensitivityThresholds,
  type NoiseSensitivity,
} from './presets.js';

export interface VadCollectorConfig {
  silencePauseMs?: number;
  maxUtteranceMs?: number;
  minSpeechMs?: number;
  noiseSensitivity?: NoiseSensitivity;
}

export interface VadAudioMetrics {
  rms: number;
  threshold: number;
  noiseFloor: number;
  speaking: boolean;
  bufferedMs: number;
}

export interface VadUtteranceCollector {
  pushFrame: (pcm16Base64: string, rms: number, frameDurationMs: number) => void;
  updateConfig: (patch: VadCollectorConfig) => void;
  getConfig: () => Required<VadCollectorConfig>;
  flushNow: () => boolean;
  reset: () => void;
}

/**
 * Pause-based Voice Activity Detection (VAD) utterance collector:
 * - Keeps a rolling ~480ms pre-roll buffer so the first syllable is never clipped.
 * - Adapts to ambient room/fan noise floor according to selected NoiseSensitivity (quiet / normal / noisy).
 * - Supports live hot-reconfiguration (updateConfig) during an active session without losing buffered audio.
 * - Emits utterances on natural speech pause, maxUtteranceMs safety cap, or manual flushNow().
 */
export function createVadUtteranceCollector(params: {
  onSpeechStateChange?: (speaking: boolean) => void;
  onAudioMetrics?: (metrics: VadAudioMetrics) => void;
  onUtteranceReady: (pcmBase64Chunks: string[], peakRms: number, speechMs: number) => void;
  silencePauseMs?: number;
  maxUtteranceMs?: number;
  minSpeechMs?: number;
  noiseSensitivity?: NoiseSensitivity;
}): VadUtteranceCollector {
  const initial = clampSpeechTimingConfig({
    speechPacePreset: 'custom',
    silencePauseMs: params.silencePauseMs ?? 1050,
    maxUtteranceMs: params.maxUtteranceMs ?? 13000,
    minSpeechMs: params.minSpeechMs ?? 420,
    noiseSensitivity: params.noiseSensitivity ?? 'normal',
  });

  let silencePauseMs = initial.silencePauseMs;
  let maxUtteranceMs = initial.maxUtteranceMs;
  let minSpeechMs = initial.minSpeechMs;
  let noiseSensitivity: NoiseSensitivity = initial.noiseSensitivity;

  const defaultNoiseFloorFor = (sensitivity: NoiseSensitivity): number => {
    const spec = getNoiseSensitivityThresholds(sensitivity);
    return Math.min(0.008, (spec.minOnsetRms / spec.noiseMultiplier) * 0.9);
  };

  let noiseFloor = defaultNoiseFloorFor(noiseSensitivity);
  let preRoll: Array<{ b64: string; ms: number }> = [];
  let preRollMs = 0;

  let activeChunks: Array<{ b64: string; ms: number }> = [];
  let utteranceMs = 0;
  let speechMs = 0;
  let trailingSilenceMs = 0;
  let peakRms = 0;
  let inSpeech = false;

  const computeThresholds = () => {
    const spec = getNoiseSensitivityThresholds(noiseSensitivity);
    const onsetThreshold = Math.max(
      spec.minOnsetRms,
      Math.min(spec.maxOnsetRms, noiseFloor * spec.noiseMultiplier)
    );
    const holdThreshold = Math.max(spec.minOnsetRms * 0.68, onsetThreshold * 0.7);
    return { spec, onsetThreshold, holdThreshold };
  };

  /**
   * Emits the buffered utterance and resets state.
   * When `hardCapSplit` is true (speaker kept talking continuously up to maxUtteranceMs with zero breath pause),
   * retains the last ~260ms of audio in `preRoll` so the next utterance starts smoothly without clipping
   * boundary syllables (e.g. a speaker's proper name).
   */
  const emitAndReset = (forced = false, hardCapSplit = false): boolean => {
    const entries = activeChunks;
    const chunks = entries.map((e) => e.b64);
    const finalPeak = peakRms;
    const finalSpeechMs = speechMs;
    const spec = getNoiseSensitivityThresholds(noiseSensitivity);

    activeChunks = [];
    utteranceMs = 0;
    speechMs = 0;
    trailingSilenceMs = 0;
    peakRms = 0;
    if (inSpeech) {
      inSpeech = false;
      params.onSpeechStateChange?.(false);
    }

    if (hardCapSplit && entries.length > 0) {
      const overlapTargetMs = 260;
      const tail: Array<{ b64: string; ms: number }> = [];
      let tailMs = 0;
      for (let i = entries.length - 1; i >= 0; i--) {
        tail.unshift(entries[i]);
        tailMs += entries[i].ms;
        if (tailMs >= overlapTargetMs) break;
      }
      preRoll = tail;
      preRollMs = tailMs;
    }

    const requiredSpeechMs = forced ? Math.min(180, minSpeechMs) : minSpeechMs;
    const requiredPeakRms = forced ? spec.minPeakRms * 0.7 : spec.minPeakRms;

    if (chunks.length > 0 && finalSpeechMs >= requiredSpeechMs && finalPeak >= requiredPeakRms) {
      params.onUtteranceReady(chunks, finalPeak, finalSpeechMs);
      return true;
    }
    return false;
  };

  return {
    pushFrame(pcm16Base64: string, rms: number, frameDurationMs: number) {
      const { onsetThreshold, holdThreshold } = computeThresholds();

      if (!inSpeech) {
        if (rms >= onsetThreshold) {
          inSpeech = true;
          params.onSpeechStateChange?.(true);
          // Prepend pre-roll so the very beginning of the first word is preserved cleanly
          activeChunks = [...preRoll];
          utteranceMs = preRollMs;
          preRoll = [];
          preRollMs = 0;

          activeChunks.push({ b64: pcm16Base64, ms: frameDurationMs });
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
        params.onAudioMetrics?.({
          rms,
          threshold: onsetThreshold,
          noiseFloor,
          speaking: inSpeech,
          bufferedMs: utteranceMs,
        });
        return;
      }

      // Currently inside a spoken utterance
      activeChunks.push({ b64: pcm16Base64, ms: frameDurationMs });
      utteranceMs += frameDurationMs;
      if (rms > peakRms) peakRms = rms;

      if (rms >= holdThreshold) {
        speechMs += frameDurationMs;
        trailingSilenceMs = 0;
      } else {
        trailingSilenceMs += frameDurationMs;
      }

      params.onAudioMetrics?.({
        rms,
        threshold: onsetThreshold,
        noiseFloor,
        speaking: inSpeech,
        bufferedMs: utteranceMs,
      });

      // Soft-Boundary Window: once past 65% of maxUtteranceMs, look for a natural breath/clause micro-pause
      // (240–450ms) so long Vietnamese speeches split cleanly between clauses instead of hard-chopping mid-word.
      const softWindowStartMs = Math.round(maxUtteranceMs * 0.65);
      const softPauseMs = Math.min(silencePauseMs, Math.max(240, Math.round(silencePauseMs * 0.3)));

      if (trailingSilenceMs >= silencePauseMs) {
        emitAndReset(false, false);
      } else if (utteranceMs >= softWindowStartMs && trailingSilenceMs >= softPauseMs) {
        emitAndReset(false, false);
      } else if (utteranceMs >= maxUtteranceMs) {
        emitAndReset(false, true);
      }
    },

    updateConfig(patch: VadCollectorConfig) {
      const prevSpec = getNoiseSensitivityThresholds(noiseSensitivity);
      const clamped = clampSpeechTimingConfig({
        speechPacePreset: 'custom',
        silencePauseMs: patch.silencePauseMs ?? silencePauseMs,
        maxUtteranceMs: patch.maxUtteranceMs ?? maxUtteranceMs,
        minSpeechMs: patch.minSpeechMs ?? minSpeechMs,
        noiseSensitivity: patch.noiseSensitivity ?? noiseSensitivity,
      });
      silencePauseMs = clamped.silencePauseMs;
      maxUtteranceMs = clamped.maxUtteranceMs;
      minSpeechMs = clamped.minSpeechMs;
      noiseSensitivity = clamped.noiseSensitivity;
      const nextSpec = getNoiseSensitivityThresholds(noiseSensitivity);
      if (nextSpec.minOnsetRms < prevSpec.minOnsetRms) {
        noiseFloor = Math.min(noiseFloor, defaultNoiseFloorFor(noiseSensitivity));
      }
    },

    getConfig(): Required<VadCollectorConfig> {
      return {
        silencePauseMs,
        maxUtteranceMs,
        minSpeechMs,
        noiseSensitivity,
      };
    },

    flushNow(): boolean {
      return emitAndReset(true, false);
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
