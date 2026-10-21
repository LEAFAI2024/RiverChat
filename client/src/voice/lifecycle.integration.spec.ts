import { VoiceTurnError } from '@leaf/voice-text-bridge';
import { Room, RoomEvent, ConnectionState, Track } from 'livekit-client';
import { ContentTypes, request as httpRequest } from 'librechat-data-provider';
import type {
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  TextStreamHandler,
  TextStreamReader,
} from 'livekit-client';
import type { TurnRequest } from '@leaf/voice-text-bridge';
import type { TMessage } from 'librechat-data-provider';
import {
  acknowledgeNativeVoiceStart,
  acknowledgeNativeVoiceAnswer,
  forwardNativeVoice,
  finishNativeVoice,
  stopNativeVoice,
} from './native';
import { createVoiceRequests } from './requests';
import { createVoiceSession } from './session';
import { createVoiceRoom } from './room';

const context = {
  principalId: 'user',
  groupId: '764',
  conversationId: 'conversation',
  agentId: 'agent',
  endpoint: 'agents',
  model: 'model',
};
const grant = {
  sessionId: 'session',
  contextRef: 'conversation',
  serverUrl: 'ws://127.0.0.1:17884',
  token: 'offline-boundary-only',
};
const settle = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};
const request = (id: string): TurnRequest => ({
  contract_version: '1',
  type: 'turn.request',
  voice_session_id: 'session',
  request_id: id,
  platform_context_ref: 'conversation',
  text: `Question ${id}`,
});
const answer = (id: string): TMessage => ({
  messageId: `answer-${id}`,
  conversationId: 'conversation',
  parentMessageId: id,
  sender: 'Assistant',
  isCreatedByUser: false,
  text: `Answer ${id}`,
  content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: `Answer ${id}` }],
});

// Only transport, server admission and browser media boundaries are controlled.
// Room/SDK dispatch, request admission, native correlation and session cleanup are real.
function setup(index: number) {
  const room = new Room();
  jest.spyOn(room, 'connect').mockResolvedValue(undefined);
  jest.spyOn(room, 'startAudio').mockResolvedValue(undefined);
  const disconnect = jest.spyOn(room, 'disconnect').mockResolvedValue(undefined);
  Object.defineProperty(room, 'state', { configurable: true, value: ConnectionState.Connected });
  jest.spyOn(room, 'canPlaybackAudio', 'get').mockReturnValue(true);
  const handlers = new Map<string, TextStreamHandler>();
  jest.spyOn(room, 'registerTextStreamHandler').mockImplementation((topic, handler) => {
    handlers.set(topic, handler);
  });
  jest.spyOn(room, 'unregisterTextStreamHandler').mockImplementation((topic) => {
    handlers.delete(topic);
  });
  const receive = (event: object, topic = 'leaf.voice.v1') => {
    const reader = {
      withAbortSignal: () => reader,
      async *[Symbol.asyncIterator]() {
        yield JSON.stringify(event);
      },
    };
    handlers.get(topic)?.(reader as unknown as TextStreamReader, { identity: 'agent' });
  };
  const outgoing: Array<{
    type: string;
    request_id: string;
    text?: string;
    generation_ref?: string;
  }> = [];
  jest.spyOn(room.localParticipant, 'sendText').mockImplementation(async (text) => {
    const event = JSON.parse(text) as (typeof outgoing)[number];
    outgoing.push(event);
    const results: { [key: string]: string } = {
      'turn.accepted': 'ACCEPTED',
      'answer.delta': 'DELTA_ACCEPTED',
      'answer.completed': 'COMPLETED',
      'turn.rejected': 'TURN_REJECTED',
      'answer.failed': 'ANSWER_FAILED',
    };
    receive({
      contract_version: '1',
      voice_session_id: 'session',
      type: 'event.result',
      request_id: event.request_id,
      event_type: event.type,
      result: results[event.type],
    });
    return {} as Awaited<ReturnType<typeof room.localParticipant.sendText>>;
  });
  const errors: Error[] = [];
  const captions = { update: jest.fn(), fail: jest.fn() };
  const captionReader = {
    info: { attributes: { 'lk.segment_id': 'offline-caption', 'lk.transcription_final': 'true' } },
    withAbortSignal: () => ({
      async *[Symbol.asyncIterator]() {
        yield 'Live caption while busy';
      },
    }),
  };
  const ask = jest.fn(() => undefined);
  const cancelNative = jest.fn(
    async (_generation: { conversationId: string; generationCreatedAt: number }): Promise<void> =>
      undefined,
  );
  let flow!: ReturnType<typeof createVoiceRequests>;
  const voice = createVoiceRoom(
    document.createElement('audio'),
    {
      onReady: () => undefined,
      onTurn: (event) => flow.onTurn(event),
      onCancel: (id) => flow.onCancel(id),
      onError: (error) => errors.push(error),
    },
    1000,
    () => room,
    undefined,
    captions,
  );
  const capture = jest
    .spyOn(room.localParticipant, 'setMicrophoneEnabled')
    .mockResolvedValue(undefined);
  const serverClose = jest.fn(async (_id: string) => undefined);
  const session = createVoiceSession(
    context,
    {
      create: async () => ({
        sessionId: 'session',
        contextRef: 'conversation',
        expiresAt: Date.now() + 60000,
      }),
      join: async () => grant,
      close: serverClose,
      ...voice.ports,
      connect: async (...args) => {
        await voice.ports.connect(...args);
        const participant = {
          identity: 'agent',
          isAgent: true,
          audioTrackPublications: new Map(),
        } as RemoteParticipant;
        room.remoteParticipants.set('agent', participant);
        receive({ contract_version: '1', voice_session_id: 'session', type: 'session.ready' });
        await settle();
        const track = {
          kind: Track.Kind.Audio,
          attach: jest.fn(),
          detach: jest.fn(),
          mediaStreamTrack: { readyState: 'live' },
        } as unknown as RemoteTrack;
        room.emit(RoomEvent.TrackSubscribed, track, {} as RemoteTrackPublication, participant);
        const bridge = voice.getBridge();
        if (!bridge) throw new Error('TEST_BRIDGE_NOT_CREATED');
        flow = createVoiceRequests({
          index,
          conversationId: 'conversation',
          ask,
          bridge,
          cancelNative,
          onError: (error) => errors.push(error),
          timeoutMs: 1000,
        });
      },
      stopNative: () => flow.close(),
    },
    1000,
  );
  return {
    captions,
    caption: () =>
      handlers.get('lk.transcription')?.(captionReader as unknown as TextStreamReader, {
        identity: 'agent',
      }),
    room,
    voice,
    session,
    receive,
    outgoing,
    errors,
    ask,
    cancelNative,
    disconnect,
    capture,
    serverClose,
    flow: () => flow,
  };
}

