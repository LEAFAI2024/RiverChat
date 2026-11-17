/** Text only: the caller owns the Room, microphone and audio playback. */
import type { Room, TextStreamReader } from 'livekit-client';

import { isVoiceInputContext } from './input.js';
import type { VoiceInputContext } from './input.js';
export { isVoiceInputContext } from './input.js';
export type { VoiceInputContext } from './input.js';

export type TurnRequest = {
  contract_version: '1';
  type: 'turn.request';
  voice_session_id: string;
  request_id: string;
  platform_context_ref: string;
  text: string;
  input_context?: VoiceInputContext;
};
export class VoiceTurnError extends Error {
  readonly scope = 'turn';
  constructor(
    message: string,
    readonly requestId: string,
    readonly generationRef?: string,
  ) {
    super(message);
    this.name = 'VoiceTurnError';
  }
}
export type Hooks = {
  onReady: () => void;
  onTurn: (request: TurnRequest) => Promise<void>;
  onCancel: (requestId: string, generationRef?: string) => Promise<void>;
  onError: (error: Error) => void;
};
type Turn = {
  generationRef?: string;
  acceptanceAcknowledged: boolean;
  nextSeq: number;
  busy: boolean;
};
type Record = {
  turn: Turn;
  sent: Set<string>;
  terminal?: 'rejected' | 'completed' | 'failed' | 'cancelled';
  errorCode?: string;
};
const topic = 'leaf.voice.v1';
const bytes = (text: string) => new TextEncoder().encode(text).length;
const results: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['turn.accepted', new Set(['ACCEPTED', 'DUPLICATE_ACCEPTANCE'])],
  ['answer.delta', new Set(['DELTA_ACCEPTED', 'DUPLICATE_DELTA'])],
  ['answer.completed', new Set(['COMPLETED'])],
  ['turn.rejected', new Set(['TURN_REJECTED'])],
  ['answer.failed', new Set(['ANSWER_FAILED'])],
  ['answer.cancelled', new Set(['ANSWER_CANCELLED'])],
]);

export class VoiceTextBridge {
  private agentIdentity?: string;
  private disposed = false;
  private ready = false;
  private turns = new Map<string, Turn>();
  private records = new Map<string, Record>();
  private reads = new Set<AbortController>();
  private sending?: {
    id: string;
    type: string;
    acknowledge: () => void;
    reject: (error: Error) => void;
    done: Promise<void>;
    finish: () => void;
  };

  getAgentIdentity(): string | undefined {
    return this.ready && !this.disposed ? this.agentIdentity : undefined;
  }

  constructor(
    private readonly room: Room,
    private readonly sessionId: string,
    private readonly contextRef: string,
    private readonly hooks: Hooks,
    private readonly ackTimeoutMs: number,
  ) {
    if (!sessionId || !contextRef) throw new Error('Missing session/context binding');
    if (!Number.isSafeInteger(ackTimeoutMs) || ackTimeoutMs < 1 || ackTimeoutMs > 30000)
      throw new Error('VOICE_ACK_TIMEOUT_INVALID');
    room.registerTextStreamHandler(topic, (reader, sender) => {
      void this.receive(reader, sender.identity).catch((error: unknown) => {
        if (error instanceof VoiceTurnError) {
          hooks.onError(error);
          return;
        }
        void this.stopAfterFailure(error);
      });
    });
  }

  private async stopAfterFailure(error: unknown): Promise<void> {
    const failure = error instanceof Error ? error : new Error('VOICE_TRANSPORT_FAILED');
    try {
      await this.dispose();
    } catch (cleanupError) {
      this.hooks.onError(
        new AggregateError([failure, cleanupError], 'VOICE_TRANSPORT_AND_CLEANUP_FAILED'),
      );
      return;
    }
    this.hooks.onError(failure);
  }

