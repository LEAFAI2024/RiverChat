import { createVoiceHandoffParent, createVoiceHandoffStartGate } from './handoff';
import { createVoiceSession } from './session';

const sessionId = 'a5c73ba1-3cc9-416b-8765-7c45d43ca68a';
const conversationId = 'adb71639-aecd-5fe0-83e8-4b6fa2af8b83';
const requestId = '9cedc683-e545-4cbc-9514-17dd3f7060a2';
const closeId = 'e892b28f-88bf-412a-891d-41af1b881e66';

it('starts admission only for a trusted child request and aborts a pending request on cancel', async () => {
  let receive: (event: MessageEvent) => void = () => undefined;
  const child = { postMessage: jest.fn() } as unknown as Window;
  const host = {
    location: { origin: 'http://127.0.0.1:33090' },
    addEventListener: (_name: string, listener: EventListener) => {
      receive = listener as (event: MessageEvent) => void;
    },
    removeEventListener: jest.fn(),
  } as unknown as Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'>;
  const onRequest = jest.fn(
    (_id: string, _signal: AbortSignal) => new Promise<void>(() => undefined),
  );
  const onCancel = jest.fn();
  const gate = createVoiceHandoffStartGate({ child, host, onRequest, onCancel });
  const data = { protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId };
  receive({ origin: 'http://localhost:3200', source: child, data } as MessageEvent);
  expect(onRequest).not.toHaveBeenCalled();
  receive({ origin: 'http://localhost:33090', source: child, data } as MessageEvent);
  await Promise.resolve();
  expect(onRequest).toHaveBeenCalledTimes(1);
  const signal = onRequest.mock.calls[0][1];
  receive({
    origin: 'http://localhost:33090',
    source: child,
    data: { protocol: 1, type: 'leaf.voice.handoff.cancel.v1', requestId },
  } as MessageEvent);
  expect(signal.aborted).toBe(true);
  expect(onCancel).toHaveBeenCalledTimes(1);
  gate.dispose();
});

it('does not start admission when cancellation arrives before its callback runs', async () => {
  let receive: (event: MessageEvent) => void = () => undefined;
  const child = { postMessage: jest.fn() } as unknown as Window;
  const host = {
    location: { origin: 'http://127.0.0.1:33090' },
    addEventListener: (_name: string, listener: EventListener) => {
      receive = listener as (event: MessageEvent) => void;
    },
    removeEventListener: jest.fn(),
  } as unknown as Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'>;
  const onRequest = jest.fn().mockResolvedValue(undefined);
  const onCancel = jest.fn();
  const gate = createVoiceHandoffStartGate({ child, host, onRequest, onCancel });
  const send = (type: string) =>
    receive({
      origin: 'http://localhost:33090',
      source: child,
      data: { protocol: 1, type, requestId },
    } as MessageEvent);
  send('leaf.voice.handoff.request.v1');
  send('leaf.voice.handoff.cancel.v1');
  await Promise.resolve();
  expect(onRequest).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledTimes(1);
  gate.dispose();
});

