import { apiBaseUrl, request } from 'librechat-data-provider';
import type { VoiceJournalEvent } from '../../../packages/api/src/voice/journal';

type Entry = Omit<VoiceJournalEvent, 'event_id'> & {
  voice_session_id: string;
  conversation_id: string;
};
type QueuedEntry = Entry & { event_id: string };
type FailureState = {
  disposition: 'blocked' | 'deferred';
  status?: number;
  error_code?: string;
};
type StoredJournal = {
  version: 2;
  events: QueuedEntry[];
  failures: Record<string, FailureState>;
};

const storageKey = 'riverchat.voice.pending-events.v1';
const pending = new Map<string, QueuedEntry[]>();
const failures = new Map<string, FailureState>();
const activeSessions = new Set<string>();
const attemptedThisPage = new Set<string>();
const drains = new Map<string, Promise<void>>();
let restoreFailed = false;
let checkpointGeneration = 0;
let checkpointScheduled = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQueuedEntry(value: unknown): value is QueuedEntry {
  if (!isRecord(value)) return false;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const optional = (key: string, predicate: (candidate: unknown) => boolean) =>
    value[key] === undefined || predicate(value[key]);
  const nonNegative = (candidate: unknown) =>
    typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0;
  const nonNegativeInteger = (candidate: unknown) =>
    typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0;
  const allowedKeys = new Set([
    'voice_session_id',
    'conversation_id',
    'event_id',
    'event',
    'timestamp',
    'elapsed_ms',
    'request_id',
    'response_message_id',
    'generation_created_at',
    'segment_id',
    'duration_ms',
    'bytes',
    'bytes_sent',
    'packets_sent',
    'pending',
    'engine_initiated',
    'bridge_callback_initiated',
    'native_already_stopping',
    'error_code',
    'failure_phase',
    'failure_scope',
    'session_state',
    'notice_decision',
    'playback_allowed',
    'audio_paused',
    'audio_muted',
    'audio_volume',
    'audio_current_time',
    'audio_ready_state',
    'sample_interval_ms',
    'sample_rms',
    'sample_peak',
    'input_output_envelope_correlation',
    'input_output_lag_ms',
  ]);
  if (!Object.keys(value).every((key) => allowedKeys.has(key))) return false;
  return (
    typeof value.voice_session_id === 'string' &&
    uuid.test(value.voice_session_id) &&
    typeof value.conversation_id === 'string' &&
    uuid.test(value.conversation_id) &&
    typeof value.event_id === 'string' &&
    uuid.test(value.event_id) &&
    typeof value.event === 'string' &&
    /^[a-z][a-z0-9_.]{0,79}$/.test(value.event) &&
    typeof value.timestamp === 'string' &&
    Number.isFinite(Date.parse(value.timestamp)) &&
    nonNegative(value.elapsed_ms) &&
    optional('request_id', (candidate) => typeof candidate === 'string' && uuid.test(candidate)) &&
    optional(
      'response_message_id',
      (candidate) => typeof candidate === 'string' && uuid.test(candidate),
    ) &&
    optional(
      'generation_created_at',
      (candidate) =>
        typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0,
    ) &&
    optional(
      'segment_id',
      (candidate) =>
        typeof candidate === 'string' && candidate.length > 0 && candidate.length <= 128,
    ) &&
    optional('duration_ms', nonNegative) &&
    optional('bytes', nonNegativeInteger) &&
    optional('bytes_sent', nonNegativeInteger) &&
    optional('packets_sent', nonNegativeInteger) &&
    optional('pending', nonNegativeInteger) &&
    optional('engine_initiated', (candidate) => typeof candidate === 'boolean') &&
    optional('bridge_callback_initiated', (candidate) => typeof candidate === 'boolean') &&
    optional('native_already_stopping', (candidate) => typeof candidate === 'boolean') &&
    optional(
      'error_code',
      (candidate) => typeof candidate === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(candidate),
    ) &&
    optional(
      'failure_scope',
      (candidate) => candidate === 'turn' || candidate === 'session' || candidate === 'unscoped',
    ) &&
    optional(
      'failure_phase',
      (candidate) =>
        candidate === 'bridge' ||
        candidate === 'cleanup' ||
        candidate === 'media' ||
        candidate === 'native' ||
        candidate === 'room' ||
        candidate === 'session' ||
        candidate === 'transcription',
    ) &&
    optional(
      'session_state',
      (candidate) =>
        candidate === 'off' ||
        candidate === 'starting' ||
        candidate === 'ready' ||
        candidate === 'closing' ||
        candidate === 'closed' ||
        candidate === 'failed',
    ) &&
    optional(
      'notice_decision',
      (candidate) =>
        candidate === 'ignored_cancel' ||
        candidate === 'shown_keep_session' ||
        candidate === 'shown_close_session' ||
        candidate === 'shown_no_session' ||
        candidate === 'suppressed_duplicate',
    ) &&
    optional('playback_allowed', (candidate) => typeof candidate === 'boolean') &&
    optional('audio_paused', (candidate) => typeof candidate === 'boolean') &&
    optional('audio_muted', (candidate) => typeof candidate === 'boolean') &&
    optional(
      'audio_volume',
      (candidate) => typeof candidate === 'number' && candidate >= 0 && candidate <= 1,
    ) &&
    optional('audio_current_time', nonNegative) &&
    optional(
      'audio_ready_state',
      (candidate) =>
        typeof candidate === 'number' &&
        Number.isSafeInteger(candidate) &&
        candidate >= 0 &&
        candidate <= 4,
    ) &&
    optional('sample_interval_ms', nonNegative) &&
    optional('sample_rms', nonNegative) &&
    optional('sample_peak', nonNegative) &&
    optional(
      'input_output_envelope_correlation',
      (candidate) =>
        typeof candidate === 'number' &&
        Number.isFinite(candidate) &&
        candidate >= -1 &&
        candidate <= 1,
    ) &&
    optional(
      'input_output_lag_ms',
      (candidate) => typeof candidate === 'number' && Number.isFinite(candidate),
    )
  );
}

