import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { createVoiceTurn } from './turn';
import {
  attachNativeVoice,
  forwardNativeVoice,
  finishNativeVoice,
  stopNativeVoice,
} from './native';

const generation = {
  conversationId: 'conversation',
  generationCreatedAt: 1234,
  responseMessageId: 'response',
  partIndex: 0,
};
const message = (phase: 'commentary' | 'final_answer'): TMessage => ({
  messageId: 'response',
  conversationId: 'conversation',
  parentMessageId: 'request',
  sender: 'Assistant',
  text: '',
  isCreatedByUser: false,
  content: [{ type: ContentTypes.TEXT, text: { value: 'answer' }, phase }],
});
const settle = async () => {
  for (let index = 0; index < 24; index++) await Promise.resolve();
};
async function setup() {
  const bridge = {
    accept: jest.fn().mockResolvedValue(undefined),
    delta: jest.fn().mockResolvedValue(undefined),
    complete: jest.fn().mockResolvedValue(undefined),
    fail: jest.fn().mockResolvedValue(undefined),
    reject: jest.fn().mockResolvedValue(undefined),
  };
  const cancelNative = jest.fn().mockResolvedValue(undefined);
  const onError = jest.fn();
  const turn = createVoiceTurn({
    requestId: 'request',
    generationRef: 'ref',
    generation,
    bridge,
    cancelNative,
  });
  await turn.ready;
  const detach = attachNativeVoice(0, { generation, turn, onError });
  return { bridge, turn, cancelNative, onError, detach };
}
describe('native SSE observer boundary', () => {
  it('coalesces a pre-acceptance burst without cancelling the native turn', async () => {
    let accept!: () => void;
    const bridge = {
      accept: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            accept = resolve;
          }),
      ),
      delta: jest.fn().mockResolvedValue(undefined),
      complete: jest.fn().mockResolvedValue(undefined),
      fail: jest.fn().mockResolvedValue(undefined),
      reject: jest.fn().mockResolvedValue(undefined),
    };
    const onError = jest.fn();
    const turn = createVoiceTurn({
      requestId: 'bounded',
      generationRef: 'ref',
      generation,
      bridge,
      cancelNative: jest.fn().mockResolvedValue(undefined),
    });
    const detach = attachNativeVoice(12, { generation, turn, onError });
    void turn.ready.catch(onError);
    for (let n = 1; n <= 200; n++) {
      const response = message('final_answer');
      response.content = [{ type: ContentTypes.TEXT, text: 'a'.repeat(n), phase: 'final_answer' }];
      forwardNativeVoice(12, 'conversation', 1234, () => [response]);
    }
    await settle();
    expect(bridge.delta).not.toHaveBeenCalled();
    accept();
    await turn.ready;
    await settle();
    expect(bridge.delta.mock.calls.map(([, text]) => text).join('')).toBe('a'.repeat(200));
    expect(bridge.delta).toHaveBeenCalledTimes(2);
    expect(bridge.fail).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    await turn.complete(generation, true);
    detach();
  });
  it('holds the first live body until Engine acceptance without replaying history', async () => {
    let accepted: (() => void) | undefined;
    const bridge = {
      accept: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            accepted = resolve;
          }),
      ),
      delta: jest.fn().mockResolvedValue(undefined),
      complete: jest.fn().mockResolvedValue(undefined),
      fail: jest.fn().mockResolvedValue(undefined),
      reject: jest.fn().mockResolvedValue(undefined),
    };
    const onError = jest.fn();
    const turn = createVoiceTurn({
      requestId: 'request',
      generationRef: 'ref',
      generation,
      bridge,
      cancelNative: jest.fn().mockResolvedValue(undefined),
    });
    const detach = attachNativeVoice(9, { generation, turn, onError });
    forwardNativeVoice(9, 'conversation', 1234, () => [message('final_answer')]);
    await settle();
    expect(bridge.delta).not.toHaveBeenCalled();
    accepted?.();
    await turn.ready;
    await settle();
    expect(bridge.delta).toHaveBeenCalledWith('request', 'answer');
    expect(onError).not.toHaveBeenCalled();
    detach();
  });
  it('accepts the native text-string shape without inventing an object wrapper', async () => {
    const test = await setup();
    const response = message('final_answer');
    response.content = [{ type: ContentTypes.TEXT, text: 'native string', phase: 'final_answer' }];
    forwardNativeVoice(0, 'conversation', 1234, () => [response]);
    await settle();
    expect(test.bridge.delta).toHaveBeenCalledWith('request', 'native string');
    test.detach();
  });
  it('off mode never reads or flushes native messages', () => {
    const read = jest.fn();
    const flush = jest.fn();
    forwardNativeVoice(0, 'conversation', 1234, read, flush);
    forwardNativeVoice(0, undefined, undefined, read, flush);
    expect(read).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });
  it('forwards only bound generation main final-answer text, never commentary', async () => {
    const test = await setup();
    forwardNativeVoice(0, 'conversation', 2345, () => [message('final_answer')]);
    forwardNativeVoice(0, 'conversation', 1234, () => [message('commentary')]);
    const flush = jest.fn();
    forwardNativeVoice(0, 'conversation', 1234, () => [message('final_answer')], flush);
    await settle();
    expect(test.bridge.delta).toHaveBeenCalledTimes(1);
    expect(test.bridge.delta).toHaveBeenCalledWith('request', 'answer');
    expect(flush).toHaveBeenCalledTimes(1);
    test.detach();
  });
  it('completion requires the exact persisted response', async () => {
    const test = await setup();
    forwardNativeVoice(0, 'conversation', 1234, () => [message('final_answer')]);
    finishNativeVoice(0, 'conversation', 1234, message('final_answer'), true);
    await settle();
    expect(test.bridge.complete).toHaveBeenCalledTimes(1);
    expect(test.onError).not.toHaveBeenCalled();
    test.detach();
  });
  it('delivers final persisted text when no incremental SSE body arrived', async () => {
    const test = await setup();
    finishNativeVoice(0, 'conversation', 1234, message('final_answer'), true);
    await settle();
    expect(test.bridge.delta).toHaveBeenCalledWith('request', 'answer');
    expect(test.bridge.complete).toHaveBeenCalledTimes(1);
    expect(test.onError).not.toHaveBeenCalled();
  });
  it('does not complete an empty persisted final answer', async () => {
    const test = await setup();
    const response = message('final_answer');
    response.content = [{ type: ContentTypes.TEXT, text: '', phase: 'final_answer' }];
    finishNativeVoice(0, 'conversation', 1234, response, true);
    await settle();
    expect(test.bridge.delta).not.toHaveBeenCalled();
    expect(test.bridge.complete).not.toHaveBeenCalled();
    expect(test.bridge.fail).toHaveBeenCalledWith('request', 'PLATFORM_ERROR');
    expect(test.onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'VOICE_ANSWER_EMPTY' }),
    );
  });
  it('failed persistence does not report completion', async () => {
    const test = await setup();
    finishNativeVoice(0, 'conversation', 1234, message('final_answer'), false);
    await settle();
    expect(test.bridge.complete).not.toHaveBeenCalled();
    expect(test.onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'VOICE_TURN_NOT_PERSISTED' }),
    );
    test.detach();
  });
  it('native stop fences voice without issuing a duplicate native abort', async () => {
    const test = await setup();
    stopNativeVoice(0, 'conversation', 1234, true);
    forwardNativeVoice(0, 'conversation', 1234, () => [message('final_answer')]);
    await settle();
    expect(test.cancelNative).not.toHaveBeenCalled();
    expect(test.bridge.fail).toHaveBeenCalledWith('request', 'CANCELLED');
    expect(test.bridge.delta).not.toHaveBeenCalled();
    test.detach();
  });
});