it('aborts pending admission on timeout and cancels only once after a late completion', async () => {
  jest.useFakeTimers();
  try {
    let receive: (event: MessageEvent) => void = () => undefined;
    let finish!: () => void;
    let signal!: AbortSignal;
    const child = { postMessage: jest.fn() } as unknown as Window;
    const host = {
      location: { origin: 'http://127.0.0.1:33090' },
      addEventListener: (_name: string, listener: EventListener) => {
        receive = listener as (event: MessageEvent) => void;
      },
      removeEventListener: jest.fn(),
    } as unknown as Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'>;
    const onCancel = jest.fn();
    const gate = createVoiceHandoffStartGate({
      child,
      host,
      timeoutMs: 15000,
      onCancel,
      onRequest: async (_id, currentSignal) => {
        signal = currentSignal;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
    });
    receive({
      origin: 'http://localhost:33090',
      source: child,
      data: { protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId },
    } as MessageEvent);
    await Promise.resolve();
    jest.advanceTimersByTime(15000);
    expect(signal.aborted).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
    finish();
    await Promise.resolve();
    expect(onCancel).toHaveBeenCalledTimes(1);
    gate.dispose();
  } finally {
    jest.useRealTimers();
  }
});

function setup() {
  let receive: (event: MessageEvent) => void = () => undefined;
  const child = { postMessage: jest.fn() } as unknown as Window;
  const host = {
    location: { origin: 'http://127.0.0.1:33090' },
    addEventListener: (_name: string, listener: EventListener) => {
      receive = listener as (event: MessageEvent) => void;
    },
    removeEventListener: jest.fn(),
  } as unknown as Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'>;
  const onTurn = jest.fn().mockResolvedValue(undefined);
  const onCancel = jest.fn().mockResolvedValue(undefined);
  const onReady = jest.fn();
  const onClose = jest.fn();
  const onMediaClosed = jest.fn();
  const onMediaStatus = jest.fn();
  const onMediaError = jest.fn();
  const onSessionError = jest.fn();
  const parent = createVoiceHandoffParent({
    child,
    host,
    onTurn,
    onCancel,
    onReady,
    onClose,
    onMediaClosed,
    onMediaStatus,
    onMediaError,
    onSessionError,
    grant: {
      voiceSessionId: sessionId,
      conversationId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      serverUrl: 'ws://127.0.0.1:17884',
      participantToken: 'token',
    },
  });
  const send = (data: object, origin = 'http://localhost:33090', source: unknown = child) =>
    receive({ origin, source, data } as MessageEvent);
  const bound = { protocol: 1, voiceSessionId: sessionId, conversationId };
  return {
    parent,
    child,
    send,
    bound,
    onTurn,
    onCancel,
    onReady,
    onClose,
    onMediaClosed,
    onMediaStatus,
    onMediaError,
    onSessionError,
  };
}

it('does not send a grant after a stop before the child requests one', () => {
  const { parent, child, send } = setup();
  parent.stop(closeId);
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  expect(
    (child.postMessage as jest.Mock).mock.calls.some(
      ([message]) => message.type === 'leaf.voice.handoff.grant.v1',
    ),
  ).toBe(false);
  expect(child.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'leaf.voice.handoff.cancel.v1', requestId }),
    'http://localhost:33090',
  );
  parent.dispose();
});

it('reconciles the admission once when the matching child cancels its grant', () => {
  const { parent, send, onClose } = setup();
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  send({ protocol: 1, type: 'leaf.voice.handoff.cancel.v1', requestId: closeId });
  expect(onClose).not.toHaveBeenCalled();
  send({ protocol: 1, type: 'leaf.voice.handoff.cancel.v1', requestId });
  send({ protocol: 1, type: 'leaf.voice.handoff.cancel.v1', requestId });
  expect(onClose).toHaveBeenCalledTimes(1);
  parent.dispose();
});

it('closes the existing admission when a granted child cancels', async () => {
  const closeServer = jest.fn().mockResolvedValue(undefined);
  const disposeMedia = jest.fn().mockResolvedValue(undefined);
  const context = {
    principalId: 'user',
    groupId: 'group',
    conversationId,
    agentId: 'agent',
    endpoint: 'agents',
    model: 'model',
  };
  const session = createVoiceSession(
    context,
    {
      create: async (_context, _signal, admissionRequestId) => ({
        sessionId,
        requestId: admissionRequestId,
        contextRef: conversationId,
        expiresAt: Date.now() + 60000,
      }),
      join: async () => ({
        sessionId,
        contextRef: conversationId,
        serverUrl: 'ws://127.0.0.1:17884',
        token: 'token',
      }),
      close: closeServer,
      connect: async () => undefined,
      ready: async () => undefined,
      startMicrophone: async () => undefined,
      stopNative: async () => undefined,
      disposeMedia,
    },
    1000,
  );
  await session.start();
  let receive: (event: MessageEvent) => void = () => undefined;
  let cleanup: Promise<void> | undefined;
  const child = { postMessage: jest.fn() } as unknown as Window;
  const host = {
    location: { origin: 'http://127.0.0.1:33090' },
    addEventListener: (_name: string, listener: EventListener) => {
      receive = listener as (event: MessageEvent) => void;
    },
    removeEventListener: jest.fn(),
  } as unknown as Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'>;
  const parent = createVoiceHandoffParent({
    child,
    host,
    grant: {
      voiceSessionId: sessionId,
      conversationId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      serverUrl: 'ws://127.0.0.1:17884',
      participantToken: 'token',
    },
    onTurn: async () => undefined,
    onCancel: async () => undefined,
    onReady: () => undefined,
    onClose: () => {
      cleanup = session.close();
    },
    onMediaClosed: () => undefined,
    onMediaStatus: () => undefined,
    onMediaError: () => undefined,
    onSessionError: () => undefined,
  });
  const send = (data: object) =>
    receive({ origin: 'http://localhost:33090', source: child, data } as MessageEvent);
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  send({ protocol: 1, type: 'leaf.voice.handoff.cancel.v1', requestId });
  expect(cleanup).toBeDefined();
  await cleanup;
  expect(disposeMedia).toHaveBeenCalled();
  expect(closeServer).toHaveBeenCalledTimes(1);
  expect(closeServer).toHaveBeenCalledWith(sessionId);
  expect(session.isReleased()).toBe(true);
  parent.dispose();
});