function isFailureState(value: unknown): value is FailureState {
  return (
    isRecord(value) &&
    (value.disposition === 'blocked' || value.disposition === 'deferred') &&
    (value.status === undefined ||
      (typeof value.status === 'number' && Number.isInteger(value.status))) &&
    (value.error_code === undefined ||
      (typeof value.error_code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value.error_code)))
  );
}

function restoreEvents(events: unknown) {
  if (!Array.isArray(events) || !events.every(isQueuedEntry)) {
    throw new Error('VOICE_JOURNAL_STORAGE_INVALID');
  }
  for (const entry of events) {
    const queue = pending.get(entry.voice_session_id) ?? [];
    queue.push(entry);
    pending.set(entry.voice_session_id, queue);
  }
}

try {
  const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
  if (Array.isArray(saved)) {
    // Migrate the v1 flat event list on the next checkpoint without dropping entries.
    restoreEvents(saved);
  } else if (isRecord(saved) && saved.version === 2 && Array.isArray(saved.events)) {
    restoreEvents(saved.events);
    if (!isRecord(saved.failures)) throw new Error('VOICE_JOURNAL_STORAGE_INVALID');
    for (const [sessionId, failure] of Object.entries(saved.failures)) {
      if (!isFailureState(failure)) throw new Error('VOICE_JOURNAL_STORAGE_INVALID');
      failures.set(sessionId, failure);
    }
  } else {
    throw new Error('VOICE_JOURNAL_STORAGE_INVALID');
  }
} catch {
  restoreFailed = true;
  console.error('[NaturalVoice] VOICE_JOURNAL_RESTORE_FAILED');
}

function checkpoint() {
  try {
    const stored: StoredJournal = {
      version: 2,
      events: [...pending.values()].flat(),
      failures: Object.fromEntries(failures),
    };
    sessionStorage.setItem(storageKey, JSON.stringify(stored));
  } catch {
    console.error('[NaturalVoice] VOICE_JOURNAL_CHECKPOINT_FAILED');
  }
}

function checkpointNow() {
  checkpointGeneration += 1;
  checkpointScheduled = false;
  checkpoint();
}

function scheduleCheckpoint() {
  if (checkpointScheduled) return;
  checkpointScheduled = true;
  const generation = checkpointGeneration;
  queueMicrotask(() => {
    if (generation !== checkpointGeneration) return;
    checkpointScheduled = false;
    checkpoint();
  });
}

