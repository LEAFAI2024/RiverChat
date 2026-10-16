import { apiBaseUrl, request } from 'librechat-data-provider';
import type { VoiceJournalEvent } from '../../../packages/api/src/voice/journal';

type Entry = Omit<VoiceJournalEvent, 'event_id'> & {
  voice_session_id: string;
  conversation_id: string;
};
type QueuedEntry = Entry & { event_id: string };

const storageKey = 'riverchat.voice.pending-events.v1';
const pending = new Map<string, QueuedEntry[]>();
let sending = false;

try {
  const saved: QueuedEntry[] = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
  for (const entry of saved) {
    const queue = pending.get(entry.voice_session_id) ?? [];
    queue.push(entry);
    pending.set(entry.voice_session_id, queue);
  }
} catch (error) {
  console.error('[NaturalVoice] VOICE_JOURNAL_RESTORE_FAILED', error);
}

function checkpoint() {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify([...pending.values()].flat()));
  } catch (error) {
    console.error('[NaturalVoice] VOICE_JOURNAL_CHECKPOINT_FAILED', error);
  }
}

/** Diagnostics only: no speech gating, retry timers, intervals or transcript storage. */
export function persistVoiceEvent(entry: Entry) {
  const queue = pending.get(entry.voice_session_id) ?? [];
  if (queue.length >= 2048) {
    console.error('[NaturalVoice] VOICE_JOURNAL_QUEUE_FULL', entry.voice_session_id);
    return;
  }
  queue.push({ ...entry, event_id: crypto.randomUUID() });
  pending.set(entry.voice_session_id, queue);
  checkpoint();
  if (sending) return;
  sending = true;
  queueMicrotask(() => {
    void drain();
  });
}

async function drain() {
  try {
    for (const [sessionId, queue] of pending) {
      while (queue.length) {
        const batch = queue.slice(0, 32);
        const events = batch.map(
          ({ voice_session_id: _session, conversation_id: _conversation, ...event }) => ({
            ...event,
          }),
        );
        try {
          const result: { stored: number } = await request.post(
            `${apiBaseUrl()}/api/auth/leaf/voice/admission/${encodeURIComponent(sessionId)}/events`,
            { conversation_id: batch[0].conversation_id, events },
            { adapter: 'fetch', fetchOptions: { keepalive: true }, timeout: 30000 },
          );
          if (result.stored !== events.length) throw new Error('VOICE_JOURNAL_WRITE_FAILED');
          queue.splice(0, batch.length);
          checkpoint();
        } catch (error) {
          console.error('[NaturalVoice] VOICE_JOURNAL_WRITE_FAILED', sessionId, error);
          break;
        }
      }
      if (!queue.length) pending.delete(sessionId);
    }
  } finally {
    sending = false;
  }
}