beforeEach(() => {
  // The journal HTTP endpoint is an external boundary, just like server admission.
  jest.spyOn(httpRequest, 'post').mockImplementation(async (url, body) => {
    if (typeof url !== 'string' || !url.endsWith('/voice/admission/session/events')) {
      throw new Error('UNEXPECTED_TEST_HTTP_REQUEST');
    }
    const batch = body as { conversation_id: string; events: object[] };
    if (batch.conversation_id !== context.conversationId) {
      throw new Error('UNEXPECTED_TEST_CONVERSATION');
    }
    return { stored: batch.events.length };
  });
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'holds the next question until old abort is confirmed and rejects it if unconfirmed (bound=%s, abortFails=%s)',
  async (bound, abortFails) => {
    const index = bound ? 901 : 902;
    const test = setup(index);
    await test.session.start();
    let finishAbort!: () => void;
    let failAbort!: (error: Error) => void;
    test.cancelNative.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          finishAbort = resolve;
          failAbort = reject;
        }),
    );
    test.receive(request('old'));
    await settle();
    if (bound) {
      acknowledgeNativeVoiceStart(index, 'conversation', 'old', 101);
      acknowledgeNativeVoiceAnswer(index, 'conversation', 'old', 101, [
        { responseMessageId: 'answer-old', partIndex: 0 },
      ]);
      await settle();
    }
    test.receive({
      contract_version: '1',
      voice_session_id: 'session',
      type: 'turn.cancel',
      request_id: 'old',
      ...(bound ? { generation_ref: 'old:101:0' } : {}),
    });
    await settle();
    test.receive(request('next'));
    await settle();
    expect(test.ask).toHaveBeenCalledTimes(1);
    expect(test.outgoing).not.toContainEqual(
      expect.objectContaining({ type: 'turn.accepted', request_id: 'next' }),
    );
    if (!bound) {
      acknowledgeNativeVoiceStart(index, 'conversation', 'old', 101);
      await settle();
    }
    expect(test.cancelNative).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conversation',
        generationCreatedAt: 101,
      }),
    );
    expect(test.cancelNative).toHaveBeenCalledTimes(1);
    const cause = new Error('Offline old generation abort rejected');
    if (abortFails) {
      failAbort(cause);
      await settle();
      expect(test.errors).toHaveLength(1);
      expect(test.errors[0]).toBeInstanceOf(VoiceTurnError);
      expect(test.errors[0]).toMatchObject({
        message: 'VOICE_NATIVE_CANCELLATION_FAILED',
        requestId: 'old',
        cause,
      });
      expect(test.ask).toHaveBeenCalledTimes(1);
      expect(test.outgoing).toContainEqual(
        expect.objectContaining({ type: 'turn.rejected', request_id: 'next' }),
      );
      test.receive(request('later'));
      await settle();
      expect(test.ask).toHaveBeenCalledTimes(1);
      expect(test.outgoing).toContainEqual(
        expect.objectContaining({ type: 'turn.rejected', request_id: 'later' }),
      );
    } else {
      finishAbort();
      await settle();
      expect(test.errors).toEqual([]);
      expect(test.ask).toHaveBeenCalledTimes(2);
      acknowledgeNativeVoiceStart(index, 'conversation', 'next', 102);
      acknowledgeNativeVoiceAnswer(index, 'conversation', 'next', 102, [
        { responseMessageId: 'answer-next', partIndex: 0 },
      ]);
      await settle();
      expect(test.outgoing).toContainEqual(
        expect.objectContaining({ type: 'turn.accepted', request_id: 'next' }),
      );
      test.receive({
        contract_version: '1',
        voice_session_id: 'session',
        type: 'turn.cancel',
        request_id: 'old',
        ...(bound ? { generation_ref: 'old:101:0' } : {}),
      });
      stopNativeVoice(index, 'conversation', 101);
      forwardNativeVoice(index, 'conversation', 101, () => [answer('old')]);
      finishNativeVoice(index, 'conversation', 101, answer('old'), true);
      finishNativeVoice(index, 'conversation', 102, answer('next'), true);
      await settle();
      expect(test.outgoing).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'answer.delta',
            request_id: 'next',
            text: 'Answer next',
          }),
          expect.objectContaining({ type: 'answer.completed', request_id: 'next' }),
        ]),
      );
      expect(test.cancelNative).toHaveBeenCalledTimes(1);
    }
    expect(test.voice.getBridge()).toBeDefined();
    expect(test.session.getState()).toBe('ready');
    if (abortFails) {
      await expect(test.session.close()).rejects.toMatchObject({
        message: 'VOICE_SESSION_CLEANUP_FAILED',
        errors: [expect.objectContaining({ message: 'VOICE_NATIVE_CANCELLATION_FAILED' })],
      });
      expect(test.session.isReleased()).toBe(false);
    } else {
      await test.session.close();
      expect(test.session.getState()).toBe('closed');
      expect(test.session.isReleased()).toBe(true);
    }
    expect(test.capture).toHaveBeenCalledTimes(1);
  },
);