function getHttpFailure(error: unknown): Pick<FailureState, 'status' | 'error_code'> {
  if (!isRecord(error) || !isRecord(error.response)) return {};
  const response = error.response;
  const status = typeof response.status === 'number' ? response.status : undefined;
  const data = isRecord(response.data) ? response.data : undefined;
  const code = data?.error_code;
  const error_code =
    typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : undefined;
  return { ...(status === undefined ? {} : { status }), ...(error_code ? { error_code } : {}) };
}

/** Diagnostics only: no speech gating, retry timers, intervals or transcript storage. */
export function persistVoiceEvent(entry: Entry) {
  if (restoreFailed) {
    console.error('[NaturalVoice] VOICE_JOURNAL_WRITE_BLOCKED_STORAGE_UNREADABLE');
    return;
  }

  const queue = pending.get(entry.voice_session_id) ?? [];
  if (queue.length >= 2048) {
    console.error('[NaturalVoice] VOICE_JOURNAL_QUEUE_FULL', entry.voice_session_id);
    return;
  }
  queue.push({ ...entry, event_id: crypto.randomUUID() });
  pending.set(entry.voice_session_id, queue);
  // Let the current speech/bridge callback finish before synchronous storage I/O.
  // The checkpoint microtask is queued before the drain microtask, so successful
  // browser storage captures the event before a network write can fail.
  scheduleCheckpoint();
  scheduleDrain(entry.voice_session_id);
}

function scheduleDrain(sessionId: string) {
  if (
    activeSessions.has(sessionId) ||
    attemptedThisPage.has(sessionId) ||
    failures.get(sessionId)?.disposition === 'blocked' ||
    !pending.get(sessionId)?.length
  )
    return drains.get(sessionId);

  activeSessions.add(sessionId);
  attemptedThisPage.add(sessionId);
  const operation = Promise.resolve().then(() => drain(sessionId));
  drains.set(sessionId, operation);
  void operation.then(
    () => {
      activeSessions.delete(sessionId);
      if (drains.get(sessionId) === operation) drains.delete(sessionId);
    },
    () => {
      activeSessions.delete(sessionId);
      if (drains.get(sessionId) === operation) drains.delete(sessionId);
    },
  );
  return operation;
}

/** Drain queued session events before admission close claims its row. */
export async function flushVoiceEvents(sessionId: string): Promise<void> {
  if (pending.get(sessionId)?.length) checkpointNow();
  const inFlight = drains.get(sessionId);
  if (inFlight) await inFlight;
  if (!pending.get(sessionId)?.length) return;
  if (failures.get(sessionId)?.disposition === 'blocked') {
    throw new Error('VOICE_JOURNAL_FLUSH_INCOMPLETE');
  }

  // A close-time flush may make one fresh attempt for events queued after an earlier
  // successful drain or deferred write; a failed retry remains queued and is not looped.
  attemptedThisPage.delete(sessionId);
  const scheduled = scheduleDrain(sessionId) ?? drains.get(sessionId);
  if (scheduled) await scheduled;
  if (pending.get(sessionId)?.length) {
    throw new Error('VOICE_JOURNAL_FLUSH_INCOMPLETE');
  }
}

async function drain(sessionId: string) {
  const queue = pending.get(sessionId);
  if (!queue) {
    activeSessions.delete(sessionId);
    return;
  }

  let drained = false;
  try {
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
        failures.delete(sessionId);
        if (!queue.length) pending.delete(sessionId);
        checkpoint();
      } catch (error) {
        const httpFailure = getHttpFailure(error);
        const retryableStatus =
          httpFailure.status === 408 ||
          httpFailure.status === 429 ||
          (httpFailure.status !== undefined && httpFailure.status >= 500) ||
          (httpFailure.status === 409 &&
            httpFailure.error_code === 'VOICE_ADMISSION_CLOSE_IN_PROGRESS');
        const disposition =
          httpFailure.status === undefined || retryableStatus ? 'deferred' : 'blocked';
        const failure: FailureState = { disposition, ...httpFailure };
        failures.set(sessionId, failure);
        checkpoint();
        console.error(
          disposition === 'blocked'
            ? '[NaturalVoice] VOICE_JOURNAL_WRITE_BLOCKED'
            : '[NaturalVoice] VOICE_JOURNAL_WRITE_DEFERRED',
          sessionId,
          httpFailure.status,
          httpFailure.error_code,
        );
        break;
      }
    }
    drained = queue.length === 0;
  } finally {
    activeSessions.delete(sessionId);
    if (drained) attemptedThisPage.delete(sessionId);
  }
}
