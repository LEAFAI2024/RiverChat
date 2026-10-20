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
let drainPromise: Promise<void> | undefined;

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
  void startDrain();
}

function startDrain(sessionId?: string) {
  if (sending) return drainPromise;
  sending = true;
  const operation = Promise.resolve().then(() => drain(sessionId));
  const tracked = operation.finally(() => {
    if (drainPromise === tracked) drainPromise = undefined;
  });
  drainPromise = tracked;
  return tracked;
}

/** Finish queued events before the matching admission is closed. */
export async function flushVoiceEvents(sessionId: string): Promise<void> {
  const inFlight = drainPromise;
  if (inFlight) await inFlight;
  if (!pending.get(sessionId)?.length) return;

  // A close-time pass retries deferred writes once; it never loops on a failing endpoint.
  const retry = startDrain(sessionId);
  if (retry) await retry;
  if (pending.get(sessionId)?.length) throw new Error('VOICE_JOURNAL_FLUSH_INCOMPLETE');
}

async function drain(sessionId?: string) {
  try {
    const sessions = sessionId ? [sessionId] : [...pending.keys()];
    for (const queuedSessionId of sessions) {
      const queue = pending.get(queuedSessionId);
      if (!queue) continue;
      while (queue.length) {
        const batch = queue.slice(0, 32);
        const events = batch.map(
          ({ voice_session_id: _session, conversation_id: _conversation, ...event }) => ({
            ...event,
          }),
        );
        try {
          const result: { stored: number } = await request.post(
            `${apiBaseUrl()}/api/auth/leaf/voice/admission/${encodeURIComponent(queuedSessionId)}/events`,
            { conversation_id: batch[0].conversation_id, events },
            { adapter: 'fetch', fetchOptions: { keepalive: true }, timeout: 30000 },
          );
          if (result.stored !== events.length) throw new Error('VOICE_JOURNAL_WRITE_FAILED');
          queue.splice(0, batch.length);
          checkpoint();
        } catch (error) {
          console.error('[NaturalVoice] VOICE_JOURNAL_WRITE_FAILED', queuedSessionId, error);
          break;
        }
      }
      if (!queue.length) pending.delete(queuedSessionId);
    }
  } finally {
    sending = false;
  }
}