it('correlates a child close that crosses a parent stop', () => {
  const { parent, send, bound, onClose, onMediaClosed } = setup();
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  parent.stop(closeId);
  send({ ...bound, type: 'leaf.voice.session.close.request.v1', closeRequestId: requestId });
  send({
    ...bound,
    type: 'leaf.voice.session.media.closed.v1',
    closeRequestId: requestId,
    mediaClosed: true,
    bridgeDisposed: true,
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(onMediaClosed).not.toHaveBeenCalled();
  send({
    ...bound,
    type: 'leaf.voice.session.media.closed.v1',
    closeRequestId: closeId,
    mediaClosed: true,
    bridgeDisposed: true,
  });
  expect(onMediaClosed).toHaveBeenCalledWith({
    closeRequestId: closeId,
    mediaClosed: true,
    bridgeDisposed: true,
  });
  parent.dispose();
});

it('only grants once to the exact expected child and origin', () => {
  const { parent, child, send } = setup();
  const request = { protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId };
  send(request, 'http://localhost:3200');
  send(request, 'http://localhost:33090', {});
  expect(child.postMessage).not.toHaveBeenCalled();
  send(request);
  send(request);
  expect(child.postMessage).toHaveBeenCalledTimes(1);
  expect(child.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'leaf.voice.handoff.grant.v1', requestId }),
    'http://localhost:33090',
  );
  parent.dispose();
});

it('preserves the Engine turn and requires matching session, conversation and readiness', async () => {
  const { parent, send, bound, onTurn } = setup();
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  const request = {
    contract_version: '1',
    type: 'turn.request',
    voice_session_id: sessionId,
    request_id: requestId,
    platform_context_ref: conversationId,
    text: '  hello  ',
  };
  send({ ...bound, type: 'leaf.voice.turn.request.v1', request });
  expect(onTurn).not.toHaveBeenCalled();
  send({ ...bound, type: 'leaf.voice.session.ready.v1' });
  send({ ...bound, conversationId: closeId, type: 'leaf.voice.turn.request.v1', request });
  expect(onTurn).not.toHaveBeenCalled();
  send({ ...bound, type: 'leaf.voice.turn.request.v1', request });
  expect(onTurn).toHaveBeenCalledWith(request);
  await Promise.resolve();
  parent.dispose();
});

it('correlates Engine acknowledgements and close receipts', async () => {
  const { parent, child, send, bound, onClose, onMediaClosed } = setup();
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  send({ ...bound, type: 'leaf.voice.session.ready.v1' });
  send({
    ...bound,
    type: 'leaf.voice.turn.request.v1',
    request: {
      contract_version: '1',
      type: 'turn.request',
      voice_session_id: sessionId,
      request_id: requestId,
      platform_context_ref: conversationId,
      text: 'hello',
    },
  });
  await Promise.resolve();
  const pending = parent.bridge.accept(requestId, 'generation');
  await Promise.resolve();
  const message = (child.postMessage as jest.Mock).mock.calls.find(
    ([entry]) => entry.command === 'accept',
  )[0];
  send({
    ...bound,
    type: 'leaf.voice.turn.command.result.v1',
    commandId: message.commandId,
    requestId,
    success: true,
  });
  await expect(pending).resolves.toBeUndefined();
  send({ ...bound, type: 'leaf.voice.session.close.request.v1', closeRequestId: closeId });
  send({
    ...bound,
    type: 'leaf.voice.session.media.closed.v1',
    closeRequestId: requestId,
    mediaClosed: true,
    bridgeDisposed: true,
  });
  expect(onMediaClosed).not.toHaveBeenCalled();
  send({
    ...bound,
    type: 'leaf.voice.session.media.closed.v1',
    closeRequestId: closeId,
    mediaClosed: false,
    bridgeDisposed: true,
  });
  expect(onClose).toHaveBeenCalledWith(closeId);
  expect(onMediaClosed).toHaveBeenCalledWith({
    closeRequestId: closeId,
    mediaClosed: false,
    bridgeDisposed: true,
  });
  send({
    ...bound,
    type: 'leaf.voice.session.media.closed.v1',
    closeRequestId: closeId,
    mediaClosed: true,
    bridgeDisposed: true,
  });
  expect(onMediaClosed).toHaveBeenLastCalledWith({
    closeRequestId: closeId,
    mediaClosed: true,
    bridgeDisposed: true,
  });
  parent.dispose();
});

