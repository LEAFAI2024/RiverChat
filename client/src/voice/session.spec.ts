import { createVoiceSession } from './session';
import type { SessionPorts } from './session';

const context = {
  principalId: 'user',
  groupId: '764',
  conversationId: 'conversation',
  agentId: 'agent',
  endpoint: 'agents',
  model: 'model',
};
function setup() {
  const ports: SessionPorts = {
    create: jest.fn().mockResolvedValue({
      sessionId: 'sid',
      contextRef: 'conversation',
      expiresAt: Date.now() + 60000,
    }),
    join: jest.fn().mockResolvedValue({
      sessionId: 'sid',
      contextRef: 'conversation',
      serverUrl: 'ws://127.0.0.1:17884',
      token: 'test-only',
    }),
    close: jest.fn().mockResolvedValue(undefined),
    connect: jest.fn().mockResolvedValue(undefined),
    ready: jest.fn().mockResolvedValue(undefined),
    startMicrophone: jest.fn().mockResolvedValue(undefined),
    stopNative: jest.fn().mockResolvedValue(undefined),
    disposeMedia: jest.fn().mockResolvedValue(undefined),
  };
  return { ports, session: createVoiceSession(context, ports, 1000) };
}
it('retains an initial cleanup failure even if the late-resource pass succeeds', async () => {
  const { session, ports } = setup();
  await session.start();
  const cause = new Error('first media release unconfirmed');
  ports.disposeMedia = jest.fn().mockRejectedValueOnce(cause).mockResolvedValue(undefined);
  await expect(session.close()).rejects.toMatchObject({
    message: 'VOICE_SESSION_CLEANUP_FAILED',
    errors: [cause],
  });
  expect(session.isMediaReleased()).toBe(false);
  expect(ports.disposeMedia).toHaveBeenCalledTimes(2);
  expect(ports.close).toHaveBeenCalledWith('sid');
});
it('keeps the Room connected until the active native turn has stopped', async () => {
  const { session, ports } = setup();
  await session.start();
  let finishNative!: () => void;
  ports.stopNative = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        finishNative = resolve;
      }),
  );
  const closing = session.close();
  for (let i = 0; i < 4; i++) await Promise.resolve();
  expect(ports.stopNative).toHaveBeenCalledTimes(1);
  expect(ports.disposeMedia).not.toHaveBeenCalled();
  expect(ports.close).not.toHaveBeenCalled();
  finishNative();
  await closing;
  expect(ports.disposeMedia).toHaveBeenCalledTimes(2);
  expect(ports.close).toHaveBeenCalledWith('sid');
});
it('keeps the second cleanup pass for resources arriving after Off', async () => {
  const { session, ports } = setup();
  let finishConnect!: () => void;
  let resourcePresent = false;
  ports.connect = () =>
    new Promise<void>((resolve) => {
      finishConnect = () => {
        resourcePresent = true;
        resolve();
      };
    });
  ports.disposeMedia = jest.fn(async () => {
    resourcePresent = false;
  });
  const started = session.start();
  const rejected = started.catch((error: Error) => error);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  const closing = session.close();
  expect(session.close()).toBe(closing);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(ports.disposeMedia).toHaveBeenCalledTimes(1);
  finishConnect();
  await closing;
  expect(await rejected).toMatchObject({ message: 'VOICE_SESSION_ENDED' });
  expect(ports.disposeMedia).toHaveBeenCalledTimes(2);
  expect(resourcePresent).toBe(false);
  expect(ports.startMicrophone).not.toHaveBeenCalled();
  expect(session.isMediaReleased()).toBe(true);
});
it('does not acquire admission or microphone until an explicit start', async () => {
  const { session, ports } = setup();
  expect(ports.create).not.toHaveBeenCalled();
  expect(ports.startMicrophone).not.toHaveBeenCalled();
  await session.start();
  expect(session.getState()).toBe('ready');
  expect(ports.startMicrophone).toHaveBeenCalledTimes(1);
  await expect(session.start()).rejects.toThrow('ALREADY_STARTED');
  await session.close();
  await session.close();
  expect(ports.close).toHaveBeenCalledTimes(1);
});
it('closes a late admission when End occurs during create, without joining or opening microphone', async () => {
  const { session, ports } = setup();
  let resolve!: (value: Awaited<ReturnType<SessionPorts['create']>>) => void;
  ports.create = () =>
    new Promise((done) => {
      resolve = done;
    });
  const start = session.start();
  const rejected = start.then(
    () => 'unexpected success',
    (error: Error) => error.message,
  );
  const close = session.close();
  resolve({ sessionId: 'late', contextRef: 'conversation', expiresAt: Date.now() + 60000 });
  expect(await rejected).toBe('VOICE_SESSION_ENDED');
  await close;
  expect(ports.join).not.toHaveBeenCalled();
  expect(ports.startMicrophone).not.toHaveBeenCalled();
  expect(ports.close).toHaveBeenCalledWith('late');
});
it('waits for SDK ready before capture and closes when chat context changes', async () => {
  const { session, ports } = setup();
  let ready!: () => void;
  ports.ready = () =>
    new Promise((done) => {
      ready = done;
    });
  const start = session.start();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(ports.startMicrophone).not.toHaveBeenCalled();
  ready();
  await start;
  await session.updateContext({ ...context, conversationId: 'other' });
  expect(session.getState()).toBe('closed');
  expect(ports.stopNative).toHaveBeenCalledTimes(1);
});
it('rejects a mismatched grant and closes its exact admission without capture', async () => {
  const { session, ports } = setup();
  ports.join = jest.fn().mockResolvedValue({ sessionId: 'other', contextRef: 'conversation' });
  await expect(session.start()).rejects.toThrow('VOICE_JOIN_CONTEXT_MISMATCH');
  expect(session.getState()).toBe('failed');
  expect(ports.connect).not.toHaveBeenCalled();
  expect(ports.startMicrophone).not.toHaveBeenCalled();
  expect(ports.close).toHaveBeenCalledWith('sid');
});
it('attempts server close even when media disposal fails and reports cleanup failure', async () => {
  const { session, ports } = setup();
  await session.start();
  ports.disposeMedia = jest.fn().mockRejectedValue(new Error('dispose failed'));
  await expect(session.close()).rejects.toThrow('VOICE_SESSION_CLEANUP_FAILED');
  expect(ports.close).toHaveBeenCalledWith('sid');
  expect(session.getState()).toBe('failed');
  expect(session.isMediaReleased()).toBe(false);
});

