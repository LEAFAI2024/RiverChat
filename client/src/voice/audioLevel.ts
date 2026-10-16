import { useSyncExternalStore } from 'react';

let currentSession: object | undefined;
let snapshot = 0;
const listeners = new Set<() => void>();

function publish(level: number) {
  snapshot = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  listeners.forEach((listener) => listener());
}

/** A single-session, UI-only audio level channel; it never opens or owns a microphone. */
export function createVoiceAudioLevelChannel() {
  const owner = {};
  currentSession = owner;
  publish(0);

  return {
    report(level: number) {
      if (currentSession === owner) publish(level);
    },
    dispose() {
      if (currentSession === owner) {
        currentSession = undefined;
        publish(0);
      }
    },
  };
}

export function useVoiceAudioLevel() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
    () => 0,
  );
}
