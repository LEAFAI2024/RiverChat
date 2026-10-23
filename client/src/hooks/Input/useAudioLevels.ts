import { useRef, useEffect, useCallback } from 'react';

/** Loudness that draws an empty bar, and loudness that draws a full one. Room
 *  noise sits near the floor and ordinary speech lands mid-range, which a
 *  linear scale could not do: speech is a few percent of full scale. */
const FLOOR_DB = -55;
const CEILING_DB = -12;

/**
 * Loudness of one time-domain frame on a 0-1 scale. RMS around the 128
 * midpoint, then decibels, because hearing is logarithmic and a linear mapping
 * left speech drawn as a row of dots.
 */
export function frameLevel(buffer: Uint8Array): number {
  if (buffer.length === 0) {
    return 0;
  }
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    const deviation = (buffer[i] - 128) / 128;
    sum += deviation * deviation;
  }
  const rms = Math.sqrt(sum / buffer.length);
  const db = 20 * Math.log10(Math.max(rms, 1e-6));
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)));
}

interface Tap {
  analyser: AnalyserNode;
  buffer: Uint8Array<ArrayBuffer>;
}

/**
 * Analyse only the recorder-owned stream. Web Speech exposes no PCM stream;
 * null means unavailable, not measured silence. This hook owns its audio graph,
 * never microphone permission or the lifetime of the supplied tracks.
 */
export default function useAudioLevels(
  active: boolean,
  stream: MediaStream | null = null,
): () => number | null {
  const tapRef = useRef<Tap | null>(null);

  useEffect(() => {
    if (!active || !stream) {
      return;
    }

    let context: AudioContext | undefined;
    let source: MediaStreamAudioSourceNode | undefined;
    let cancelled = false;
    let closing = false;
    const release = () => {
      source?.disconnect();
      source = undefined;
      if (context && context.state !== 'closed' && !closing) {
        closing = true;
        void context.close().catch(() => {
          console.error('[SpeechToText] Capture visualization cleanup failed');
        });
      }
    };

    const start = async () => {
      try {
        context = new AudioContext();
        if (context.state === 'suspended') await context.resume();
        if (cancelled) return;
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        source = context.createMediaStreamSource(stream);
        source.connect(analyser);
        tapRef.current = { analyser, buffer: new Uint8Array(analyser.fftSize) };
      } catch {
        release();
        console.error('[SpeechToText] Capture visualization unavailable');
      }
    };

    void start();

    return () => {
      cancelled = true;
      tapRef.current = null;
      release();
    };
  }, [active, stream]);

  return useCallback(() => {
    const tap = tapRef.current;
    if (tap == null) {
      return null;
    }
    tap.analyser.getByteTimeDomainData(tap.buffer);
    return frameLevel(tap.buffer);
  }, []);
}