it('retries local media cleanup on a later close without repeating server close', async () => {
  const { session, ports } = setup();
  await session.start();
  const cause = new Error('first media release unconfirmed');
  ports.disposeMedia = jest
    .fn()
    .mockRejectedValueOnce(cause)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined);

  await expect(session.close()).rejects.toMatchObject({
    message: 'VOICE_SESSION_CLEANUP_FAILED',
    errors: [cause],
  });
  expect(session.isMediaReleased()).toBe(false);
  expect(ports.close).toHaveBeenCalledTimes(1);

  await session.close();

  expect(ports.disposeMedia).toHaveBeenCalledTimes(4);
  expect(ports.close).toHaveBeenCalledTimes(1);
  expect(session.isMediaReleased()).toBe(true);
  expect(session.getState()).toBe('closed');
});

it('confirms local media release without claiming a failed native cancellation succeeded', async () => {
  const { session, ports } = setup();
  await session.start();
  ports.stopNative = jest.fn().mockRejectedValue(new Error('VOICE_CANCEL_UNCONFIRMED'));
  await expect(session.close()).rejects.toThrow('VOICE_SESSION_CLEANUP_FAILED');
  expect(session.isMediaReleased()).toBe(true);
  expect(session.getState()).toBe('failed');
  expect(ports.close).toHaveBeenCalledWith('sid');
  await expect(session.start()).rejects.toThrow('VOICE_SESSION_ALREADY_STARTED');
});

it('retries a failed server close without repeating a close that already succeeded', async () => {
  const { session, ports } = setup();
  await session.start();
  ports.close = jest
    .fn()
    .mockRejectedValueOnce(new Error('remote cleanup failed'))
    .mockResolvedValueOnce(undefined);
  await expect(session.close()).rejects.toThrow('VOICE_SESSION_CLEANUP_FAILED');
  expect(session.isMediaReleased()).toBe(true);
  expect(session.getState()).toBe('failed');
  await session.close();
  expect(ports.close).toHaveBeenCalledTimes(2);
  expect(ports.close).toHaveBeenCalledWith('sid');
  expect(ports.disposeMedia).toHaveBeenCalledTimes(4);
  expect(session.isMediaReleased()).toBe(true);
  expect(session.getState()).toBe('closed');
  await expect(session.start()).rejects.toThrow('VOICE_SESSION_ALREADY_STARTED');
  expect(ports.create).toHaveBeenCalledTimes(1);
});

it('End aborts a pending SDK ready wait and completes cleanup without capture', async () => {
  const { session, ports } = setup();
  ports.ready = (signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  const start = session.start();
  const rejected = start.then(
    () => 'unexpected success',
    (error: Error) => error.message,
  );
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await session.close();
  expect(await rejected).toBe('VOICE_SESSION_ENDED');
  expect(ports.startMicrophone).not.toHaveBeenCalled();
  expect(session.getState()).toBe('closed');
});

it('a missing SDK ready event times out and closes without opening microphone', async () => {
  jest.useFakeTimers();
  try {
    const { session, ports } = setup();
    ports.ready = () => new Promise(() => {});
    const result = session.start().then(
      () => 'unexpected success',
      (error: Error) => error.message,
    );
    for (let i = 0; i < 12; i++) await Promise.resolve();
    jest.advanceTimersByTime(1000);
    expect(await result).toBe('VOICE_READY_TIMEOUT');
    expect(ports.startMicrophone).not.toHaveBeenCalled();
    expect(ports.close).toHaveBeenCalledWith('sid');
  } finally {
    jest.useRealTimers();
  }
});

it.each([403, 503])('backend denial %s never connects Room or starts capture', async (status) => {
  const { session, ports } = setup();
  ports.create = jest.fn().mockRejectedValue(new Error(`VOICE_HTTP_${status}`));
  await expect(session.start()).rejects.toThrow(`VOICE_HTTP_${status}`);
  expect(ports.connect).not.toHaveBeenCalled();
  expect(ports.startMicrophone).not.toHaveBeenCalled();
});