it('Off fences a queued question even when readiness arrives late', async () => {
  const test = setup(903);
  await test.session.start();
  test.flow().setNativeReady(false);
  test.receive(request('queued'));
  await settle();
  expect(test.ask).not.toHaveBeenCalled();
  await test.caption();
  expect(test.captions.update).toHaveBeenLastCalledWith({
    role: 'assistant',
    segmentId: 'offline-caption',
    text: 'Live caption while busy',
    final: true,
  });
  expect(test.ask).not.toHaveBeenCalled();
  await test.session.close();
  test.captions.update.mockClear();
  await test.caption();
  test.flow().setNativeReady(true);
  test.receive(request('after-off'));
  await settle();
  expect(test.ask).not.toHaveBeenCalled();
  expect(test.session.isMediaReleased()).toBe(true);
  expect(test.serverClose).toHaveBeenCalledWith('session');
  expect(test.errors).toHaveLength(1);
  expect(test.errors[0]).toBeInstanceOf(VoiceTurnError);
  expect(test.errors[0]).toMatchObject({
    message: 'VOICE_TURN_CANCELLED',
    requestId: 'queued',
    scope: 'turn',
  });
  expect(test.captions.update).not.toHaveBeenCalled();
  expect(test.captions.fail).not.toHaveBeenCalled();
});

