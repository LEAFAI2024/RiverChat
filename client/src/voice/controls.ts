import { useSyncExternalStore } from 'react';

export type VoiceControls = {
  enabled: boolean;
  listening: boolean;
  active: boolean;
  retryAvailable: boolean;
  available: boolean;
  busy: boolean;
  status: string;
  unavailableReason?:
    | 'com_ui_voice_requires_leaf'
    | 'com_ui_voice_session_locked'
    | 'com_ui_voice_requires_group'
    | 'com_ui_voice_requires_saved_chat'
    | 'com_ui_voice_requires_agent'
    | 'com_ui_voice_native_busy';
  toggle: () => void;
  toggleConversation: () => void;
  setNativeBusy: (busy: boolean) => void;
};

// Settings is outside ChatForm's React tree. It accesses only the mounted primary owner,
// never creates a second session or selects an arbitrary/latest conversation.
const owners = new Map<object, VoiceControls>();
const listeners = new Set<() => void>();
let snapshot: VoiceControls | null = null;
const notify = () => {
  snapshot = owners.size === 1 ? (owners.values().next().value ?? null) : null;
  listeners.forEach((listener) => listener());
};

export function publishPrimaryVoice(owner: object, controls: VoiceControls) {
  owners.set(owner, controls);
  notify();
}
export function removePrimaryVoice(owner: object) {
  if (owners.delete(owner)) notify();
}
export function usePrimaryVoiceControls() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => snapshot,
    () => null,
  );
}
