import { z } from 'zod';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { appendFile, mkdir } from 'node:fs/promises';
import type { AuthContext } from '../leaf/foundation/types';

export interface VoiceJournalEvent {
  event_id: string;
  event: string;
  timestamp: string;
  elapsed_ms: number;
  request_id?: string;
  response_message_id?: string;
  generation_created_at?: number;
  segment_id?: string;
  duration_ms?: number;
  bytes?: number;
  /** UTF-8 length only; the source text is not logged. */
  input_text_bytes?: number;
  input_context_bytes?: number;
  input_item_count?: number;
  input_message_id?: string;
  /** Observed outbound microphone RTP counters, not PCM or Engine receipt. */
  bytes_sent?: number;
  packets_sent?: number;
  pending?: number;
  /** Legacy callback label; does not establish a wire turn.cancel or its cause. */
  engine_initiated?: boolean;
  /** SDK onCancel callback, including remote rejection and SDK disposal. */
  bridge_callback_initiated?: boolean;
  native_already_stopping?: boolean;
  error_code?: string;
  failure_phase?: 'bridge' | 'cleanup' | 'media' | 'native' | 'room' | 'session' | 'transcription';
  failure_scope?: 'turn' | 'session' | 'unscoped';
  session_state?: 'off' | 'starting' | 'ready' | 'closing' | 'closed' | 'failed';
  notice_decision?:
    | 'ignored_cancel'
    | 'shown_keep_session'
    | 'shown_close_session'
    | 'shown_no_session'
    | 'suppressed_duplicate';
  playback_allowed?: boolean;
  audio_paused?: boolean;
  audio_muted?: boolean;
  audio_volume?: number;
  audio_current_time?: number;
  audio_ready_state?: number;
  sample_interval_ms?: number;
  net_packets_received?: number;
  net_packets_lost?: number;
  net_jitter_ms?: number;
  net_rtt_ms?: number;
  net_jitter_buffer_delay_ms?: number;
  net_jitter_buffer_emitted?: number;
  /** Numeric Web Audio analyser level; raw PCM is never journaled. */
  sample_rms?: number;
  sample_peak?: number;
  /** Mic vs decoded playback RMS envelope correlation; diagnostic clue, not acoustic proof. */
  input_output_envelope_correlation?: number;
  /** Positive means the mic envelope lags decoded playback. */
  input_output_lag_ms?: number;
}

export const voiceJournalEvent: z.ZodType<VoiceJournalEvent> = z
  .object({
    event_id: z.string().uuid(),
    event: z.string().regex(/^[a-z][a-z0-9_.]{0,79}$/),
    timestamp: z.string().datetime(),
    elapsed_ms: z.number().finite().nonnegative(),
    request_id: z.string().uuid().optional(),
    response_message_id: z.string().uuid().optional(),
    generation_created_at: z.number().int().positive().optional(),
    segment_id: z.string().min(1).max(128).optional(),
    duration_ms: z.number().finite().nonnegative().optional(),
    bytes: z.number().int().nonnegative().optional(),
    input_text_bytes: z.number().int().min(0).max(100000).optional(),
    input_context_bytes: z.number().int().min(0).max(8192).optional(),
    input_item_count: z.number().int().min(1).max(16).optional(),
    input_message_id: z.string().uuid().optional(),
    bytes_sent: z.number().int().nonnegative().safe().optional(),
    packets_sent: z.number().int().nonnegative().safe().optional(),
    pending: z.number().int().nonnegative().optional(),
    engine_initiated: z.boolean().optional(),
    bridge_callback_initiated: z.boolean().optional(),
    native_already_stopping: z.boolean().optional(),
    error_code: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
      .optional(),
    failure_phase: z
      .enum(['bridge', 'cleanup', 'media', 'native', 'room', 'session', 'transcription'])
      .optional(),
    failure_scope: z.enum(['turn', 'session', 'unscoped']).optional(),
    session_state: z.enum(['off', 'starting', 'ready', 'closing', 'closed', 'failed']).optional(),
    notice_decision: z
      .enum([
        'ignored_cancel',
        'shown_keep_session',
        'shown_close_session',
        'shown_no_session',
        'suppressed_duplicate',
      ])
      .optional(),
    playback_allowed: z.boolean().optional(),
    audio_paused: z.boolean().optional(),
    audio_muted: z.boolean().optional(),
    audio_volume: z.number().min(0).max(1).optional(),
    audio_current_time: z.number().finite().nonnegative().optional(),
    audio_ready_state: z.number().int().min(0).max(4).optional(),
    sample_interval_ms: z.number().finite().nonnegative().optional(),
    net_packets_received: z.number().int().nonnegative().safe().optional(),
    net_packets_lost: z.number().int().safe().optional(),
    net_jitter_ms: z.number().finite().nonnegative().optional(),
    net_rtt_ms: z.number().finite().nonnegative().optional(),
    net_jitter_buffer_delay_ms: z.number().finite().nonnegative().optional(),
    net_jitter_buffer_emitted: z.number().int().nonnegative().safe().optional(),
    sample_rms: z.number().finite().nonnegative().optional(),
    sample_peak: z.number().finite().nonnegative().optional(),
    input_output_envelope_correlation: z.number().finite().min(-1).max(1).optional(),
    input_output_lag_ms: z.number().finite().optional(),
  })
  .strict();

