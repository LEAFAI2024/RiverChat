import { VoiceTurnError } from '@leaf/voice-text-bridge';
import { createVoiceTurn } from './turn';

const generation = {
  conversationId: 'conversation',
  generationCreatedAt: 1234,
  responseMessageId: 'response',
  partIndex: 0,
};
const setup = async () => {
  const bridge = {
    accept: jest.fn().mockResolvedValue(undefined),
    delta: jest.fn().mockResolvedValue(undefined),
    complete: jest.fn().mockResolvedValue(undefined),
    fail: jest.fn().mockResolvedValue(undefined),
    reject: jest.fn().mockResolvedValue(undefined),
  };
  const cancelNative = jest.fn().mockResolvedValue(undefined);
  const turn = await createVoiceTurn({
    requestId: 'request',
    generationRef: 'verified-ref',
    generation,
    bridge,
    cancelNative,
  });
  await turn.ready;
  return { bridge, cancelNative, turn };
};
describe('native generation to SDK turn binding', () => {
  it.each([
    new VoiceTurnError('STALE_TURN_REJECTED', 'other-request', 'verified-ref'),
    new VoiceTurnError('TERMINAL_TURN_REJECTED', 'request', 'other-generation'),
    new Error('NETWORK_SEND_REJECTED'),
  ])(
    'does not skip exact cleanup for an uncorrelated or transport failure: %s',
    async (failure) => {
      const { turn, bridge, cancelNative } = await setup();
      bridge.complete.mockRejectedValue(failure);
      await turn.live(generation, 'hello');
      await expect(turn.complete(generation, true)).rejects.toBe(failure);
      expect(cancelNative).toHaveBeenCalledTimes(1);
      expect(cancelNative).toHaveBeenCalledWith(generation);
      expect(bridge.fail).toHaveBeenCalledWith('request', 'PLATFORM_ERROR');
    },
  );
  it('keeps failed completion cleanup visible rather than disguising transport failure', async () => {
    const { turn, bridge, cancelNative } = await setup();
    bridge.complete.mockRejectedValue(new Error('NETWORK_SEND_REJECTED'));
    cancelNative.mockRejectedValue(new Error('abort failed'));
    await turn.live(generation, 'hello');
    await expect(turn.complete(generation, true)).rejects.toThrow('VOICE_TURN_TERMINATION_FAILED');
    expect(bridge.fail).toHaveBeenCalledWith('request', 'PLATFORM_ERROR');
  });
  it.each(['STALE_TURN_REJECTED', 'TERMINAL_TURN_REJECTED'])(
    'keeps a matching %s from the failure terminal scoped to its turn after native stop succeeds',
    async (code) => {
      const { turn, bridge, cancelNative } = await setup();
      const failure = new VoiceTurnError(code, 'request', 'verified-ref');
      bridge.fail.mockRejectedValue(failure);

      await expect(turn.cancel()).rejects.toBe(failure);

      expect(cancelNative).toHaveBeenCalledWith(generation);
      expect(bridge.fail).toHaveBeenCalledWith('request', 'CANCELLED');
    },
  );
  it('keeps an uncorrelated terminal failure fatal even after native stop succeeds', async () => {
    const { turn, bridge, cancelNative } = await setup();
    bridge.fail.mockRejectedValue(
      new VoiceTurnError('TERMINAL_TURN_REJECTED', 'other-request', 'verified-ref'),
    );

    await expect(turn.cancel()).rejects.toThrow('VOICE_TURN_TERMINATION_FAILED');

    expect(cancelNative).toHaveBeenCalledWith(generation);
  });
  it('keeps a correlated terminal failure fatal when native stop is unconfirmed', async () => {
    const { turn, bridge, cancelNative } = await setup();
    cancelNative.mockRejectedValue(new Error('abort failed'));
    bridge.fail.mockRejectedValue(
      new VoiceTurnError('TERMINAL_TURN_REJECTED', 'request', 'verified-ref'),
    );

    await expect(turn.cancel()).rejects.toThrow('VOICE_TURN_TERMINATION_FAILED');

    expect(cancelNative).toHaveBeenCalledWith(generation);
  });
  it.each(['STALE_TURN_REJECTED', 'TERMINAL_TURN_REJECTED'])(
    'does not abort a persisted native generation when completed ACK returns %s',
    async (code) => {
      const { turn, bridge, cancelNative } = await setup();
      cancelNative.mockRejectedValue(new Error('already completed'));
      const failure = new VoiceTurnError(code, 'request', 'verified-ref');
      bridge.complete.mockRejectedValue(failure);
      await turn.live(generation, 'hello');
      await expect(turn.complete(generation, true)).rejects.toBe(failure);
      expect(cancelNative).not.toHaveBeenCalled();
      expect(bridge.fail).not.toHaveBeenCalled();
      await expect(turn.cancel(true)).rejects.toBe(failure);
    },
  );
  it('reports in-flight local cancellation as turn-scoped only after exact cleanup succeeds', async () => {
    const { turn, bridge, cancelNative } = await setup();
    let release!: () => void;
    bridge.delta.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const delivery = turn.live(generation, 'old answer');
    const observed = delivery.catch((error: Error) => error);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    const cancelling = turn.cancel(true);
    release();
    await cancelling;
    expect(await observed).toMatchObject({
      message: 'VOICE_TURN_CANCELLED',
      scope: 'turn',
      requestId: 'request',
    });
    expect(cancelNative).toHaveBeenCalledWith(generation);
    expect(bridge.fail).not.toHaveBeenCalled();
  });
  it('does not disguise a real transport failure as normal Engine cancellation', async () => {
    const { bridge, cancelNative } = await setup();
    let rejectSend!: (error: Error) => void;
    bridge.accept.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSend = reject;
        }),
    );
    const next = createVoiceTurn({
      requestId: 'next',
      generationRef: 'ref',
      generation,
      bridge,
      cancelNative,
    });
    const observed = next.ready.catch((error: Error) => error);
    await Promise.resolve();
    const cancelling = next.cancel(true);
    rejectSend(new Error('NETWORK_SEND_REJECTED'));
    await cancelling;
    expect(await observed).toMatchObject({ message: 'NETWORK_SEND_REJECTED' });
    expect(await observed).not.toHaveProperty('scope');
  });
  it('accepts verified generation and completes only after delivery and persistence', async () => {
    const { turn, bridge } = await setup();
    await turn.live(generation, 'hello');
    await turn.complete(generation, true);
    expect(bridge.accept).toHaveBeenCalledWith('request', 'verified-ref');
    expect(bridge.delta).toHaveBeenCalledWith('request', 'hello');
    expect(bridge.complete).toHaveBeenCalledTimes(1);
    await expect(turn.live(generation, 'hello again')).rejects.toThrow('VOICE_TURN_NOT_ACTIVE');
  });
  it('rejects replacement epochs and other answer parts without cancelling their run', async () => {
    const { turn, bridge, cancelNative } = await setup();
    await expect(
      turn.live({ ...generation, generationCreatedAt: 2345 }, 'replacement'),
    ).rejects.toThrow();
    await expect(turn.live({ ...generation, partIndex: 1 }, 'other part')).rejects.toThrow();
    expect(bridge.delta).not.toHaveBeenCalled();
    expect(cancelNative).not.toHaveBeenCalled();
  });
  it('missing persistence acknowledgement fails and cancels exact native epoch', async () => {
    const { turn, bridge, cancelNative } = await setup();
    await expect(turn.complete(generation, false)).rejects.toThrow('VOICE_TURN_NOT_PERSISTED');
    expect(bridge.complete).not.toHaveBeenCalled();
    expect(cancelNative).toHaveBeenCalledWith(generation);
  });
  it('does not report completion to Engine for a persisted but empty answer', async () => {
    const { turn, bridge, cancelNative } = await setup();
    await expect(turn.complete(generation, true)).rejects.toThrow('VOICE_ANSWER_EMPTY');
    expect(bridge.complete).not.toHaveBeenCalled();
    expect(bridge.fail).toHaveBeenCalledWith('request', 'PLATFORM_ERROR');
    expect(cancelNative).toHaveBeenCalledWith(generation);
  });
  it('send rejection is consumed and terminates native and SDK once', async () => {
    const { turn, bridge, cancelNative } = await setup();
    bridge.delta.mockRejectedValue(new Error('transport'));
    await expect(turn.live(generation, 'hello')).rejects.toThrow('transport');
    await turn.cancel();
    expect(cancelNative).toHaveBeenCalledTimes(1);
    expect(bridge.fail).toHaveBeenCalledTimes(1);
  });
  it('cancel fences in-flight delivery before completion', async () => {
    const { turn, bridge } = await setup();
    let finish!: () => void;
    let begin!: () => void;
    const started = new Promise<void>((resolve) => {
      begin = resolve;
    });
    bridge.delta.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          begin();
        }),
    );
    const live = turn.live(generation, 'hello');
    const done = turn.complete(generation, true);
    const settled = Promise.allSettled([live, done]);
    await started;
    const cancellation = turn.cancel();
    finish();
    await cancellation;
    expect((await settled).every((result) => result.status === 'rejected')).toBe(true);
    expect(bridge.complete).not.toHaveBeenCalled();
  });
  it('cleanup failures remain failures', async () => {
    const { turn, cancelNative } = await setup();
    cancelNative.mockRejectedValue(new Error('abort failed'));
    await expect(turn.cancel()).rejects.toMatchObject({
      message: 'VOICE_NATIVE_CANCELLATION_FAILED',
      requestId: 'request',
      generationRef: 'verified-ref',
      scope: 'turn',
      cause: expect.objectContaining({ message: 'abort failed' }),
    });
  });
  it('Engine cancellation does not send failure for the SDK-deleted turn', async () => {
    const { turn, bridge, cancelNative } = await setup();
    await turn.cancel(true);
    expect(cancelNative).toHaveBeenCalledWith(generation);
    expect(bridge.fail).not.toHaveBeenCalled();
  });
  it('returns cancellation handle before acceptance and never fails an SDK-deleted turn', async () => {
    const { bridge, cancelNative } = await setup();
    let rejectAccept!: (error: Error) => void;
    bridge.accept.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectAccept = reject;
        }),
    );
    const turn = createVoiceTurn({
      requestId: 'second',
      generationRef: 'ref',
      generation,
      bridge,
      cancelNative,
    });
    const readiness = turn.ready.then(
      () => 'accepted',
      (error: Error) => error.message,
    );
    await Promise.resolve();
    const cancellation = turn.cancel(true);
    rejectAccept(new Error('VOICE_TURN_CANCELLED'));
    await cancellation;
    expect(await readiness).toBe('VOICE_TURN_CANCELLED');
    expect(bridge.fail).not.toHaveBeenCalled();
  });
  it('completion already being transmitted wins over platform cancellation', async () => {
    const { turn, bridge, cancelNative } = await setup();
    let finish!: () => void;
    let began!: () => void;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    bridge.complete.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          began();
        }),
    );
    await turn.live(generation, 'hello');
    const completed = turn.complete(generation, true);
    await started;
    const cancellation = turn.cancel().then(
      () => 'cancelled',
      (error: Error) => error.message,
    );
    finish();
    await completed;
    expect(await cancellation).toBe('VOICE_TURN_COMPLETED');
    expect(bridge.fail).not.toHaveBeenCalled();
    expect(cancelNative).not.toHaveBeenCalled();
  });
});
