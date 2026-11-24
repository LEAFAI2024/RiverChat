import type { SessionPorts, VoiceSessionEvent } from './session';
import { createVoiceSession } from './session';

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
    create: jest.fn((_context, _signal, requestId) =>
      Promise.resolve({
        sessionId: 'sid',
        requestId,
        contextRef: 'conversation',
        expiresAt: Date.now() + 60000,
      }),
    ),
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
    flushDiagnostics: jest.fn().mockResolvedValue(undefined),
  };
  return { ports, session: createVoiceSession(context, ports, 1000) };
}

it.each([
  ['journal', 'journal.flush.failed', 'private journal detail'],
  ['server', 'server.close.failed', 'VOICE_PRIVATE_SECRET'],
  ['native', 'native.stop.failed', 'VOICE_PRIVATE_SECRET'],
  ['media', 'media.dispose.failed', 'VOICE_PRIVATE_SECRET'],
])(
  'records a sanitized %s close-stage failure without adding it to the journal',
  async (kind, event, detail) => {
    const { ports } = setup();
    const persisted: VoiceSessionEvent[] = [];
    const session = createVoiceSession(context, ports, 1000, (entry) => persisted.push(entry));
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      await session.start();
      if (kind === 'journal')
        ports.flushDiagnostics = jest.fn().mockRejectedValue(new Error(detail));
      else if (kind === 'server') ports.close = jest.fn().mockRejectedValue(new Error(detail));
      else if (kind === 'native') ports.stopNative = jest.fn().mockRejectedValue(new Error(detail));
      else ports.disposeMedia = jest.fn().mockRejectedValue(new Error(detail));
      await expect(session.close()).rejects.toThrow('VOICE_SESSION_CLEANUP_FAILED');
      const output = info.mock.calls
        .filter(([label]) => label === '[NaturalVoice] Session event')
        .map(([, payload]) => JSON.parse(String(payload)) as VoiceSessionEvent);
      expect(output).toContainEqual(
        expect.objectContaining({ event, error_code: 'VOICE_UNCLASSIFIED_ERROR' }),
      );
      if (kind === 'journal' || kind === 'server')
        expect(persisted.some((entry) => entry.event === event)).toBe(false);
      expect(JSON.stringify(persisted)).not.toContain(detail);
      expect(JSON.stringify(output)).not.toContain(detail);
    } finally {
      info.mockRestore();
    }
  },
);

it('does not report server close when admission was never created', async () => {
  const { ports } = setup();
  ports.create = jest.fn().mockRejectedValue(new Error('create failed'));
  const session = createVoiceSession(context, ports, 1000);
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  try {
    await expect(session.start()).rejects.toThrow('create failed');
    const output = info.mock.calls
      .filter(([label]) => label === '[NaturalVoice] Session event')
      .map(([, payload]) => JSON.parse(String(payload)) as VoiceSessionEvent);
    expect(output.some((entry) => entry.event === 'server.close.complete')).toBe(false);
    expect(ports.close).not.toHaveBeenCalled();
  } finally {
    info.mockRestore();
  }
});

it('records one server close completion for a successful concurrent close', async () => {
  const { ports } = setup();
  ports.closeServerConcurrently = true;
  const session = createVoiceSession(context, ports, 1000);
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  try {
    await session.start();
    await session.close();
    const output = info.mock.calls
      .filter(([label]) => label === '[NaturalVoice] Session event')
      .map(([, payload]) => JSON.parse(String(payload)) as VoiceSessionEvent);
    expect(output.filter((entry) => entry.event === 'server.close.complete')).toHaveLength(1);
    expect(output.filter((entry) => entry.event === 'journal.flush.complete')).toHaveLength(1);
    expect(ports.close).toHaveBeenCalledTimes(1);
  } finally {
    info.mockRestore();
  }
});

