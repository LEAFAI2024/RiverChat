import type { TurnRequest, VoiceTextBridge } from '@leaf/voice-text-bridge';
import { voiceFailureDetails } from './diagnostics';
import { persistVoiceEvent } from './journal';
import type { VoiceJournalEvent } from '../../../packages/api/src/voice/journal';

type Bridge = Pick<VoiceTextBridge, 'accept' | 'delta' | 'complete' | 'fail' | 'reject'>;
type Entry = {
  event: string;
  timestamp: string;
  elapsed_ms: number;
  pending: number;
  bytes?: number;
  duration_ms?: number;
};

/** SDK 0.1.7 send completion includes its Engine ACK, never audible playback. */
export function createVoiceTrace(request: TurnRequest, transport: Bridge) {
  const start = performance.now();
  const entries: Entry[] = [];
  let discarded = 0;
  let pending = 0;
  let deltaCount = 0;
  let deltaBytes = 0;
  let sendTotal = 0;
  let sendMax = 0;
  let generationRef: string | undefined;
  let finished = false;
  const identity = {
    voice_session_id: request.voice_session_id,
    request_id: request.request_id,
    conversation_id: request.platform_context_ref,
  };
  const mark = (
    event: string,
    fields: Partial<
      Pick<
        VoiceJournalEvent,
        | 'bytes'
        | 'duration_ms'
        | 'response_message_id'
        | 'generation_created_at'
        | 'bridge_callback_initiated'
        | 'native_already_stopping'
        | 'error_code'
      >
    > = {},
  ) => {
    const entry = {
      event,
      timestamp: new Date().toISOString(),
      elapsed_ms: performance.now() - start,
      pending,
      ...fields,
    };
    // Emit each timing immediately; the bounded summary is not the full log.
    console.info('[NaturalVoice] Event', JSON.stringify({ ...identity, ...entry }));
    persistVoiceEvent({ ...identity, ...entry });
    if (finished) return;
    if (entries.length === 64) {
      entries.shift();
      discarded++;
    }
    entries.push(entry);
  };
  const finish = (terminal: string, error?: unknown) => {
    if (finished) return;
    mark(
      terminal,
      error === undefined
        ? {}
        : {
            error_code: voiceFailureDetails('native', error).error_code,
          },
    );
    finished = true;
    console.info(
      '[NaturalVoice] Turn trace',
      JSON.stringify({
        ...identity,
        ...(generationRef ? { generation_ref: generationRef } : {}),
        terminal,
        ...(error === undefined ? {} : voiceFailureDetails('native', error)),
        delta_count: deltaCount,
        delta_bytes: deltaBytes,
        send_total_ms: sendTotal,
        send_max_ms: sendMax,
        discarded_events: discarded,
        events: entries,
      }),
    );
    entries.length = 0;
  };
  const send = async (event: string, operation: () => Promise<void>, bytes?: number) => {
    const began = performance.now();
    pending++;
    mark(`${event}.send_start`, bytes === undefined ? {} : { bytes });
    try {
      await operation();
      const duration = performance.now() - began;
      sendTotal += duration;
      sendMax = Math.max(sendMax, duration);
      pending--;
      mark(`${event}.send_complete`, { duration_ms: duration });
    } catch (error) {
      pending--;
      mark(`${event}.send_failed`, { duration_ms: performance.now() - began });
      finish('send_failed', error);
      throw error;
    }
  };
  const bridge: Bridge = {
    accept: (id, ref) => {
      generationRef = ref;
      return send('turn.accepted', () => transport.accept(id, ref));
    },
    delta: (id, text) => {
      const bytes = new TextEncoder().encode(text).length;
      deltaCount++;
      deltaBytes += bytes;
      return send('answer.delta', () => transport.delta(id, text), bytes);
    },
    complete: async (id) => {
      await send('answer.completed', () => transport.complete(id));
      finish('answer.completed');
    },
    fail: async (id, code) => {
      await send('answer.failed', () => transport.fail(id, code));
      finish('answer.failed');
    },
    reject: async (id, code) => {
      await send('turn.rejected', () => transport.reject(id, code));
      finish('turn.rejected');
    },
  };
  mark('turn.request_received');
  console.info('[NaturalVoice] Turn received', JSON.stringify({ ...identity, ...entries[0] }));
  return { bridge, mark, finish };
}
