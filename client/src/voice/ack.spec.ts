import {
  watchNativeVoiceAnswer,
  needsNativeVoiceAnswer,
  acknowledgeNativeVoiceAnswer,
  acknowledgeNativeVoiceStart,
  acknowledgeNativeVoiceStartDenied,
} from './native';

describe('native main-answer acknowledgement', () => {
  it('does not bind a different generation after the exact start was acknowledged', () => {
    const onAnswer = jest.fn();
    const onError = jest.fn();
    const detach = watchNativeVoiceAnswer(45, {
      conversationId: 'conversation',
      clientRequestId: 'request',
      onAnswer,
      onError,
    });
    try {
      acknowledgeNativeVoiceStart(45, 'conversation', 'request', 123);
      acknowledgeNativeVoiceAnswer(45, 'conversation', 'request', 124, [
        { responseMessageId: 'wrong-generation', partIndex: 0 },
      ]);
      expect(onAnswer).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'VOICE_NATIVE_GENERATION_MISMATCH' }),
      );
      expect(needsNativeVoiceAnswer(45, 'request')).toBe(true);
      acknowledgeNativeVoiceAnswer(45, 'conversation', 'request', 123, [
        { responseMessageId: 'exact-answer', partIndex: 0 },
      ]);
      expect(onAnswer).toHaveBeenCalledTimes(1);
      expect(onAnswer).toHaveBeenCalledWith({
        conversationId: 'conversation',
        generationCreatedAt: 123,
        responseMessageId: 'exact-answer',
        partIndex: 0,
      });
    } finally {
      detach();
    }
  });
  it('reports only the exact request server epoch before main-answer selection', () => {
    const onStarted = jest.fn();
    const detach = watchNativeVoiceAnswer(15, {
      conversationId: 'conversation',
      clientRequestId: 'request',
      onStarted,
      onAnswer: jest.fn(),
      onError: jest.fn(),
    });
    acknowledgeNativeVoiceStart(15, 'conversation', 'other', 123);
    acknowledgeNativeVoiceStart(15, 'other', 'request', 123);
    acknowledgeNativeVoiceStart(15, 'conversation', 'request', undefined);
    expect(onStarted).not.toHaveBeenCalled();
    acknowledgeNativeVoiceStart(15, 'conversation', 'request', 123);
    expect(onStarted).toHaveBeenCalledWith('conversation', 123);
    expect(needsNativeVoiceAnswer(15, 'request')).toBe(true);
    detach();
  });
  it('reports only a matching confirmed start denial and releases the pending observer', () => {
    const onStartDenied = jest.fn();
    watchNativeVoiceAnswer(16, {
      conversationId: 'conversation',
      clientRequestId: 'request',
      onStartDenied,
      onAnswer: jest.fn(),
      onError: jest.fn(),
    });
    acknowledgeNativeVoiceStartDenied(16, 'conversation', 'other');
    acknowledgeNativeVoiceStartDenied(16, 'other', 'request');
    expect(onStartDenied).not.toHaveBeenCalled();
    acknowledgeNativeVoiceStartDenied(16, 'conversation', 'request');
    expect(onStartDenied).toHaveBeenCalledTimes(1);
    expect(needsNativeVoiceAnswer(16, 'request')).toBe(false);
  });
  it('binds once to the exact request, conversation, server epoch and actual part index', () => {
    const onAnswer = jest.fn();
    const detach = watchNativeVoiceAnswer(12, {
      conversationId: 'conversation',
      clientRequestId: 'request',
      onAnswer,
      onError: jest.fn(),
    });
    expect(needsNativeVoiceAnswer(12, 'other')).toBe(false);
    acknowledgeNativeVoiceAnswer(12, 'other', 'request', 123, [
      { responseMessageId: 'response', partIndex: 2 },
    ]);
    acknowledgeNativeVoiceAnswer(12, 'conversation', 'other', 123, [
      { responseMessageId: 'response', partIndex: 2 },
    ]);
    acknowledgeNativeVoiceAnswer(12, 'conversation', 'request', undefined, [
      { responseMessageId: 'response', partIndex: 2 },
    ]);
    expect(onAnswer).not.toHaveBeenCalled();
    acknowledgeNativeVoiceAnswer(12, 'conversation', 'request', 123, [
      { responseMessageId: 'response', partIndex: 2 },
    ]);
    expect(onAnswer).toHaveBeenCalledWith({
      conversationId: 'conversation',
      generationCreatedAt: 123,
      responseMessageId: 'response',
      partIndex: 2,
    });
    expect(needsNativeVoiceAnswer(12, 'request')).toBe(false);
    detach();
  });

  it('detaches cancelled pending requests before an answer can arrive', () => {
    const onAnswer = jest.fn();
    watchNativeVoiceAnswer(13, {
      conversationId: 'conversation',
      clientRequestId: 'request',
      onAnswer,
      onError: jest.fn(),
    })();
    acknowledgeNativeVoiceAnswer(13, 'conversation', 'request', 123, [
      { responseMessageId: 'response', partIndex: 0 },
    ]);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('reports callback failure without throwing into the native stream', () => {
    const onError = jest.fn();
    const failure = new Error('failed');
    watchNativeVoiceAnswer(14, {
      conversationId: 'conversation',
      clientRequestId: 'request',
      onAnswer: () => {
        throw failure;
      },
      onError,
    });
    expect(() =>
      acknowledgeNativeVoiceAnswer(14, 'conversation', 'request', 123, [
        { responseMessageId: 'response', partIndex: 0 },
      ]),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledWith(failure);
  });
});