describe('concurrent admission close', () => {
  it('starts native stop and media teardown before closing the server while both remain blocked', async () => {
    const { session, ports } = setup();
    ports.closeServerConcurrently = true;
    await session.start();
    const order: string[] = [];
    let releaseNative!: () => void;
    let releaseMedia!: () => void;
    let serverStarted!: () => void;
    const serverStart = new Promise<void>((resolve) => {
      serverStarted = resolve;
    });
    ports.stopNative = jest.fn(() => {
      order.push('native');
      return new Promise<void>((resolve) => {
        releaseNative = resolve;
      });
    });
    ports.disposeMedia = jest.fn(() => {
      order.push('media');
      return new Promise<void>((resolve) => {
        releaseMedia = resolve;
      });
    });
    ports.close = jest.fn(async () => {
      order.push('server');
      serverStarted();
    });
    const closing = session.close();
    await serverStart;
    expect(order).toEqual(['native', 'media', 'server']);
    expect(ports.close).toHaveBeenCalledWith('sid');
    expect(session.getState()).toBe('closing');
    releaseNative();
    releaseMedia();
    // Final media pass represents a second idempotent local cleanup.
    ports.disposeMedia = jest.fn().mockResolvedValue(undefined);
    await closing;
    expect(session.isReleased()).toBe(true);
  });

  it('reports unreleased local media when server close succeeds but the receipt never arrives', async () => {
    const { session, ports } = setup();
    ports.closeServerConcurrently = true;
    await session.start();
    ports.disposeMedia = jest.fn(() => new Promise<void>(() => {}));
    jest.useFakeTimers();
    try {
      const result = session.close().then(
        () => undefined,
        (error: AggregateError) => error,
      );
      await jest.advanceTimersByTimeAsync(2000);
      await expect(result).resolves.toMatchObject({
        message: 'VOICE_SESSION_CLEANUP_FAILED',
        errors: expect.arrayContaining([
          expect.objectContaining({ message: 'VOICE_MEDIA_CLEANUP_TIMEOUT' }),
        ]),
      });
      expect(ports.close).toHaveBeenCalledTimes(1);
      expect(ports.close).toHaveBeenCalledWith('sid');
      expect(session.isMediaReleased()).toBe(false);
      expect(session.isReleased()).toBe(false);
      expect(session.getState()).toBe('failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails cleanup when server close cannot be confirmed', async () => {
    const { session, ports } = setup();
    ports.closeServerConcurrently = true;
    await session.start();
    const unconfirmed = new Error('VOICE_SERVER_CLOSE_UNCONFIRMED');
    ports.close = jest.fn().mockRejectedValue(unconfirmed);
    await expect(session.close()).rejects.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
      errors: expect.arrayContaining([unconfirmed]),
    });
    expect(ports.close).toHaveBeenCalledWith('sid');
    expect(session.isMediaReleased()).toBe(true);
    expect(session.isReleased()).toBe(false);
    expect(session.getState()).toBe('failed');
  });

  it('fails cleanup when the server close never returns confirmation', async () => {
    const { session, ports } = setup();
    ports.closeServerConcurrently = true;
    await session.start();
    ports.close = jest.fn(() => new Promise<void>(() => {}));
    jest.useFakeTimers();
    try {
      const result = session.close().then(
        () => undefined,
        (error: AggregateError) => error,
      );
      await jest.advanceTimersByTimeAsync(2000);
      await expect(result).resolves.toMatchObject({
        message: 'VOICE_SESSION_CLEANUP_FAILED',
        errors: expect.arrayContaining([
          expect.objectContaining({ message: 'VOICE_SERVER_CLEANUP_TIMEOUT' }),
        ]),
      });
      expect(ports.close).toHaveBeenCalledTimes(1);
      expect(session.isMediaReleased()).toBe(true);
      expect(session.isReleased()).toBe(false);
      expect(session.getState()).toBe('failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('closes a late admission when create completes after shutdown begins', async () => {
    const { session, ports } = setup();
    ports.closeServerConcurrently = true;
    let finishCreate!: (value: Awaited<ReturnType<SessionPorts['create']>>) => void;
    let requestId = '';
    ports.create = jest.fn((_context, _signal, id) => {
      requestId = id;
      return new Promise((resolve) => {
        finishCreate = resolve;
      });
    });
    const starting = session.start().catch((error: Error) => error.message);
    const closing = session.close();
    finishCreate({
      sessionId: 'late',
      requestId,
      contextRef: 'conversation',
      expiresAt: Date.now() + 60000,
    });
    await closing;
    expect(await starting).toBe('VOICE_SESSION_ENDED');
    expect(ports.close).toHaveBeenCalledTimes(1);
    expect(ports.close).toHaveBeenCalledWith('late');
    expect(ports.join).not.toHaveBeenCalled();
    expect(session.isReleased()).toBe(true);
  });

  it('closes the admission while join is pending and never connects its late result', async () => {
    const { session, ports } = setup();
    ports.closeServerConcurrently = true;
    let finishJoin!: (value: Awaited<ReturnType<SessionPorts['join']>>) => void;
    let joinStarted!: () => void;
    const joined = new Promise<void>((resolve) => {
      joinStarted = resolve;
    });
    ports.join = jest.fn(() => {
      joinStarted();
      return new Promise((resolve) => {
        finishJoin = resolve;
      });
    });
    let serverStarted!: () => void;
    const serverStart = new Promise<void>((resolve) => {
      serverStarted = resolve;
    });
    ports.close = jest.fn(async () => serverStarted());
    const starting = session.start().catch((error: Error) => error.message);
    await joined;
    const closing = session.close();
    await serverStart;
    expect(ports.close).toHaveBeenCalledWith('sid');
    expect(ports.connect).not.toHaveBeenCalled();
    finishJoin({
      sessionId: 'sid',
      contextRef: 'conversation',
      serverUrl: 'ws://127.0.0.1:17884',
      token: 'test-only',
    });
    await closing;
    expect(await starting).toBe('VOICE_SESSION_ENDED');
    expect(ports.close).toHaveBeenCalledTimes(1);
    expect(ports.close).toHaveBeenCalledWith('sid');
    expect(ports.connect).not.toHaveBeenCalled();
    expect(session.isReleased()).toBe(true);
  });

  it('retains the native sequential close order when the option is omitted', async () => {
    const { session, ports } = setup();
    await session.start();
    const order: string[] = [];
    let releaseNative!: () => void;
    let nativeStarted!: () => void;
    const nativeStart = new Promise<void>((resolve) => {
      nativeStarted = resolve;
    });
    ports.stopNative = jest.fn(() => {
      order.push('native');
      nativeStarted();
      return new Promise<void>((resolve) => {
        releaseNative = resolve;
      });
    });
    ports.disposeMedia = jest.fn(async () => {
      order.push('media');
    });
    ports.close = jest.fn(async () => {
      order.push('server');
    });
    const closing = session.close();
    await nativeStart;
    expect(order).toEqual(['native']);
    expect(ports.disposeMedia).not.toHaveBeenCalled();
    expect(ports.close).not.toHaveBeenCalled();
    releaseNative();
    await closing;
    expect(order).toEqual(['native', 'media', 'media', 'server']);
    expect(session.isReleased()).toBe(true);
  });
});

it('does not mislabel the admission request as a turn failure request', async () => {
  const events: VoiceSessionEvent[] = [];
  const ports: SessionPorts = {
    create: jest.fn((_context, _signal, requestId) =>
      Promise.resolve({
        sessionId: 'sid',
        requestId,
        contextRef: 'conversation',
        expiresAt: Date.now() + 60000,
      }),
    ),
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
  const session = createVoiceSession(context, ports, 1000, (event) => events.push(event));
  await session.start();

  session.recordFailure('native', 'VOICE_UNCLASSIFIED_ERROR', {
    scope: 'turn',
    sessionState: 'ready',
    noticeDecision: 'shown_keep_session',
    requestId: 'turn-1',
  });

  const failure = JSON.parse(JSON.stringify(events.at(-1))) as VoiceSessionEvent;
  expect(failure.event).toBe('failure.native');
  expect(failure).not.toHaveProperty('request_id');

  const turnRequestId = '33333333-3333-4333-8333-333333333333';
  session.recordFailure('native', 'VOICE_UNCLASSIFIED_ERROR', {
    scope: 'turn',
    sessionState: 'ready',
    noticeDecision: 'shown_keep_session',
    requestId: turnRequestId,
  });
  expect(events.at(-1)?.request_id).toBe(turnRequestId);
});

it('finishes final media disposal before flushing diagnostics and closing admission', async () => {
  const { session, ports } = setup();
  await session.start();
  const order: string[] = [];
  let finishFinalDisposal!: () => void;
  let markFinalDisposalStarted!: () => void;
  const finalDisposalStarted = new Promise<void>((resolve) => {
    markFinalDisposalStarted = resolve;
  });
  let disposalCount = 0;
  ports.stopNative = jest.fn(async () => {
    order.push('stopNative');
  });
  ports.disposeMedia = jest.fn(() => {
    disposalCount += 1;
    order.push(`disposeMedia:${disposalCount}:start`);
    if (disposalCount === 2) {
      markFinalDisposalStarted();
      return new Promise<void>((resolve) => {
        finishFinalDisposal = () => {
          order.push('disposeMedia:2:complete');
          resolve();
        };
      });
    }
    order.push(`disposeMedia:${disposalCount}:complete`);
    return Promise.resolve();
  });
  ports.flushDiagnostics = jest.fn(async (sessionId) => {
    expect(sessionId).toBe('sid');
    order.push('flushDiagnostics');
  });
  ports.close = jest.fn(async () => {
    order.push('close');
  });

  const closing = session.close();
  await finalDisposalStarted;
  const orderBeforeFinalDisposal = [...order];
  const flushCountBeforeFinalDisposal = jest.mocked(ports.flushDiagnostics).mock.calls.length;
  const closeCountBeforeFinalDisposal = jest.mocked(ports.close).mock.calls.length;
  finishFinalDisposal();
  await closing;

  expect(ports.disposeMedia).toHaveBeenCalledTimes(2);
  expect(orderBeforeFinalDisposal).toEqual([
    'stopNative',
    'disposeMedia:1:start',
    'disposeMedia:1:complete',
    'disposeMedia:2:start',
  ]);
  expect(flushCountBeforeFinalDisposal).toBe(0);
  expect(closeCountBeforeFinalDisposal).toBe(0);
  expect(order).toEqual([
    'stopNative',
    'disposeMedia:1:start',
    'disposeMedia:1:complete',
    'disposeMedia:2:start',
    'disposeMedia:2:complete',
    'flushDiagnostics',
    'close',
  ]);
});
it('reports an incomplete diagnostics flush without blocking media or server cleanup', async () => {
  const { session, ports } = setup();
  await session.start();
  const flushFailure = new Error('VOICE_JOURNAL_FLUSH_INCOMPLETE');
  ports.flushDiagnostics = jest.fn().mockRejectedValue(flushFailure);

  await expect(session.close()).rejects.toMatchObject({
    message: 'VOICE_SESSION_CLEANUP_FAILED',
    errors: [flushFailure],
  });

  expect(ports.stopNative).toHaveBeenCalledTimes(1);
  expect(ports.disposeMedia).toHaveBeenCalledTimes(2);
  expect(ports.close).toHaveBeenCalledWith('sid');
  expect(session.isMediaReleased()).toBe(true);
  expect(session.getState()).toBe('failed');
  expect(session.isReleased()).toBe(true);
});
it('bounds a stalled diagnostics flush and does not duplicate it on cleanup retry', async () => {
  const { session, ports } = setup();
  await session.start();
  let finishFlush!: () => void;
  ports.flushDiagnostics = jest.fn(() => new Promise<void>((resolve) => (finishFlush = resolve)));
  jest.useFakeTimers();
  try {
    const closing = session.close().catch((error: AggregateError) => error);
    await jest.advanceTimersByTimeAsync(1000);
    expect(ports.close).toHaveBeenCalledWith('sid');
    await expect(closing).resolves.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
      errors: [expect.objectContaining({ message: 'VOICE_JOURNAL_FLUSH_TIMEOUT' })],
    });
    expect(session.isMediaReleased()).toBe(true);
    expect(session.getState()).toBe('failed');
    expect(session.isReleased()).toBe(true);

    const retry = session.close().catch((error: AggregateError) => error);
    await jest.advanceTimersByTimeAsync(1000);
    await expect(retry).resolves.toMatchObject({ message: 'VOICE_SESSION_CLEANUP_FAILED' });
    expect(ports.flushDiagnostics).toHaveBeenCalledTimes(1);
    expect(ports.close).toHaveBeenCalledTimes(1);
    finishFlush();
  } finally {
    finishFlush();
    jest.useRealTimers();
  }
});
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
  expect(session.isReleased()).toBe(false);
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
  for (let i = 0; i < 32 && jest.mocked(ports.disposeMedia).mock.calls.length === 0; i++)
    await Promise.resolve();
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
it('journals startup stages with one request ID, session ID, and monotonic durations', async () => {
  const { ports } = setup();
  const events: VoiceSessionEvent[] = [];
  const session = createVoiceSession(context, ports, 1000, (entry) => events.push(entry));

  await session.start();

  expect(new Set(events.map((entry) => entry.request_id)).size).toBe(1);
  expect(events.every((entry) => entry.voice_session_id === 'sid')).toBe(true);
  for (const stage of [
    'admission.bound',
    'admission.join.start',
    'admission.join.complete',
    'room.connect.start',
    'room.connect.complete',
    'room.ready.start',
    'room.ready.complete',
    'microphone.start.start',
    'microphone.start.complete',
  ]) {
    expect(events.some((entry) => entry.event === stage)).toBe(true);
  }
  for (const entry of events) {
    expect(Number.isFinite(entry.elapsed_ms)).toBe(true);
    expect(entry.elapsed_ms).toBeGreaterThanOrEqual(0);
    if (entry.duration_ms !== undefined) expect(entry.duration_ms).toBeGreaterThanOrEqual(0);
  }
  await session.close();
});
it('records a safe stage failure without raw exception text', async () => {
  const { ports } = setup();
  const events: VoiceSessionEvent[] = [];
  ports.join = jest.fn().mockRejectedValue(new Error('sensitive provider payload'));
  const session = createVoiceSession(context, ports, 1000, (entry) => events.push(entry));

  await expect(session.start()).rejects.toThrow('sensitive provider payload');

  expect(events).toContainEqual(
    expect.objectContaining({
      event: 'admission.join.failed',
      request_id: expect.any(String),
      voice_session_id: 'sid',
      error_code: 'VOICE_UNCLASSIFIED_ERROR',
      duration_ms: expect.any(Number),
    }),
  );
  expect(JSON.stringify(events)).not.toContain('sensitive provider payload');
});
it('closes a late admission when End occurs during create, without joining or opening microphone', async () => {
  const { session, ports } = setup();
  let resolve!: (value: Awaited<ReturnType<SessionPorts['create']>>) => void;
  let requestId = '';
  ports.create = (_context, _signal, id) => {
    requestId = id;
    return new Promise((done) => {
      resolve = done;
    });
  };
  const start = session.start();
  const rejected = start.then(
    () => 'unexpected success',
    (error: Error) => error.message,
  );
  const close = session.close();
  resolve({
    sessionId: 'late',
    requestId,
    contextRef: 'conversation',
    expiresAt: Date.now() + 60000,
  });
  expect(await rejected).toBe('VOICE_SESSION_ENDED');
  await close;
  expect(ports.join).not.toHaveBeenCalled();
  expect(ports.startMicrophone).not.toHaveBeenCalled();
  expect(ports.close).toHaveBeenCalledWith('late');
});
it('bounds End during a stalled create and closes an admission that arrives after cleanup timed out', async () => {
  const { session, ports } = setup();
  let resolve!: (value: Awaited<ReturnType<SessionPorts['create']>>) => void;
  let requestId = '';
  ports.create = (_context, _signal, id) => {
    requestId = id;
    return new Promise((done) => (resolve = done));
  };
  jest.useFakeTimers();
  try {
    const start = session.start().then(
      () => 'unexpected success',
      (error: Error) => error.message,
    );
    const closing = session.close();
    const closeResult = closing.then(
      () => undefined,
      (error: AggregateError) => error,
    );

    await jest.advanceTimersByTimeAsync(1000);
    await expect(closeResult).resolves.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
      errors: expect.arrayContaining([
        expect.objectContaining({ message: 'VOICE_START_SETTLE_TIMEOUT' }),
      ]),
    });
    expect(ports.join).not.toHaveBeenCalled();
    expect(ports.close).not.toHaveBeenCalled();

    resolve({
      sessionId: 'late',
      requestId,
      contextRef: 'conversation',
      expiresAt: Date.now() + 60000,
    });
    await expect(start).resolves.toBe('VOICE_SESSION_ENDED');
    expect(ports.close).toHaveBeenCalledTimes(1);
    expect(ports.close).toHaveBeenCalledWith('late');
    expect(session.getState()).toBe('closed');
  } finally {
    jest.useRealTimers();
  }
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
it('preserves the start failure when automatic cleanup also fails', async () => {
  const { session, ports } = setup();
  const startError = new Error('join failed');
  const cleanupError = new Error('server close failed');
  ports.join = jest.fn().mockRejectedValue(startError);
  ports.close = jest.fn().mockRejectedValue(cleanupError);

  await expect(session.start()).rejects.toMatchObject({
    message: 'VOICE_START_CLEANUP_FAILED',
    errors: [
      startError,
      expect.objectContaining({
        message: 'VOICE_SESSION_CLEANUP_FAILED',
        errors: [cleanupError],
      }),
    ],
  });
  expect(session.getState()).toBe('failed');
  expect(ports.startMicrophone).not.toHaveBeenCalled();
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

it('bounds native shutdown and reports a cleanup failure instead of staying in closing forever', async () => {
  const { session, ports } = setup();
  await session.start();
  ports.stopNative = jest.fn(() => new Promise<void>(() => {}));
  jest.useFakeTimers();
  try {
    const closing = session.close();
    const settled = closing.then(
      () => undefined,
      (error: AggregateError) => error,
    );
    for (let index = 0; index < 8; index++) await Promise.resolve();
    expect(ports.stopNative).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1000);
    await expect(settled).resolves.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
      errors: [expect.objectContaining({ message: 'VOICE_NATIVE_CLEANUP_TIMEOUT' })],
    });
    expect(ports.disposeMedia).toHaveBeenCalledTimes(2);
    expect(ports.close).toHaveBeenCalledWith('sid');
    expect(session.getState()).toBe('failed');
  } finally {
    jest.useRealTimers();
  }
});

it('bounds a room cleanup that never settles and keeps the session failed', async () => {
  const { session, ports } = setup();
  await session.start();
  ports.disposeMedia = jest.fn(() => new Promise<void>(() => {}));
  jest.useFakeTimers();
  try {
    const closing = session.close();
    const settled = closing.then(
      () => undefined,
      (error: AggregateError) => error,
    );
    await jest.advanceTimersByTimeAsync(2000);
    await expect(settled).resolves.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
      errors: expect.arrayContaining([
        expect.objectContaining({ message: 'VOICE_MEDIA_CLEANUP_TIMEOUT' }),
      ]),
    });
    expect(ports.disposeMedia).toHaveBeenCalledTimes(1);
    expect(ports.close).toHaveBeenCalledWith('sid');
    expect(session.isMediaReleased()).toBe(false);
    expect(session.getState()).toBe('failed');
  } finally {
    jest.useRealTimers();
  }
});