  private async receive(reader: TextStreamReader, sender: string): Promise<void> {
    const controller = new AbortController();
    if (this.disposed || this.reads.size >= 8) {
      await reader.readAll({ signal: AbortSignal.abort() });
      throw new Error('VOICE_TRANSPORT_CLOSED_OR_OVERLOADED');
    }
    this.reads.add(controller);
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const participant = this.room.remoteParticipants.get(sender);
      if (!participant?.isAgent || (this.agentIdentity && this.agentIdentity !== sender)) {
        controller.abort();
        try {
          await reader.readAll({ signal: controller.signal });
        } catch (cause) {
          throw new Error('UNAUTHORIZED_VOICE_SENDER', { cause });
        }
        throw new Error('UNAUTHORIZED_VOICE_SENDER');
      }
      let text = '';
      for await (const chunk of reader.withAbortSignal(controller.signal)) {
        text += chunk;
        if (bytes(text) > 16384) throw new Error('VOICE_EVENT_TOO_LARGE');
      }
      if (this.disposed) return;
      const event = JSON.parse(text) as { [key: string]: unknown };
      if (event === null || typeof event !== 'object' || Array.isArray(event))
        throw new Error('INVALID_VOICE_EVENT');
      if (event.contract_version !== '1' || event.voice_session_id !== this.sessionId)
        throw new Error('INVALID_VOICE_EVENT_BINDING');
      if (event.type === 'session.ready') {
        this.agentIdentity = sender;
        if (!this.ready) {
          this.ready = true;
          this.hooks.onReady();
        }
        return;
      }
      if (!this.ready || typeof event.request_id !== 'string' || !event.request_id.trim())
        throw new Error('VOICE_SESSION_NOT_READY');
      const id = event.request_id;
      if (event.type === 'turn.request') {
        if (
          event.platform_context_ref !== this.contextRef ||
          typeof event.text !== 'string' ||
          !event.text.trim() ||
          (event.input_context !== undefined &&
            !isVoiceInputContext(event.input_context, event.text))
        )
          throw new Error('INVALID_VOICE_TURN');
        if (this.records.has(id)) return;
        if (this.records.size >= 1024) throw new Error('VOICE_TURN_RECORD_LIMIT');
        const turn = { nextSeq: 1, busy: false, acceptanceAcknowledged: false };
        this.records.set(id, { turn, sent: new Set() });
        if (this.turns.size > 0) {
          await this.terminal(id, turn, 'turn.rejected', 'rejected', {
            error_code: 'PLATFORM_UNAVAILABLE',
          });
          throw new VoiceTurnError('VOICE_TURN_BUSY', id);
        }
        this.turns.set(id, turn);
        await this.hooks.onTurn(event as TurnRequest);
      } else if (event.type === 'turn.cancel') {
        const record = this.records.get(id);
        const generation = event.generation_ref;
        if (generation !== undefined && typeof generation !== 'string')
          throw new Error('INVALID_GENERATION_REF');
        if (!record) throw new Error('UNKNOWN_VOICE_CANCELLATION');
        if (generation !== undefined && generation !== record.turn.generationRef)
          throw new Error('CANCEL_GENERATION_MISMATCH');
        if (record.terminal) return;
        // generationRef is our offer, not evidence that Engine accepted it.
        // Only the explicit acceptance ACK closes the pre-accept cancel window.
        if (generation === undefined && record.turn.acceptanceAcknowledged)
          throw new Error('CANCEL_GENERATION_MISMATCH');
        // Fence the exact old turn before awaiting native cancellation.
        record.terminal = 'cancelled';
        this.turns.delete(id);
        if (this.sending?.id === id)
          this.sending.reject(new VoiceTurnError('VOICE_TURN_CANCELLED', id, generation));
        await this.hooks.onCancel(id, generation);
      } else if (event.type === 'event.result') {
        const record = this.records.get(id);
        const eventType = event.event_type;
        const result = event.result;
        if (
          !record ||
          typeof eventType !== 'string' ||
          typeof result !== 'string' ||
          !record.sent.has(eventType)
        )
          throw new Error('INVALID_EVENT_RESULT');
        if (result === 'STALE_TURN_REJECTED' || result === 'TERMINAL_TURN_REJECTED') {
          if (record.terminal) {
            if (this.sending?.id === id && this.sending.type === eventType)
              this.sending.reject(new VoiceTurnError(result, id, record.turn.generationRef));
            return;
          }
          record.terminal = 'failed';
          record.errorCode = result;
          this.turns.delete(id);
          if (this.sending?.id === id)
            this.sending.reject(new VoiceTurnError(result, id, record.turn.generationRef));
          await this.hooks.onCancel(id, record.turn.generationRef);
          throw new VoiceTurnError(result, id, record.turn.generationRef);
        }
        if (!results.get(eventType)?.has(result)) throw new Error('INVALID_EVENT_RESULT');
        if (eventType === 'turn.accepted') record.turn.acceptanceAcknowledged = true;
        if (this.sending?.id === id && this.sending.type === eventType) this.sending.acknowledge();
        // These ACKs confirm our outbound operations; they are not session faults.
      } else throw new Error('UNSUPPORTED_VOICE_EVENT');
    } finally {
      clearTimeout(timer);
      controller.abort();
      this.reads.delete(controller);
    }
  }

  private async send(type: string, id: string, fields: { [key: string]: unknown }): Promise<void> {
    // The existing Engine ACK is the only remote consumption feedback. One event
    // at a time; a missing ACK fails the session instead of holding the send slot.
    while (this.sending) await this.sending.done;
    if (this.disposed || !this.ready || !this.agentIdentity)
      throw new Error('VOICE_SESSION_NOT_READY');
    const record = this.records.get(id);
    if (!record) throw new Error('UNKNOWN_VOICE_REQUEST');
    if (record.terminal === 'cancelled' && type !== 'answer.cancelled')
      throw new VoiceTurnError('VOICE_TURN_CANCELLED', id, record.turn.generationRef);
    const event = JSON.stringify({
      contract_version: '1',
      type,
      voice_session_id: this.sessionId,
      request_id: id,
      ...fields,
    });
    if (bytes(event) > 4096) throw new Error('VOICE_EVENT_TOO_LARGE');
    let acknowledge!: () => void;
    let reject!: (error: Error) => void;
    const ack = new Promise<void>((resolve, decline) => {
      acknowledge = resolve;
      reject = decline;
    });
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sending = { id, type, acknowledge, reject, done, finish };
    this.sending = sending;
    record.sent.add(type); // Register before send: the ACK can arrive inline.
    let acknowledgementTimedOut = false;
    const timer = setTimeout(() => {
      acknowledgementTimedOut = true;
      reject(new Error('VOICE_ACK_TIMEOUT'));
    }, this.ackTimeoutMs);
    try {
      await Promise.all([
        this.room.localParticipant.sendText(event, {
          topic,
          destinationIdentities: [this.agentIdentity],
        }),
        ack,
      ]);
    } catch (error) {
      if (acknowledgementTimedOut) void this.stopAfterFailure(error);
      throw error;
    } finally {
      clearTimeout(timer);
      if (this.sending === sending) this.sending = undefined;
      finish();
    }
  }

  async accept(id: string, generationRef: string): Promise<void> {
    const turn = this.turns.get(id);
    if (
      !turn ||
      turn.generationRef ||
      !generationRef.trim() ||
      generationRef !== generationRef.trim() ||
      generationRef.length > 128
    )
      throw new Error('INVALID_OR_DUPLICATE_ACCEPTANCE');
    turn.generationRef = generationRef;
    await this.send('turn.accepted', id, { generation_ref: generationRef });
    if (this.disposed) throw new Error('VOICE_SESSION_NOT_READY');
    if (this.turns.get(id) !== turn)
      throw new VoiceTurnError('VOICE_TURN_CANCELLED', id, generationRef);
  }

  async delta(id: string, text: string): Promise<void> {
    const turn = this.turns.get(id);
    if (!turn?.generationRef || turn.busy || !text || bytes(text) > 1024)
      throw new Error('INVALID_ANSWER_DELTA');
    turn.busy = true;
    try {
      await this.send('answer.delta', id, {
        generation_ref: turn.generationRef,
        seq: turn.nextSeq,
        text,
      });
      if (this.turns.get(id) !== turn)
        throw new VoiceTurnError('VOICE_TURN_CANCELLED', id, turn.generationRef);
      turn.nextSeq++;
    } finally {
      turn.busy = false;
    }
  }

  private async terminal(
    id: string,
    turn: Turn,
    type: string,
    state: NonNullable<Record['terminal']>,
    fields: { [key: string]: unknown },
  ): Promise<void> {
    const record = this.records.get(id)!;
    record.terminal = state;
    record.errorCode = typeof fields.error_code === 'string' ? fields.error_code : undefined;
    // Engine may ACK and request the next turn before sendText resolves. The
    // terminal ledger remains for correlation, but it no longer owns admission.
    if (this.turns.get(id) === turn) this.turns.delete(id);
    await this.send(type, id, fields);
  }

  async reject(id: string, errorCode: string): Promise<void> {
    const turn = this.turns.get(id);
    if (!turn || turn.generationRef || !errorCode) throw new Error('INVALID_TURN_REJECTION');
    await this.terminal(id, turn, 'turn.rejected', 'rejected', { error_code: errorCode });
  }

  async complete(id: string): Promise<void> {
    const turn = this.turns.get(id);
    if (!turn?.generationRef || turn.busy || turn.nextSeq === 1)
      throw new Error('INCOMPLETE_ANSWER');
    await this.terminal(id, turn, 'answer.completed', 'completed', {
      generation_ref: turn.generationRef,
      last_seq: turn.nextSeq - 1,
    });
  }

  async fail(id: string, errorCode: string): Promise<void> {
    const turn = this.turns.get(id);
    if (!turn?.generationRef || turn.busy || !errorCode) throw new Error('INVALID_ANSWER_FAILURE');
    await this.terminal(id, turn, 'answer.failed', 'failed', {
      generation_ref: turn.generationRef,
      error_code: errorCode,
    });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    this.agentIdentity = undefined;
    this.sending?.reject(new Error('VOICE_SESSION_NOT_READY'));
    this.room.unregisterTextStreamHandler(topic);
    for (const controller of this.reads) controller.abort();
    const pending = [...this.turns];
    this.turns.clear();
    this.records.clear();
    await Promise.all(pending.map(([id, turn]) => this.hooks.onCancel(id, turn.generationRef)));
  }
}