it.each([false, true])(
  'Off retires a bound generation without sending into the closing bridge (abortFails=%s)',
  async (abortFails) => {
    const index = abortFails ? 906 : 905;
    const test = setup(index);
    await test.session.start();
    test.receive(request('active'));
    await settle();
    acknowledgeNativeVoiceStart(index, 'conversation', 'active', 103);
    acknowledgeNativeVoiceAnswer(index, 'conversation', 'active', 103, [
      { responseMessageId: 'answer-active', partIndex: 0 },
    ]);
    await settle();
    const cause = new Error('Offline native abort failed during Off');
    if (abortFails) test.cancelNative.mockRejectedValueOnce(cause);
    const closing = test.session.close();
    if (abortFails) {
      await expect(closing).rejects.toMatchObject({
        message: 'VOICE_SESSION_CLEANUP_FAILED',
        errors: [
          expect.objectContaining({
            message: 'VOICE_NATIVE_CANCELLATION_FAILED',
            requestId: 'active',
            cause,
          }),
        ],
      });
      expect(test.session.getState()).toBe('failed');
    } else {
      await closing;
      expect(test.session.getState()).toBe('closed');
    }
    expect(test.session.isMediaReleased()).toBe(true);
    expect(test.cancelNative).toHaveBeenCalledTimes(1);
    expect(test.cancelNative).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conversation', generationCreatedAt: 103 }),
    );
    expect(test.outgoing.map((event) => event.type)).toEqual(['turn.accepted']);
    expect(test.serverClose).toHaveBeenCalledWith('session');
    expect(test.errors).toEqual([]);
  },
);

it('benchmark close rejection propagates through real Room and Session, retaining original error and failed release', async () => {
  const originalContext = window.AudioContext;
  const originalStream = window.MediaStream;
  const cause = new DOMException('AudioContext close rejected', 'InvalidStateError');
  const node = { connect: jest.fn(), disconnect: jest.fn(), gain: { value: 0 }, fftSize: 512 };
  let rejectClose!: (error: Error) => void;
  const closing = new Promise<void>((_resolve, reject) => {
    rejectClose = reject;
  });
  const close = jest.fn(() => closing);
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => ({
      state: 'running',
      destination: {},
      createGain: () => node,
      createAnalyser: () => node,
      createMediaStreamSource: () => node,
      close,
    })),
  });
  Object.defineProperty(window, 'MediaStream', { configurable: true, value: jest.fn() });
  jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  try {
    const test = setup(904);
    await test.session.start();
    const first = test.session.close();
    expect(test.session.close()).toBe(first);
    let settled = false;
    const observed = first.catch((error: AggregateError) => {
      settled = true;
      return error;
    });
    await settle();
    expect(settled).toBe(false);
    expect(test.session.isMediaReleased()).toBe(false);
    rejectClose(cause);
    const failure = await observed;
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError)) throw new Error('TEST_CLEANUP_DID_NOT_FAIL');
    expect(failure.message).toBe('VOICE_SESSION_CLEANUP_FAILED');
    expect(failure.errors).toHaveLength(2);
    for (const roomError of failure.errors) {
      expect(roomError).toBeInstanceOf(AggregateError);
      expect(roomError.errors).toContain(cause);
    }
    expect(close).toHaveBeenCalledTimes(1);
    expect(test.disconnect).toHaveBeenCalledTimes(1);
    expect(test.serverClose).toHaveBeenCalledTimes(1);
    expect(test.session.getState()).toBe('failed');
    expect(test.session.isMediaReleased()).toBe(false);
    expect(
      info.mock.calls.some(
        ([, value]) => typeof value === 'string' && value.includes('room.dispose_complete'),
      ),
    ).toBe(false);
    await expect(test.session.close()).rejects.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
      errors: expect.arrayContaining([
        expect.objectContaining({
          message: 'VOICE_ROOM_CLEANUP_FAILED',
          errors: expect.arrayContaining([cause]),
        }),
      ]),
    });
    expect(test.disconnect).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: originalContext });
    Object.defineProperty(window, 'MediaStream', { configurable: true, value: originalStream });
  }
});
