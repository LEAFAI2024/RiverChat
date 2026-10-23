import { ContentTypes } from 'librechat-data-provider';
import { VoiceTurnError } from '@leaf/voice-text-bridge';
import type { TurnRequest } from '@leaf/voice-text-bridge';
import type { TMessage } from 'librechat-data-provider';
import {
  acknowledgeNativeVoiceStart,
  acknowledgeNativeVoiceStartDenied,
  acknowledgeNativeVoiceAnswer,
  forwardNativeVoice,
  finishNativeVoice,
  endPendingNativeVoice,
  needsNativeVoiceAnswer,
  stopNativeVoice,
} from './native';
import { createVoiceRequests } from './requests';

const request: TurnRequest = {
  contract_version: '1',
  type: 'turn.request',
  voice_session_id: 'session',
  request_id: 'request',
  platform_context_ref: 'conversation',
  text: 'spoken text',
};
const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
it.each([true, false])(
  'blocks later turns after the exact native cancellation is unconfirmed (answer bound: %s)',
  async (bound) => {
    const index = bound ? 41 : 42;
    const test = setup(index);
    const cause = new Error('Job not found');
    test.cancelNative.mockRejectedValueOnce(cause);
    await test.flow.onTurn(request);
    acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
    if (bound)
      acknowledgeNativeVoiceAnswer(index, 'conversation', 'request', 123, [
        { responseMessageId: 'old', partIndex: 0 },
      ]);
    await settle();
    await expect(test.flow.onCancel('request')).rejects.toMatchObject({
      message: 'VOICE_NATIVE_CANCELLATION_FAILED',
      scope: 'turn',
      requestId: 'request',
      cause,
    });
    await test.flow.onTurn({ ...request, request_id: 'next' });
    await settle();
    expect(test.bridge.reject).toHaveBeenCalledWith('next', 'PLATFORM_UNAVAILABLE');
    expect(test.bridge.accept).not.toHaveBeenCalledWith('next', expect.anything());
    expect(test.ask).toHaveBeenCalledTimes(1);
    expect(test.cancelNative).toHaveBeenCalledTimes(1);
    await expect(test.flow.close()).rejects.toThrow('VOICE_NATIVE_CANCELLATION_FAILED');
  },
);
it.each(['callback', 'close'])(
  'records %s cancellation provenance without inventing an Engine cause',
  async (source) => {
    const output = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const index = source === 'callback' ? 38 : 39;
    const test = setup(index);
    try {
      await test.flow.onTurn(request);
      acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
      await settle();
      if (source === 'callback') await test.flow.onCancel('request');
      else await test.flow.close();
      const events = output.mock.calls
        .filter(([label]) => label === '[NaturalVoice] Event')
        .map(([, serialized]) => JSON.parse(serialized as string));
      const cancellation = events.find((entry) => entry.event === 'native.cancel_start');
      expect(cancellation).toMatchObject({
        request_id: 'request',
        bridge_callback_initiated: source === 'callback',
      });
      expect(cancellation).not.toHaveProperty('engine_initiated');
      expect(test.cancelNative).toHaveBeenCalledTimes(1);
      await test.flow.close();
    } finally {
      output.mockRestore();
    }
  },
);