export const voiceJournalBatch: z.ZodType<{
  conversation_id: string;
  events: VoiceJournalEvent[];
}> = z
  .object({
    conversation_id: z.string().uuid(),
    events: z.array(voiceJournalEvent).min(1).max(32),
  })
  .strict();

export interface SavedVoiceEvent {
  received_at: string;
  voice_session_id: string;
  conversation_id: string;
  event: VoiceJournalEvent;
}

export interface VoiceJournal {
  append(
    owner: AuthContext,
    sessionId: string,
    conversationId: string,
    events: VoiceJournalEvent[],
  ): Promise<void>;
  read(owner: AuthContext, sessionId: string, offset: number): Promise<SavedVoiceEvent[]>;
}

const savedEvent = z
  .object({
    received_at: z.string().datetime(),
    voice_session_id: z.string().uuid(),
    conversation_id: z.string().uuid(),
    event: voiceJournalEvent,
  })
  .strict();

/** Uses the existing persistent application log mount; never stores transcripts or audio. */
export function createVoiceJournal(
  root: string = resolve(process.cwd(), 'logs', 'voice'),
): VoiceJournal {
  const path = (owner: AuthContext, sessionId: string) =>
    join(
      root,
      `${createHash('sha256')
        .update(JSON.stringify([owner.tenantId, owner.riverUserId, sessionId]))
        .digest('hex')}.jsonl`,
    );
  return {
    async append(
      owner: AuthContext,
      sessionId: string,
      conversationId: string,
      events: VoiceJournalEvent[],
    ) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const received_at = new Date().toISOString();
      const lines =
        events
          .map((event) =>
            JSON.stringify({
              received_at,
              voice_session_id: sessionId,
              conversation_id: conversationId,
              event,
            }),
          )
          .join('\n') + '\n';
      await appendFile(path(owner, sessionId), lines, {
        encoding: 'utf8',
        mode: 0o600,
        flush: true,
      });
    },
    async read(owner: AuthContext, sessionId: string, offset: number) {
      const input = createReadStream(path(owner, sessionId), { encoding: 'utf8' });
      const reader = createInterface({ input, crlfDelay: Infinity });
      const events: z.infer<typeof savedEvent>[] = [];
      let index = 0;
      try {
        for await (const line of reader) {
          if (index++ < offset) continue;
          events.push(savedEvent.parse(JSON.parse(line)));
          if (events.length === 500) break;
        }
      } finally {
        reader.close();
        input.destroy();
      }
      return events;
    },
  };
}
