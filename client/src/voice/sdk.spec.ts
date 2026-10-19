import { Room } from 'livekit-client';
import { VoiceTextBridge, VoiceTurnError } from '@leaf/voice-text-bridge';
import type { RemoteParticipant, TextStreamHandler, TextStreamReader } from 'livekit-client';
import { createVoiceTurn } from './turn';

const generation = {
  conversationId: 'conversation',
  generationCreatedAt: 1234,
  responseMessageId: 'response',
  partIndex: 0,
};

/** Real SDK; only incoming network reader, remote peer and outgoing sendText are controlled. */
async function setup(
  cancelBeforeAcceptance = false,
  rejectFirst = 0,
  inlineRejectionAck = false,
  autoAck = true,
  ackTimeoutMs = 30000,
) {
  const room = new Room();
  let handler!: TextStreamHandler;
  jest.spyOn(room, 'registerTextStreamHandler').mockImplementation((_topic, callback) => {
    handler = callback;
  });
  jest
    .spyOn(room.remoteParticipants, 'get')
    .mockReturnValue({ isAgent: true } as RemoteParticipant);
  const sent: string[] = [];
  const delivered: string[] = [];
  const deltaTexts: string[] = [];
  let deferredType = '';
  let rejectedType = '';
  let finish!: () => void;
  let began!: () => void;
  let started = Promise.resolve();
  jest.spyOn(room.localParticipant, 'sendText').mockImplementation(async (text) => {
    const outgoing = JSON.parse(text);
    sent.push(outgoing.type);
    if (outgoing.type === 'answer.delta') deltaTexts.push(outgoing.text);
    if (inlineRejectionAck && outgoing.type === 'turn.rejected') {
      await receive('event.result', outgoing.request_id, {
        event_type: outgoing.type,
        result: 'TURN_REJECTED',
      });
    }
    if (JSON.parse(text).type === rejectedType) throw new Error('NETWORK_SEND_REJECTED');
    if (JSON.parse(text).type === deferredType) {
      began();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    }
    delivered.push(outgoing.type);
    if (autoAck && !(inlineRejectionAck && outgoing.type === 'turn.rejected')) {
      const result: Record<string, string> = {
        'turn.accepted': 'ACCEPTED',
        'answer.delta': 'DELTA_ACCEPTED',
        'answer.completed': 'COMPLETED',
        'turn.rejected': 'TURN_REJECTED',
        'answer.failed': 'ANSWER_FAILED',
        'answer.cancelled': 'ANSWER_CANCELLED',
      };
      await receive('event.result', outgoing.request_id, {
        event_type: outgoing.type,
        result: result[outgoing.type],
      });
    }
    return {
      id: 'network-fixture',
      timestamp: 1,
      topic: 'leaf.voice.v1',
      mimeType: 'text/plain',
      encryptionType: 0,
    };
  });
  const cancelNative = jest.fn().mockResolvedValue(undefined);
  let turn: ReturnType<typeof createVoiceTurn> | undefined;
  let ready: Promise<string> | undefined;
  const errors: Error[] = [];
  let rejectionsRemaining = rejectFirst;
  const bridge = new VoiceTextBridge(
    room,
    'session',
    'context',
    {
      onReady: () => {},
      onTurn: async (request) => {
        if (rejectionsRemaining > 0) {
          rejectionsRemaining--;
          await bridge.reject(request.request_id, 'PLATFORM_UNAVAILABLE');
          return;
        }
        turn = createVoiceTurn({
          requestId: request.request_id,
          generationRef: 'ref',
          generation,
          bridge,
          cancelNative,
        });
        ready = turn.ready.then(
          () => 'ready',
          (error: Error) => error.message,
        );
        if (cancelBeforeAcceptance) await turn.cancel();
      },
      onCancel: async () => {
        if (turn) await turn.cancel(true);
      },
      onError: (error) => {
        errors.push(error);
      },
    },
    ackTimeoutMs,
  );
  const receive = async (
    type: string,
    requestId = 'request',
    fields: Record<string, unknown> = {},
  ) => {
    const event = JSON.stringify({
      contract_version: '1',
      type,
      voice_session_id: 'session',
      request_id: requestId,
      platform_context_ref: 'context',
      generation_ref: type === 'turn.cancel' ? 'ref' : undefined,
      text: 'hello',
      ...fields,
    });
    const networkReader = {
      info: {
        id: 'incoming',
        timestamp: 1,
        mimeType: 'text/plain',
        topic: 'leaf.voice.v1',
        encryptionType: 0,
      },
      async *[Symbol.asyncIterator]() {
        yield event;
      },
      withAbortSignal: () => networkReader,
      readAll: async () => event,
    };
    // Network fixture implements only the SDK-consumed public reader methods, not SDK internals.
    handler(networkReader as unknown as TextStreamReader, { identity: 'agent' });
    for (let index = 0; index < 12; index++) await Promise.resolve();
  };
  await receive('session.ready');
  return {
    bridge,
    receive,
    sent,
    delivered,
    deltaTexts,
    errors,
    cancelNative,
    defer: (type: string) => {
      deferredType = type;
      started = new Promise<void>((resolve) => {
        began = resolve;
      });
    },
    reject: (type: string) => {
      rejectedType = type;
    },
    started: () => started,
    finish: () => finish(),
    turn: () => {
      if (!turn) throw new Error('NO_TURN');
      return turn;
    },
    ready: () => {
      if (!ready) throw new Error('NO_READY');
      return ready;
    },
  };
}