it('ends approval voice waiting once without aborting the native job or imposing an answer deadline', async () => {
  jest.useFakeTimers();
  const index = 33;
  const test = setup(index);
  try {
    await test.flow.onTurn(request);
    acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
    acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
    jest.advanceTimersByTime(31000);
    await settle();
    expect(test.onError).not.toHaveBeenCalled();
    expect(test.cancelNative).not.toHaveBeenCalled();
    expect(needsNativeVoiceAnswer(index, 'request')).toBe(true);
    endPendingNativeVoice(index, 'other', 'request', 123);
    endPendingNativeVoice(index, 'conversation', 'request', 124);
    endPendingNativeVoice(index, 'conversation', 'other', 123);
    expect(needsNativeVoiceAnswer(index, 'request')).toBe(true);
    endPendingNativeVoice(index, 'conversation', 'request', 123);
    endPendingNativeVoice(index, 'conversation', 'request', 123);
    await settle();
    expect(needsNativeVoiceAnswer(index, 'request')).toBe(false);
    expect(test.bridge.reject).toHaveBeenCalledTimes(1);
    expect(test.bridge.reject).toHaveBeenCalledWith('request', 'CANCELLED');
    expect(test.cancelNative).not.toHaveBeenCalled();
    await test.flow.onTurn({ ...request, request_id: 'next' });
    acknowledgeNativeVoiceStart(index, 'conversation', 'next', 124);
    endPendingNativeVoice(index, 'conversation', 'request', 123);
    expect(needsNativeVoiceAnswer(index, 'next')).toBe(true);
    acknowledgeNativeVoiceAnswer(index, 'conversation', 'next', 124, [
      { responseMessageId: 'next-answer', partIndex: 0 },
    ]);
    await settle();
    const response: TMessage = {
      messageId: 'next-answer',
      conversationId: 'conversation',
      parentMessageId: 'next',
      sender: 'Assistant',
      isCreatedByUser: false,
      text: 'answer',
      content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'answer' }],
    };
    finishNativeVoice(index, 'conversation', 124, response, true);
    await settle();
    expect(test.bridge.complete).toHaveBeenCalledWith('next');
    expect(test.onError).not.toHaveBeenCalled();
    await test.flow.close();
  } finally {
    jest.useRealTimers();
  }
});
it('fails an unconfirmed native start instead of inventing a generation to cancel', async () => {
  jest.useFakeTimers();
  const test = setup(34);
  try {
    await test.flow.onTurn(request);
    jest.advanceTimersByTime(1000);
    await settle();
    expect(test.onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'VOICE_NATIVE_START_UNCONFIRMED' }),
    );
    expect(needsNativeVoiceAnswer(34, 'request')).toBe(false);
    await expect(test.flow.close()).rejects.toThrow('VOICE_NATIVE_START_UNCONFIRMED');
    expect(test.cancelNative).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
it('rejects four native submission refusals without closing and admits the next exact turn', async () => {
  const index = 28;
  const test = setup(index);
  test.ask
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false);
  for (let i = 0; i < 4; i++) {
    const id = `refused-${i}`;
    await test.flow.onTurn({ ...request, request_id: id });
    expect(test.bridge.reject).toHaveBeenCalledWith(id, 'PLATFORM_ERROR');
  }
  await settle();
  expect(test.onError).toHaveBeenCalledTimes(4);
  for (const [error] of test.onError.mock.calls) {
    expect(error).toBeInstanceOf(VoiceTurnError);
    expect(error.message).toBe('VOICE_SUBMISSION_REFUSED');
  }
  expect(test.cancelNative).not.toHaveBeenCalled();
  await test.flow.onTurn({ ...request, request_id: 'next' });
  acknowledgeNativeVoiceStart(index, 'conversation', 'next', 128);
  acknowledgeNativeVoiceAnswer(index, 'conversation', 'next', 128, [
    { responseMessageId: 'next-answer', partIndex: 0 },
  ]);
  await settle();
  expect(test.bridge.accept).toHaveBeenCalledWith('next', 'next:128:0');
  const response: TMessage = {
    messageId: 'next-answer',
    conversationId: 'conversation',
    parentMessageId: 'next',
    sender: 'Assistant',
    isCreatedByUser: false,
    text: 'answer',
    content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'answer' }],
  };
  finishNativeVoice(index, 'conversation', 128, response, true);
  await settle();
  expect(test.bridge.complete).toHaveBeenCalledWith('next');
  await test.flow.close();
});
it('does not downgrade a refused-turn transport failure or an unexpected submission exception', async () => {
  const test = setup(29);
  test.ask.mockReturnValueOnce(false);
  test.bridge.reject.mockRejectedValueOnce(new Error('VOICE_TRANSPORT_FAILED'));
  await expect(test.flow.onTurn(request)).rejects.toThrow('VOICE_TRANSPORT_FAILED');
  const failure = new Error('VOICE_SUBMISSION_INVALID');
  test.ask.mockImplementationOnce(() => {
    throw failure;
  });
  await expect(test.flow.onTurn({ ...request, request_id: 'unexpected' })).rejects.toBe(failure);
  await settle();
  expect(test.onError).toHaveBeenCalledWith(failure);
  expect(test.cancelNative).not.toHaveBeenCalled();
  await test.flow.close();
});
it.each([true, false])(
  'waits for the old exact cancellation before admitting a new turn (start known: %s)',
  async (startKnown) => {
    const index = startKnown ? 26 : 27;
    const test = setup(index);
    let release!: () => void;
    test.cancelNative.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await test.flow.onTurn(request);
    if (startKnown) {
      acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
      acknowledgeNativeVoiceAnswer(index, 'conversation', 'request', 123, [
        { responseMessageId: 'old', partIndex: 0 },
      ]);
      await settle();
    }
    const cancelling = test.flow.onCancel('request');
    await settle();
    if (!startKnown) acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
    await settle();
    expect(test.cancelNative).toHaveBeenCalledTimes(1);
    const next = test.flow.onTurn({ ...request, request_id: 'next' });
    await settle();
    expect(test.ask).toHaveBeenCalledTimes(1);
    await test.flow.onTurn({ ...request, request_id: 'overlap' });
    expect(test.bridge.reject).toHaveBeenCalledWith('overlap', 'PLATFORM_UNAVAILABLE');
    release();
    await cancelling;
    await next;
    acknowledgeNativeVoiceStart(index, 'conversation', 'next', 124);
    acknowledgeNativeVoiceAnswer(index, 'conversation', 'next', 124, [
      { responseMessageId: 'new', partIndex: 0 },
    ]);
    await settle();
    expect(test.ask).toHaveBeenCalledTimes(2);
    expect(test.bridge.accept).toHaveBeenCalledWith('next', 'next:124:0');
    const response: TMessage = {
      messageId: 'new',
      conversationId: 'conversation',
      parentMessageId: 'next',
      sender: 'Assistant',
      text: 'next answer',
      isCreatedByUser: false,
      content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'next answer' }],
    };
    forwardNativeVoice(index, 'conversation', 124, () => [response]);
    await settle();
    expect(test.bridge.delta).not.toHaveBeenCalledWith('next', 'next answer');
    expect(test.cancelNative).toHaveBeenCalledTimes(1);
    expect(test.cancelNative.mock.calls[0][0].generationCreatedAt).toBe(123);
    finishNativeVoice(index, 'conversation', 124, response, true);
    await settle();
    expect(test.bridge.delta).toHaveBeenCalledWith('next', 'next answer');
    expect(test.bridge.complete).toHaveBeenCalledWith('next');
    expect(test.bridge.fail).not.toHaveBeenCalled();
    await test.flow.close();
  },
);
it('submits the replacement once on native readiness while exact old cancellation is still pending', async () => {
  const index = 35;
  const test = setup(index);
  let release!: () => void;
  test.cancelNative.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await test.flow.onTurn(request);
  acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
  test.flow.setNativeReady(false);
  const cancelling = test.flow.onCancel('request');
  const next = test.flow.onTurn({ ...request, request_id: 'next' });
  await settle();
  expect(test.ask).toHaveBeenCalledTimes(1);
  expect(test.bridge.reject).not.toHaveBeenCalled();
  test.flow.setNativeReady(true);
  test.flow.setNativeReady(true);
  await settle();
  expect(test.ask).toHaveBeenCalledTimes(1);
  release();
  await cancelling;
  await next;
  expect(test.ask).toHaveBeenCalledTimes(2);
  expect(test.ask.mock.calls[1][1].overrideClientRequestId).toBe('next');
  acknowledgeNativeVoiceStart(index, 'conversation', 'next', 124);
  acknowledgeNativeVoiceAnswer(index, 'conversation', 'next', 124, [
    { responseMessageId: 'new', partIndex: 0 },
  ]);
  await settle();
  const response: TMessage = {
    messageId: 'new',
    conversationId: 'conversation',
    parentMessageId: 'next',
    sender: 'Assistant',
    text: 'next answer',
    isCreatedByUser: false,
    content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'next answer' }],
  };
  finishNativeVoice(index, 'conversation', 124, response, true);
  await settle();
  expect(test.bridge.complete).toHaveBeenCalledWith('next');
  expect(test.cancelNative).toHaveBeenCalledTimes(1);
  expect(test.onError).not.toHaveBeenCalled();
  await test.flow.close();
});