it('sends each command only after the preceding command is acknowledged', async () => {
  const { parent, child, send, bound } = setup();
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  send({ ...bound, type: 'leaf.voice.session.ready.v1' });
  send({
    ...bound,
    type: 'leaf.voice.turn.request.v1',
    request: {
      contract_version: '1',
      type: 'turn.request',
      voice_session_id: sessionId,
      request_id: requestId,
      platform_context_ref: conversationId,
      text: 'hello',
    },
  });
  await Promise.resolve();
  const before = (child.postMessage as jest.Mock).mock.calls.length;
  const first = parent.bridge.accept(requestId, 'generation');
  const second = parent.bridge.delta(requestId, 'hello');
  await Promise.resolve();
  expect(child.postMessage).toHaveBeenCalledTimes(before + 1);
  const firstCommand = (child.postMessage as jest.Mock).mock.calls.find(
    ([entry]) => entry.command === 'accept',
  )[0];
  send({
    ...bound,
    type: 'leaf.voice.turn.command.result.v1',
    commandId: firstCommand.commandId,
    requestId,
    success: true,
  });
  await first;
  await Promise.resolve();
  expect(child.postMessage).toHaveBeenCalledTimes(before + 2);
  const secondCommand = (child.postMessage as jest.Mock).mock.calls.find(
    ([entry]) => entry.command === 'delta',
  )[0];
  expect(secondCommand.command).toBe('delta');
  send({
    ...bound,
    type: 'leaf.voice.turn.command.result.v1',
    commandId: secondCommand.commandId,
    requestId,
    success: true,
  });
  await expect(second).resolves.toBeUndefined();
  parent.dispose();
});

it('does not forward a second turn or further commands after a failed acknowledgement', async () => {
  const { parent, child, send, bound, onTurn } = setup();
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  send({ ...bound, type: 'leaf.voice.session.ready.v1' });
  const request = {
    contract_version: '1',
    type: 'turn.request',
    voice_session_id: sessionId,
    request_id: requestId,
    platform_context_ref: conversationId,
    text: 'hello',
  };
  send({ ...bound, type: 'leaf.voice.turn.request.v1', request });
  send({ ...bound, type: 'leaf.voice.turn.request.v1', request });
  expect(onTurn).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  const first = parent.bridge.accept(requestId, 'generation');
  await Promise.resolve();
  const sent = (child.postMessage as jest.Mock).mock.calls.find(
    ([message]) => message.command === 'accept',
  )[0];
  send({
    ...bound,
    type: 'leaf.voice.turn.command.result.v1',
    commandId: sent.commandId,
    requestId,
    success: false,
  });
  await expect(first).rejects.toThrow('VOICE_ENGINE_COMMAND_FAILED');
  await expect(parent.bridge.delta(requestId, 'hello')).rejects.toThrow('VOICE_HANDOFF_NOT_READY');
  parent.dispose();
});

it('treats worker readiness and validated media status as separate events', () => {
  const { parent, send, bound, onReady, onMediaStatus, onMediaError } = setup();
  send({ protocol: 1, type: 'leaf.voice.handoff.request.v1', requestId });
  const media = {
    connected: true,
    microphonePublished: true,
    microphoneEnabled: true,
    agentAudioSubscribed: true,
    audioPlaybackAllowed: false,
  };
  send({ ...bound, type: 'leaf.voice.media.status.v1', ...media });
  expect(onMediaStatus).not.toHaveBeenCalled();
  send({ ...bound, type: 'leaf.voice.session.ready.v1' });
  expect(onReady).toHaveBeenCalledTimes(1);
  expect(onMediaStatus).not.toHaveBeenCalled();
  send({ ...bound, type: 'leaf.voice.media.status.v1', ...media, connected: 'true' });
  expect(onMediaStatus).not.toHaveBeenCalled();
  send({ ...bound, type: 'leaf.voice.media.status.v1', ...media });
  expect(onMediaStatus).toHaveBeenCalledWith(media);
  send({ ...bound, type: 'leaf.voice.media.error.v1', errorCode: 'MEDIA_DEVICE_FAILED' });
  expect(onMediaError).toHaveBeenCalledTimes(1);
  parent.dispose();
});