it('does not overlap unresolved native, media, or server cleanup across retries', async () => {
  const { session, ports } = setup();
  await session.start();
  const active = { native: 0, media: 0, server: 0 };
  const maxActive = { native: 0, media: 0, server: 0 };
  const release: Partial<Record<keyof typeof active, () => void>> = {};
  const trackedCleanup = (kind: keyof typeof active) => {
    let calls = 0;
    return jest.fn(() => {
      calls += 1;
      active[kind] += 1;
      maxActive[kind] = Math.max(maxActive[kind], active[kind]);
      if (calls === 1) {
        return new Promise<void>((resolve) => {
          release[kind] = () => {
            active[kind] -= 1;
            resolve();
          };
        });
      }
      active[kind] -= 1;
      return Promise.resolve();
    });
  };
  ports.stopNative = trackedCleanup('native');
  ports.disposeMedia = trackedCleanup('media');
  ports.close = trackedCleanup('server');
  jest.useFakeTimers();
  try {
    const firstClose = session.close().then(
      () => undefined,
      (error: AggregateError) => error,
    );
    await jest.advanceTimersByTimeAsync(4500);
    await expect(firstClose).resolves.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
    });
    expect(ports.stopNative).toHaveBeenCalledTimes(1);
    expect(ports.disposeMedia).toHaveBeenCalledTimes(1);
    expect(ports.close).toHaveBeenCalledTimes(1);
    expect(session.getState()).toBe('failed');

    const retryWhilePending = session.close().then(
      () => undefined,
      (error: AggregateError) => error,
    );
    await jest.advanceTimersByTimeAsync(4500);
    await expect(retryWhilePending).resolves.toMatchObject({
      message: 'VOICE_SESSION_CLEANUP_FAILED',
    });
    expect(ports.stopNative).toHaveBeenCalledTimes(1);
    expect(ports.disposeMedia).toHaveBeenCalledTimes(1);
    expect(ports.close).toHaveBeenCalledTimes(1);
    expect(maxActive).toEqual({ native: 1, media: 1, server: 1 });

    release.native?.();
    release.media?.();
    release.server?.();
    for (let index = 0; index < 8; index++) await Promise.resolve();

    await session.close();

    expect(ports.stopNative).toHaveBeenCalledTimes(2);
    expect(ports.disposeMedia).toHaveBeenCalledTimes(3);
    expect(ports.close).toHaveBeenCalledTimes(1);
    expect(session.getState()).toBe('closed');
    expect(maxActive).toEqual({ native: 1, media: 1, server: 1 });
  } finally {
    jest.useRealTimers();
  }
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
  expect(session.isReleased()).toBe(false);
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
  expect(session.isReleased()).toBe(false);
  expect(session.getState()).toBe('failed');
  await session.close();
  expect(ports.close).toHaveBeenCalledTimes(2);
  expect(ports.close).toHaveBeenCalledWith('sid');
  expect(ports.disposeMedia).toHaveBeenCalledTimes(4);
  expect(session.isMediaReleased()).toBe(true);
  expect(session.getState()).toBe('closed');
  expect(session.isReleased()).toBe(true);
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