it.each(['cancel', 'close'])(
  'does not send or invent a generation when a deferred request is ended by %s',
  async (action) => {
    jest.useFakeTimers();
    const test = setup(action === 'cancel' ? 36 : 37);
    try {
      test.flow.setNativeReady(false);
      await test.flow.onTurn(request);
      jest.advanceTimersByTime(31000);
      await settle();
      expect(test.onError).not.toHaveBeenCalled();
      if (action === 'cancel') await test.flow.onCancel('request');
      else await test.flow.close();
      test.flow.setNativeReady(true);
      await settle();
      expect(test.ask).not.toHaveBeenCalled();
      expect(test.cancelNative).not.toHaveBeenCalled();
      expect(needsNativeVoiceAnswer(action === 'cancel' ? 36 : 37, 'request')).toBe(false);
      await test.flow.close();
    } finally {
      jest.useRealTimers();
    }
  },
);

function setup(index: number, conversationId = 'conversation') {
  const bridge = {
    accept: jest.fn().mockResolvedValue(undefined),
    delta: jest.fn().mockResolvedValue(undefined),
    complete: jest.fn().mockResolvedValue(undefined),
    fail: jest.fn().mockResolvedValue(undefined),
    reject: jest.fn().mockResolvedValue(undefined),
  };
  const cancelNative = jest.fn().mockResolvedValue(undefined);
  const ask = jest.fn();
  const onError = jest.fn();
  const onRequestActive = jest.fn();
  return {
    bridge,
    cancelNative,
    ask,
    onError,
    flow: createVoiceRequests({
      index,
      conversationId,
      ask,
      bridge,
      cancelNative,
      onError,
      timeoutMs: 1000,
      onRequestActive,
    }),
    onRequestActive,
  };
}
it('clears correlation only for the request whose cancellation started', async () => {
  const test = setup(44);
  const oldRequest = { ...request, request_id: 'old-request' };
  await test.flow.onTurn(oldRequest);

  const cancellation = test.flow.onCancel(oldRequest.request_id);
  expect(test.onRequestActive).toHaveBeenNthCalledWith(1, oldRequest.request_id);
  expect(test.onRequestActive).toHaveBeenLastCalledWith(undefined, oldRequest.request_id);

  acknowledgeNativeVoiceStart(44, 'conversation', oldRequest.request_id, 123);
  await cancellation;
  await test.flow.close();
});
it('sends a compact generation reference for UUID-shaped platform and response IDs', async () => {
  const conversationId = '9b8a7c6d-5e4f-4321-9876-1234567890ab';
  const requestId = '12345678-1234-4234-8234-1234567890ab';
  const responseMessageId = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
  const test = setup(25, conversationId);
  await test.flow.onTurn({
    ...request,
    request_id: requestId,
    platform_context_ref: conversationId,
  });
  acknowledgeNativeVoiceStart(25, conversationId, requestId, 1791547200123);
  acknowledgeNativeVoiceAnswer(25, conversationId, requestId, 1791547200123, [
    { responseMessageId, partIndex: 0 },
  ]);
  for (let i = 0; i < 12; i++) await Promise.resolve();
  expect(test.bridge.accept).toHaveBeenCalledWith(requestId, `${requestId}:1791547200123:0`);
  expect(test.bridge.accept.mock.calls[0][1]).toHaveLength(52);
  await test.flow.close();
});
it('End before start acknowledgement waits for the exact returned epoch', async () => {
  const test = setup(21);
  await test.flow.onTurn(request);
  const closing = test.flow.close();
  expect(test.cancelNative).not.toHaveBeenCalled();
  acknowledgeNativeVoiceStart(21, 'conversation', 'other', 999);
  expect(test.cancelNative).not.toHaveBeenCalled();
  acknowledgeNativeVoiceStart(21, 'conversation', 'request', 123);
  await closing;
  expect(test.cancelNative).toHaveBeenCalledWith({
    conversationId: 'conversation',
    generationCreatedAt: 123,
  });
  expect(test.bridge.reject).not.toHaveBeenCalled();
});
it('End waits for native cancellation to finish before closing the request flow', async () => {
  const test = setup(43);
  await test.flow.onTurn(request);
  acknowledgeNativeVoiceStart(43, 'conversation', 'request', 123);
  await settle();

  let finishCancellation!: () => void;
  test.cancelNative.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finishCancellation = resolve)),
  );
  let closed = false;
  const closing = test.flow.close().then(() => {
    closed = true;
  });
  await settle();
  expect(test.cancelNative).toHaveBeenCalledWith({
    conversationId: 'conversation',
    generationCreatedAt: 123,
  });
  expect(closed).toBe(false);

  finishCancellation();
  await closing;
  expect(closed).toBe(true);
});
it('a confirmed 4xx start denial ends without cancelling a nonexistent generation', async () => {
  const test = setup(24);
  await test.flow.onTurn(request);
  const closing = test.flow.close();
  acknowledgeNativeVoiceStartDenied(24, 'conversation', 'request');
  await closing;
  expect(test.cancelNative).not.toHaveBeenCalled();
  expect(test.bridge.reject).not.toHaveBeenCalled();
  expect(test.onError).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'VOICE_NATIVE_START_DENIED' }),
  );
});
it('a completed native turn releases the slot for the next transcript', async () => {
  const test = setup(22);
  await test.flow.onTurn(request);
  acknowledgeNativeVoiceStart(22, 'conversation', 'request', 123);
  acknowledgeNativeVoiceAnswer(22, 'conversation', 'request', 123, [
    { responseMessageId: 'response', partIndex: 0 },
  ]);
  for (let i = 0; i < 12; i++) await Promise.resolve();
  const response: TMessage = {
    messageId: 'response',
    conversationId: 'conversation',
    parentMessageId: 'request',
    sender: 'Assistant',
    text: 'answer',
    isCreatedByUser: false,
  };
  finishNativeVoice(22, 'conversation', 123, response, true);
  for (let i = 0; i < 30; i++) await Promise.resolve();
  await test.flow.onTurn({ ...request, request_id: 'next' });
  expect(test.ask).toHaveBeenCalledTimes(2);
  const closing = test.flow.close();
  acknowledgeNativeVoiceStart(22, 'conversation', 'next', 124);
  await closing;
});
it('Engine cancellation does not reply to the SDK-deleted request', async () => {
  const test = setup(23);
  await test.flow.onTurn(request);
  const cancelling = test.flow.onCancel('request');
  acknowledgeNativeVoiceStart(23, 'conversation', 'request', 123);
  await cancelling;
  expect(test.bridge.reject).not.toHaveBeenCalled();
  expect(test.cancelNative).toHaveBeenCalledWith({
    conversationId: 'conversation',
    generationCreatedAt: 123,
  });
  await test.flow.close();
});
it('admits a new turn after a correlated terminal error with native stop already confirmed', async () => {
  const index = 29;
  const test = setup(index);
  await test.flow.onTurn(request);
  acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
  acknowledgeNativeVoiceAnswer(index, 'conversation', 'request', 123, [
    { responseMessageId: 'answer', partIndex: 0 },
  ]);
  await settle();
  const failure = new VoiceTurnError('TERMINAL_TURN_REJECTED', 'request', 'request:123:0');
  test.bridge.fail.mockRejectedValueOnce(failure);

  stopNativeVoice(index, 'conversation', 123, true);
  await settle();

  expect(test.cancelNative).not.toHaveBeenCalled();
  expect(test.onError).toHaveBeenCalledWith(failure);
  await test.flow.onTurn({ ...request, request_id: 'next' });
  expect(test.ask).toHaveBeenCalledTimes(2);
  expect(test.bridge.reject).not.toHaveBeenCalledWith('next', 'PLATFORM_UNAVAILABLE');
  const closing = test.flow.close();
  acknowledgeNativeVoiceStart(index, 'conversation', 'next', 124);
  await closing;
});
it('admits the next turn while the previous terminal ACK is still settling', async () => {
  const index = 30;
  const test = setup(index);
  await test.flow.onTurn(request);
  acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
  acknowledgeNativeVoiceAnswer(index, 'conversation', 'request', 123, [
    { responseMessageId: 'response', partIndex: 0 },
  ]);
  await settle();
  let release!: () => void;
  const completed = new Promise<void>((resolve) => {
    release = resolve;
  });
  test.bridge.complete.mockImplementationOnce(async () => {
    await test.flow.onTurn({ ...request, request_id: 'next' });
    await completed;
  });
  const response: TMessage = {
    messageId: 'response',
    conversationId: 'conversation',
    parentMessageId: 'request',
    sender: 'Assistant',
    text: 'answer',
    isCreatedByUser: false,
    content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'answer' }],
  };
  finishNativeVoice(index, 'conversation', 123, response, true);
  await settle();
  const asks = test.ask.mock.calls.length;
  acknowledgeNativeVoiceStartDenied(index, 'conversation', 'next');
  let closed = false;
  const closing = test.flow.close().then(() => {
    closed = true;
  });
  await settle();
  const waitedForTerminal = !closed;
  release();
  await closing;
  await settle();
  expect(asks).toBe(2);
  expect(waitedForTerminal).toBe(true);
  expect(test.bridge.reject).not.toHaveBeenCalledWith('next', 'PLATFORM_UNAVAILABLE');
});

