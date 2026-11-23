import { createHandoffMedia } from './handoffMedia';
import type { VoiceContext } from './binding';

const requestId = '9cedc683-e545-4cbc-9514-17dd3f7060a2';
const closeId = 'e892b28f-88bf-412a-891d-41af1b881e66';
const context: VoiceContext = {
  principalId: 'p',
  groupId: 'g',
  conversationId: 'c',
  agentId: null,
  model: 'm',
  endpoint: 'x',
};
const grant = {
  sessionId: 's',
  contextRef: 'c',
  serverUrl: 'ws://127.0.0.1:17884',
  token: 'token',
};
const status = {
  connected: true,
  microphonePublished: true,
  microphoneEnabled: true,
  agentAudioSubscribed: false,
  audioPlaybackAllowed: false,
};
function setup() {
  let events!: Parameters<Parameters<typeof createHandoffMedia>[0]['createParent']>[2];
  const parent = {
    grantRequest: jest.fn((_id: string) => true),
    stop: jest.fn((_id: string) => undefined),
  };
  const onClose = jest.fn();
  const createParent = jest.fn(
    (_grant: typeof grant, _context: VoiceContext, callbacks: typeof events) => {
      events = callbacks;
      return parent;
    },
  );
  const media = createHandoffMedia({ requestId, createParent, onClose, timeoutMs: 100 });
  return { ...media, parent, onClose, createParent, events: () => events };
}
const signal = () => new AbortController().signal;

it('binds the exact grant and request, caches readiness and waits for published enabled microphone', async () => {
  const f = setup();
  await f.ports.connect(grant, context, signal());
  expect(f.createParent).toHaveBeenCalledWith(grant, context, expect.any(Object));
  expect(f.parent.grantRequest).toHaveBeenCalledWith(requestId);
  f.events().onReady();
  await f.ports.ready(signal());
  let finished = false;
  const mic = f.ports.startMicrophone(signal()).then(() => {
    finished = true;
  });
  f.events().onMediaStatus({ ...status, microphoneEnabled: false });
  await Promise.resolve();
  expect(finished).toBe(false);
  f.events().onMediaStatus(status);
  await mic;
  expect(finished).toBe(true);
});

it('rejects aborted and closed waits and fences late readiness and status', async () => {
  const f = setup();
  await f.ports.connect(grant, context, signal());
  const controller = new AbortController();
  const waiting = f.ports.ready(controller.signal);
  controller.abort();
  await expect(waiting).rejects.toThrow('VOICE_SESSION_ENDED');
  const closing = f.ports.disposeMedia();
  f.events().onReady();
  f.events().onMediaStatus(status);
  await expect(f.ports.startMicrophone(signal())).rejects.toThrow('VOICE_SESSION_ENDED');
  const id = f.parent.stop.mock.calls[0][0];
  f.events().onMediaClosed({ closeRequestId: id, mediaClosed: true, bridgeDisposed: true });
  await closing;
});

it('retries a timed-out cleanup and requires a new matching successful receipt', async () => {
  jest.useFakeTimers();
  try {
    const f = setup();
    await f.ports.connect(grant, context, signal());
    const first = f.ports.disposeMedia();
    expect(f.ports.disposeMedia()).toBe(first);
    const outcome = expect(first).rejects.toThrow('VOICE_MEDIA_CLEANUP_TIMEOUT');
    f.events().onMediaClosed({ closeRequestId: closeId, mediaClosed: true, bridgeDisposed: true });
    jest.advanceTimersByTime(100);
    await outcome;
    const id = f.parent.stop.mock.calls[0][0];
    f.events().onMediaClosed({ closeRequestId: id, mediaClosed: true, bridgeDisposed: true });
    const retry = f.ports.disposeMedia();
    expect(f.parent.stop).toHaveBeenCalledTimes(2);
    expect(f.parent.stop).toHaveBeenLastCalledWith(id);
    f.events().onMediaClosed({ closeRequestId: closeId, mediaClosed: true, bridgeDisposed: true });
    f.events().onMediaClosed({ closeRequestId: id, mediaClosed: true, bridgeDisposed: true });
    await expect(retry).resolves.toBeUndefined();
    await f.ports.disposeMedia();
    expect(f.parent.stop).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it('still fails when a retry receives no receipt', async () => {
  jest.useFakeTimers();
  try {
    const f = setup();
    await f.ports.connect(grant, context, signal());
    const first = expect(f.ports.disposeMedia()).rejects.toThrow('VOICE_MEDIA_CLEANUP_TIMEOUT');
    jest.advanceTimersByTime(100);
    await first;
    const retry = expect(f.ports.disposeMedia()).rejects.toThrow('VOICE_MEDIA_CLEANUP_TIMEOUT');
    jest.advanceTimersByTime(100);
    await retry;
    expect(f.parent.stop).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it.each([
  [false, true],
  [true, false],
])('rejects incomplete cleanup %s %s', async (mediaClosed, bridgeDisposed) => {
  const f = setup();
  await f.ports.connect(grant, context, signal());
  const cleanup = f.ports.disposeMedia();
  const id = f.parent.stop.mock.calls[0][0];
  f.events().onMediaClosed({ closeRequestId: id, mediaClosed, bridgeDisposed });
  await expect(cleanup).rejects.toThrow('VOICE_MEDIA_CLEANUP_FAILED');
  const retry = f.ports.disposeMedia();
  expect(f.parent.stop).toHaveBeenCalledTimes(2);
  f.events().onMediaClosed({ closeRequestId: id, mediaClosed: true, bridgeDisposed: true });
  await expect(retry).resolves.toBeUndefined();
});

it('caches child-initiated close receipt before session cleanup', async () => {
  const f = setup();
  await f.ports.connect(grant, context, signal());
  f.events().onClose(closeId);
  f.events().onMediaClosed({ closeRequestId: closeId, mediaClosed: true, bridgeDisposed: true });
  await f.ports.disposeMedia();
  expect(f.onClose).toHaveBeenCalledTimes(1);
});

it('fails grant rejection and session errors without pretending readiness', async () => {
  const f = setup();
  f.parent.grantRequest.mockReturnValue(false);
  await expect(f.ports.connect(grant, context, signal())).rejects.toThrow(
    'VOICE_HANDOFF_GRANT_FAILED',
  );
  await expect(f.ports.ready(signal())).rejects.toThrow('VOICE_HANDOFF_GRANT_FAILED');
  const g = setup();
  await g.ports.connect(grant, context, signal());
  const waiting = g.ports.ready(signal());
  g.events().onSessionError();
  await expect(waiting).rejects.toThrow('VOICE_HANDOFF_SESSION_FAILED');
});

it('times out microphone startup and fences late media status', async () => {
  jest.useFakeTimers();
  try {
    const f = setup();
    await f.ports.connect(grant, context, signal());
    f.events().onReady();
    const start = f.ports.startMicrophone(signal());
    const outcome = expect(start).rejects.toThrow('VOICE_HANDOFF_MICROPHONE_TIMEOUT');
    jest.advanceTimersByTime(100);
    await outcome;
    f.events().onMediaStatus(status);
    await expect(f.ports.startMicrophone(signal())).rejects.toThrow(
      'VOICE_HANDOFF_MICROPHONE_TIMEOUT',
    );
  } finally {
    jest.useRealTimers();
  }
});