describe('real VoiceTextBridge transport races without connect or microphone', () => {
  it('keeps record exhaustion a session failure rather than treating it as a busy turn', async () => {
    const test = await setup(false, 1024);
    for (let index = 0; index < 1024; index++) {
      await test.receive('turn.request', `rejected-${index}`);
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
    }
    expect(test.errors).toEqual([]);
    await test.receive('turn.request', 'overflow');
    for (let tick = 0; tick < 40; tick++) await Promise.resolve();
    expect(test.errors).toEqual([expect.objectContaining({ message: 'VOICE_TURN_RECORD_LIMIT' })]);
    expect(test.errors[0]).not.toBeInstanceOf(VoiceTurnError);
    expect(test.bridge.getAgentIdentity()).toBeUndefined();
    await test.bridge.dispose();
  });
  it('does not hide a transport failure while rejecting an overlapping request', async () => {
    const test = await setup();
    await test.receive('turn.request', 'old');
    await test.ready();
    test.reject('turn.rejected');
    await test.receive('turn.request', 'overlap');
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(test.errors).toEqual([expect.objectContaining({ message: 'NETWORK_SEND_REJECTED' })]);
    expect(test.bridge.getAgentIdentity()).toBeUndefined();
    await test.bridge.dispose();
  });
  it('rejects only an overlapping request and preserves the active turn and the next turn', async () => {
    const test = await setup();
    await test.receive('turn.request', 'old');
    await test.ready();
    const old = test.turn();
    await test.receive('turn.request', 'overlap');
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(test.errors).toEqual([
      expect.objectContaining({ message: 'VOICE_TURN_BUSY', scope: 'turn', requestId: 'overlap' }),
    ]);
    expect(test.turn()).toBe(old);
    expect(test.cancelNative).not.toHaveBeenCalled();
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await old.live(generation, 'old answer');
    await old.complete(generation, true);
    await test.receive('turn.request', 'next');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'next answer');
    await test.turn().complete(generation, true);
    expect(test.deltaTexts).toEqual(['old answer', 'next answer']);
    await test.bridge.dispose();
  });
  it('reports native cancellation failure without disposing the SDK or refusing the next turn', async () => {
    const test = await setup();
    await test.receive('turn.request', 'old');
    await test.ready();
    test.cancelNative.mockRejectedValueOnce(new Error('exact native abort failed'));
    await test.receive('turn.cancel', 'old');
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(test.errors).toEqual([
      expect.objectContaining({
        message: 'VOICE_NATIVE_CANCELLATION_FAILED',
        scope: 'turn',
        requestId: 'old',
      }),
    ]);
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.receive('turn.request', 'new');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'next answer');
    await test.turn().complete(generation, true);
    expect(test.deltaTexts).toEqual(['next answer']);
    await test.bridge.dispose();
  });
  it('a rejected terminal ACK fails only the old turn and permits the next in the same room', async () => {
    const test = await setup(false, 0, false, false);
    await test.receive('turn.request', 'old');
    await test.receive('event.result', 'old', { event_type: 'turn.accepted', result: 'ACCEPTED' });
    await test.ready();
    const live = test.turn().live(generation, 'old answer');
    for (let i = 0; i < 24; i++) await Promise.resolve();
    await test.receive('event.result', 'old', {
      event_type: 'answer.delta',
      result: 'DELTA_ACCEPTED',
    });
    await live;
    const completion = test
      .turn()
      .complete(generation, true)
      .catch((error) => error);
    for (let i = 0; i < 24; i++) await Promise.resolve();
    await test.receive('event.result', 'old', {
      event_type: 'answer.completed',
      result: 'TERMINAL_TURN_REJECTED',
    });
    expect(await completion).toMatchObject({
      message: 'TERMINAL_TURN_REJECTED',
      scope: 'turn',
      requestId: 'old',
    });
    expect(test.sent).not.toContain('answer.failed');
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.receive('turn.request', 'next');
    await test.receive('event.result', 'next', { event_type: 'turn.accepted', result: 'ACCEPTED' });
    expect(await test.ready()).toBe('ready');
    await test.bridge.dispose();
  });
  it('waits for remote acceptance and delta ACK, coalesces a burst, then completes in the same room', async () => {
    const test = await setup(false, 0, false, false);
    await test.receive('turn.request');
    let ready = false;
    void test.ready().then(() => {
      ready = true;
    });
    expect(ready).toBe(false);
    await test.receive('event.result', 'request', {
      event_type: 'turn.accepted',
      result: 'ACCEPTED',
    });
    expect(await test.ready()).toBe('ready');
    const first = test.turn().live(generation, 'a');
    for (let i = 0; i < 24; i++) await Promise.resolve();
    expect(test.deltaTexts).toEqual(['a']);
    const pending = [first];
    for (let n = 2; n <= 34; n++) pending.push(test.turn().live(generation, 'a'.repeat(n)));
    for (let i = 0; i < 24; i++) await Promise.resolve();
    expect(test.deltaTexts).toEqual(['a']);
    await test.receive('event.result', 'request', {
      event_type: 'answer.delta',
      result: 'DELTA_ACCEPTED',
    });
    for (let i = 0; i < 24; i++) await Promise.resolve();
    expect(test.deltaTexts).toEqual(['a', 'a'.repeat(33)]);
    await test.receive('event.result', 'request', {
      event_type: 'answer.delta',
      result: 'DELTA_ACCEPTED',
    });
    await Promise.all(pending);
    const completed = test.turn().complete(generation, true);
    for (let i = 0; i < 24; i++) await Promise.resolve();
    await test.receive('event.result', 'request', {
      event_type: 'answer.completed',
      result: 'COMPLETED',
    });
    await completed;
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    expect(test.errors).toEqual([]);
    await test.bridge.dispose();
  });
  it('disposal releases an outstanding remote ACK instead of hanging cleanup', async () => {
    const test = await setup(false, 0, false, false);
    await test.receive('turn.request');
    await test.bridge.dispose();
    expect(await test.ready()).toBe('VOICE_SESSION_NOT_READY');
    expect(test.bridge.getAgentIdentity()).toBeUndefined();
  });
  it('sends first text before completion and combines queued snapshots without losing text', async () => {
    const test = await setup();
    await test.receive('turn.request');
    expect(await test.ready()).toBe('ready');
    test.defer('answer.delta');
    const first = test.turn().live(generation, 'a');
    await test.started();
    expect(test.deltaTexts).toEqual(['a']);
    const pending = [first];
    for (let length = 2; length <= 34; length++) {
      pending.push(test.turn().live(generation, 'a'.repeat(length)));
    }
    test.defer('');
    test.finish();
    await Promise.all(pending);
    expect(test.deltaTexts).toEqual(['a', 'a'.repeat(33)]);
    expect(test.deltaTexts.join('')).toBe('a'.repeat(34));
    await test.turn().complete(generation, true);
    await test.receive('turn.request', 'next');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'next answer');
    await test.turn().complete(generation, true);
    expect(test.errors).toEqual([]);
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.bridge.dispose();
  });
  it('fails and disposes the session when an outbound Engine ACK never arrives', async () => {
    jest.useFakeTimers();
    try {
      const test = await setup(false, 0, false, false, 25);
      await test.receive('turn.request');
      expect(test.sent).toEqual(['turn.accepted']);

      jest.advanceTimersByTime(25);
      expect(await test.ready()).toBe('VOICE_ACK_TIMEOUT');
      expect(test.bridge.getAgentIdentity()).toBeUndefined();
      expect(test.errors.map((error) => error.message)).toContain('VOICE_ACK_TIMEOUT');
      await test.bridge.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
  it('pre-accept Engine cancellation omits generation while acceptance delivery is delayed; the next turn stays in the same room', async () => {
    const test = await setup();
    test.defer('turn.accepted');
    await test.receive('turn.request', 'old');
    await test.started();
    const oldReady = test.ready();
    const oldTurn = test.turn();
    expect(test.delivered).not.toContain('turn.accepted');
    await test.receive('turn.cancel', 'old', { generation_ref: undefined });
    test.defer('');
    await test.receive('turn.request', 'new');
    expect(await test.ready()).toBe('ready');
    await test.receive('event.result', 'new', { event_type: 'turn.accepted', result: 'ACCEPTED' });
    await test.turn().live(generation, 'next answer');
    test.finish();
    expect(await oldReady).toBe('VOICE_TURN_CANCELLED');
    await oldTurn.cancel(true);
    await test.turn().complete(generation, true);
    expect(test.errors).toEqual([]);
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.bridge.dispose();
  });
  it.each([undefined, 'wrong-generation'])(
    'rejects mismatched generation after the real acceptance ACK (%s)',
    async (generationRef) => {
      const test = await setup();
      await test.receive('turn.request');
      await test.ready();
      await test.receive('event.result', 'request', {
        event_type: 'turn.accepted',
        result: 'ACCEPTED',
      });
      await test.receive('turn.cancel', 'request', { generation_ref: generationRef });
      for (let i = 0; i < 40; i++) await Promise.resolve();
      expect(test.errors[0]?.message).toBe('CANCEL_GENERATION_MISMATCH');
      expect(test.bridge.getAgentIdentity()).toBeUndefined();
    },
  );
  it('an active terminal rejection fails only its exact turn after native cancellation', async () => {
    const test = await setup();
    await test.receive('turn.request', 'old');
    await test.ready();
    await test.receive('event.result', 'old', {
      event_type: 'turn.accepted',
      result: 'TERMINAL_TURN_REJECTED',
    });
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(test.errors[0]).toMatchObject({
      message: 'TERMINAL_TURN_REJECTED',
      scope: 'turn',
      requestId: 'old',
      generationRef: 'ref',
    });
    expect(test.cancelNative).toHaveBeenCalledWith(generation);
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.receive('turn.request', 'new');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'next answer');
    await test.turn().complete(generation, true);
    await test.bridge.dispose();
  });
  it('a known outbound event with the wrong ACK result is still a session fault', async () => {
    const test = await setup();
    await test.receive('turn.request');
    await test.ready();
    await test.receive('event.result', 'request', {
      event_type: 'turn.accepted',
      result: 'TURN_REJECTED',
    });
    for (let i = 0; i < 40; i++) await Promise.resolve();
    expect(test.errors[0]?.message).toBe('INVALID_EVENT_RESULT');
    expect(test.bridge.getAgentIdentity()).toBeUndefined();
  });
  it('registers the outbound rejection before its early ACK arrives', async () => {
    const test = await setup(false, 4, true);
    for (let i = 0; i < 4; i++) await test.receive('turn.request', `early-${i}`);
    expect(test.errors).toEqual([]);
    await test.receive('turn.request', 'next');
    expect(await test.ready()).toBe('ready');
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.bridge.dispose();
  });
  it('fences old cancellation before waiting for native cleanup in the same room', async () => {
    const test = await setup();
    await test.receive('turn.request', 'old');
    await test.ready();
    const old = test.turn();
    let release!: () => void;
    test.cancelNative.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await test.receive('turn.cancel', 'old');
    await test.receive('turn.request', 'new');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'new answer');
    release();
    await old.cancel(true);
    await test.turn().complete(generation, true);
    expect(test.errors).toEqual([]);
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.bridge.dispose();
  });
  it('does not accept a stale ACK for an event merely because its request is known', async () => {
    const test = await setup(false, 1);
    await test.receive('turn.request', 'old');
    await test.receive('event.result', 'old', {
      event_type: 'answer.delta',
      result: 'STALE_TURN_REJECTED',
    });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(test.errors[0]?.message).toBe('INVALID_EVENT_RESULT');
    expect(test.bridge.getAgentIdentity()).toBeUndefined();
  });
  it('rejects four turns in the same room and delivers the fifth without disposing', async () => {
    const test = await setup(false, 4);
    for (let i = 1; i <= 4; i++) {
      const id = `rejected-${i}`;
      await test.receive('turn.request', id);
      await test.receive('event.result', id, {
        event_type: 'turn.rejected',
        result: 'TURN_REJECTED',
      });
      await test.receive('event.result', id, {
        event_type: 'turn.rejected',
        result: 'TERMINAL_TURN_REJECTED',
      });
      expect(test.bridge.getAgentIdentity()).toBe('agent');
    }
    await test.receive('turn.request', 'fifth');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'fifth answer');
    await test.turn().complete(generation, true);
    expect(test.sent).toEqual([
      'turn.rejected',
      'turn.rejected',
      'turn.rejected',
      'turn.rejected',
      'turn.accepted',
      'answer.delta',
      'answer.completed',
    ]);
    expect(test.errors).toEqual([]);
    expect(test.bridge.getAgentIdentity()).toBe('agent');
    await test.bridge.dispose();
  });
  it('an unknown or mismatched ACK fails the session rather than being silently ignored', async () => {
    const test = await setup();
    await test.receive('turn.request');
    await test.ready();
    await test.receive('event.result', 'request', {
      event_type: 'answer.delta',
      result: 'TURN_REJECTED',
    });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(test.errors[0]?.message).toBe('INVALID_EVENT_RESULT');
    expect(test.bridge.getAgentIdentity()).toBeUndefined();
  });
  it('a rejected SDK delta aborts native and fails the turn after SDK busy clears', async () => {
    const test = await setup();
    await test.receive('turn.request');
    expect(await test.ready()).toBe('ready');
    test.reject('answer.delta');
    await expect(test.turn().live(generation, 'hello')).rejects.toThrow('NETWORK_SEND_REJECTED');
    expect(test.sent).toEqual(['turn.accepted', 'answer.delta', 'answer.failed']);
    expect(test.cancelNative).toHaveBeenCalledTimes(1);
    await test.bridge.dispose();
  });
  it('platform cancellation before acceptance rejects without sending accepted', async () => {
    const test = await setup(true);
    await test.receive('turn.request');
    expect(await test.ready()).toBe('VOICE_TURN_CANCELLED');
    expect(test.sent).toEqual(['turn.rejected']);
    expect(test.cancelNative).toHaveBeenCalledWith(generation);
    await expect(test.turn().live(generation, 'late')).rejects.toThrow();
    await test.bridge.dispose();
  });
  it('Engine cancel during acceptance never fails a deleted SDK turn', async () => {
    const test = await setup();
    test.defer('turn.accepted');
    await test.receive('turn.request');
    await test.started();
    await test.receive('turn.cancel');
    test.finish();
    expect(await test.ready()).toBe('VOICE_TURN_CANCELLED');
    expect(test.cancelNative).toHaveBeenCalledWith(generation);
    expect(test.sent).toEqual(['turn.accepted']);
    await expect(test.turn().live(generation, 'late')).rejects.toThrow();
    await test.bridge.dispose();
  });
  it('Engine cancel during completion sends no failure for the deleted turn', async () => {
    const test = await setup();
    await test.receive('turn.request');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'hello');
    test.defer('answer.completed');
    const completion = test.turn().complete(generation, true);
    await test.started();
    await test.receive('turn.cancel');
    test.finish();
    await completion;
    for (let index = 0; index < 12; index++) await Promise.resolve();
    expect(test.sent).toEqual(['turn.accepted', 'answer.delta', 'answer.completed']);
    expect(test.errors).toHaveLength(0);
    test.defer('');
    await test.receive('turn.request', 'next-request');
    expect(await test.ready()).toBe('ready');
    await test.turn().live(generation, 'next answer');
    await test.bridge.dispose();
  });
});