it.each(['success', 'STALE_TURN_REJECTED', 'TERMINAL_TURN_REJECTED'] as const)(
  'keeps the next generation owned after the old terminal ACK settles with %s',
  async (outcome) => {
    const index = { success: 31, STALE_TURN_REJECTED: 32, TERMINAL_TURN_REJECTED: 33 }[outcome];
    const test = setup(index);
    await test.flow.onTurn(request);
    acknowledgeNativeVoiceStart(index, 'conversation', 'request', 123);
    acknowledgeNativeVoiceAnswer(index, 'conversation', 'request', 123, [
      { responseMessageId: 'old-answer', partIndex: 0 },
    ]);
    await settle();
    let resolveTerminal!: () => void;
    let rejectTerminal!: (error: Error) => void;
    const terminal = new Promise<void>((resolve, reject) => {
      resolveTerminal = resolve;
      rejectTerminal = reject;
    });
    test.bridge.complete.mockImplementationOnce(() => terminal);
    const oldAnswer: TMessage = {
      messageId: 'old-answer',
      conversationId: 'conversation',
      parentMessageId: 'request',
      sender: 'Assistant',
      isCreatedByUser: false,
      text: 'old answer',
      content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'old answer' }],
    };
    finishNativeVoice(index, 'conversation', 123, oldAnswer, true);
    await settle();
    await test.flow.onTurn({ ...request, request_id: 'next' });
    acknowledgeNativeVoiceStart(index, 'conversation', 'next', 124);
    acknowledgeNativeVoiceAnswer(index, 'conversation', 'next', 124, [
      { responseMessageId: 'next-answer', partIndex: 0 },
    ]);
    await settle();
    if (outcome === 'success') resolveTerminal();
    else rejectTerminal(new VoiceTurnError(outcome, 'request', 'request:123:0'));
    await settle();
    await test.flow.onTurn({ ...request, request_id: 'overlap' });
    expect(test.ask).toHaveBeenCalledTimes(2);
    expect(test.bridge.reject).toHaveBeenCalledWith('overlap', 'PLATFORM_UNAVAILABLE');
    const nextAnswer: TMessage = {
      ...oldAnswer,
      messageId: 'next-answer',
      parentMessageId: 'next',
      text: 'next answer',
      content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'next answer' }],
    };
    forwardNativeVoice(index, 'conversation', 123, () => [oldAnswer]);
    forwardNativeVoice(index, 'conversation', 124, () => [nextAnswer]);
    await settle();
    expect(test.bridge.delta).not.toHaveBeenCalledWith('next', 'next answer');
    finishNativeVoice(index, 'conversation', 124, nextAnswer, true);
    await settle();
    expect(test.bridge.delta).toHaveBeenCalledWith('next', 'next answer');
    expect(test.bridge.complete).toHaveBeenCalledWith('next');
    if (outcome !== 'success') {
      expect(test.onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: outcome, scope: 'turn' }),
      );
    } else expect(test.onError).not.toHaveBeenCalled();
    expect(test.cancelNative).not.toHaveBeenCalled();
    await test.flow.close();
  },
);
