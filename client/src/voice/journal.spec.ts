import { request } from 'librechat-data-provider';

const storageKey = 'riverchat.voice.pending-events.v1';
const oldSession = '12345678-1234-4234-8234-123456789abc';
const newSession = '22345678-1234-4234-8234-123456789abc';
const conversationId = '906c17f1-c7ad-51d9-97ef-c1f40b9490d1';

const entry = (voice_session_id = oldSession, event = 'native.cancel_start') => ({
  voice_session_id,
  conversation_id: conversationId,
  event,
  timestamp: '2026-10-10T17:24:23.000Z',
  elapsed_ms: 250,
});

const loadJournal = () => {
  let journal: typeof import('./journal');
  jest.isolateModules(() => {
    jest.doMock('librechat-data-provider', () => ({ request, apiBaseUrl: () => '' }));
    journal = jest.requireActual<typeof import('./journal')>('./journal');
  });
  return journal!;
};

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i++) {
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
};

const savedJournal = () =>
  JSON.parse(sessionStorage.getItem(storageKey) ?? '[]') as {
    version: number;
    events: Array<{ event_id: string; voice_session_id: string; event: string }>;
    failures: Record<string, { disposition: string; status?: number; error_code?: string }>;
  };

const httpError = (status: number, error_code?: string) =>
  Object.assign(new Error('untrusted upstream detail'), {
    response: { status, data: { error_code } },
  });

beforeEach(() => {
  sessionStorage.clear();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.dontMock('librechat-data-provider');
});

it('restores mixed microphone checkpoints and flushes exact counters with later events', async () => {
  const events = [
    { ...entry(), event_id: crypto.randomUUID() },
    { ...entry(), event_id: crypto.randomUUID(), bytes_sent: 0 },
    { ...entry(), event_id: crypto.randomUUID(), packets_sent: Number.MAX_SAFE_INTEGER },
    { ...entry(), event_id: crypto.randomUUID(), bytes_sent: 120, packets_sent: 20 },
  ];
  sessionStorage.setItem(storageKey, JSON.stringify({ version: 2, events, failures: {} }));
  const post = jest.spyOn(request, 'post').mockResolvedValue({ stored: 5 });
  const journal = loadJournal();
  journal.persistVoiceEvent(entry(oldSession, 'room.dispose_start'));
  await journal.flushVoiceEvents(oldSession);
  const payload = post.mock.calls[0][1].events;
  expect(payload.slice(0, 4)).toEqual(
    events.map(
      ({ voice_session_id: _session, conversation_id: _conversation, ...metadata }) => metadata,
    ),
  );
  expect(payload[4].event).toBe('room.dispose_start');
  expect(savedJournal()).toMatchObject({ events: [], failures: {} });
  expect(console.error).not.toHaveBeenCalled();
});

it.each(['bytes_sent', 'packets_sent'])(
  'blocks restoration with invalid %s without discarding storage',
  async (key) => {
    for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '12', null]) {
      const saved = JSON.stringify({
        version: 2,
        events: [{ ...entry(), event_id: crypto.randomUUID(), [key]: value }],
        failures: {},
      });
      sessionStorage.setItem(storageKey, saved);
      const post = jest.spyOn(request, 'post').mockResolvedValue({ stored: 1 });
      loadJournal().persistVoiceEvent(entry());
      await flushMicrotasks();
      expect(post).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(storageKey)).toBe(saved);
      post.mockRestore();
    }
  },
);

it('sends metadata out of the speech path with keepalive and checks storage acknowledgment', async () => {
  const post = jest.spyOn(request, 'post').mockResolvedValue({ stored: 1 });
  const journal = loadJournal();
  journal.persistVoiceEvent(entry());
  expect(post).not.toHaveBeenCalled();
  await flushMicrotasks();

  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1]).toEqual({
    conversation_id: conversationId,
    events: [
      expect.objectContaining({
        event: 'native.cancel_start',
        event_id: expect.any(String),
      }),
    ],
  });
  expect(post.mock.calls[0][2]).toMatchObject({
    adapter: 'fetch',
    fetchOptions: { keepalive: true },
    timeout: 30000,
  });
  expect(savedJournal()).toMatchObject({ version: 2, events: [], failures: {} });

  journal.persistVoiceEvent(entry(oldSession, 'answer.completed'));
  await flushMicrotasks();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][1].events).toEqual([
    expect.objectContaining({ event: 'answer.completed' }),
  ]);
  expect(savedJournal()).toMatchObject({ version: 2, events: [], failures: {} });
});

it('batches a durable checkpoint after the speech callback and before the journal request', async () => {
  const operations: string[] = [];
  const originalSetItem = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (this === sessionStorage && key === storageKey) operations.push('checkpoint');
    originalSetItem.call(this, key, value);
  });
  const post = jest.spyOn(request, 'post').mockImplementation((() => {
    operations.push('post');
    return Promise.resolve({ stored: 2 });
  }) as never);
  const journal = loadJournal();

  journal.persistVoiceEvent(entry(oldSession, 'speech.callback.first'));
  journal.persistVoiceEvent(entry(oldSession, 'speech.callback.second'));

  expect(operations).toEqual([]);
  expect(post).not.toHaveBeenCalled();
  await flushMicrotasks();

  expect(operations).toEqual(['checkpoint', 'post', 'checkpoint']);
  expect(post.mock.calls[0][1].events).toEqual([
    expect.objectContaining({ event: 'speech.callback.first' }),
    expect.objectContaining({ event: 'speech.callback.second' }),
  ]);
  expect(savedJournal()).toMatchObject({ version: 2, events: [], failures: {} });
});

it('checkpoints pending events synchronously when admission close starts', async () => {
  const operations: string[] = [];
  const originalSetItem = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (this === sessionStorage && key === storageKey) operations.push('checkpoint');
    originalSetItem.call(this, key, value);
  });
  let resolvePost!: (value: { stored: number }) => void;
  const post = jest.spyOn(request, 'post').mockImplementation(() => {
    operations.push('post');
    return new Promise((resolve) => {
      resolvePost = resolve;
    }) as never;
  });
  const journal = loadJournal();

  journal.persistVoiceEvent(entry(oldSession, 'room.dispose_start'));
  expect(operations).toEqual([]);
  const flushing = journal.flushVoiceEvents(oldSession);

  expect(operations).toEqual(['checkpoint']);
  await flushMicrotasks();
  expect(post).toHaveBeenCalledTimes(1);
  expect(operations).toEqual(['checkpoint', 'post']);
  resolvePost({ stored: 1 });
  await flushing;

  expect(operations).toEqual(['checkpoint', 'post', 'checkpoint']);
  expect(savedJournal()).toMatchObject({ version: 2, events: [], failures: {} });
});

it('awaits an in-flight session journal request before admission close proceeds', async () => {
  let resolvePost!: (value: { stored: number }) => void;
  const post = jest.spyOn(request, 'post').mockImplementation(
    () =>
      new Promise((resolve) => {
        resolvePost = resolve;
      }) as never,
  );
  const journal = loadJournal();
  journal.persistVoiceEvent(entry(oldSession, 'room.dispose_start'));
  await flushMicrotasks();
  expect(post).toHaveBeenCalledTimes(1);

  let flushed = false;
  const flushing = journal.flushVoiceEvents(oldSession).then(() => {
    flushed = true;
  });
  await Promise.resolve();
  expect(flushed).toBe(false);

  resolvePost({ stored: 1 });
  await flushing;
  expect(flushed).toBe(true);
  expect(savedJournal()).toMatchObject({ version: 2, events: [], failures: {} });
});

it('retains 403 events as blocked and does not replay them when another session emits', async () => {
  const post = jest
    .spyOn(request, 'post')
    .mockRejectedValueOnce(httpError(403, 'VOICE_ADMISSION_FORBIDDEN'))
    .mockResolvedValue({ stored: 1 });
  const journal = loadJournal();

  journal.persistVoiceEvent(entry(oldSession, 'old.session.event'));
  await flushMicrotasks();
  const blocked = savedJournal();
  expect(blocked.events).toHaveLength(1);
  expect(blocked.failures[oldSession]).toEqual({
    disposition: 'blocked',
    status: 403,
    error_code: 'VOICE_ADMISSION_FORBIDDEN',
  });

  loadJournal().persistVoiceEvent(entry(newSession, 'new.session.event'));
  await flushMicrotasks();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][0]).toContain(encodeURIComponent(newSession));
  expect(post.mock.calls[1][1].events).toEqual([
    expect.objectContaining({ event: 'new.session.event' }),
  ]);

  loadJournal().persistVoiceEvent(entry(oldSession, 'later.old.session.event'));
  await flushMicrotasks();
  expect(post).toHaveBeenCalledTimes(2);
  expect(savedJournal().events.map(({ event }) => event)).toEqual([
    'old.session.event',
    'later.old.session.event',
  ]);
  expect(savedJournal().failures[oldSession].disposition).toBe('blocked');
});

it('blocks an invalid journal request instead of retrying it for another session', async () => {
  const post = jest
    .spyOn(request, 'post')
    .mockRejectedValueOnce(httpError(400, 'VOICE_JOURNAL_REQUEST_INVALID'))
    .mockResolvedValue({ stored: 1 });
  const journal = loadJournal();

  journal.persistVoiceEvent(entry(oldSession, 'invalid.request'));
  await flushMicrotasks();
  journal.persistVoiceEvent(entry(newSession, 'unrelated.session'));
  await flushMicrotasks();

  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][0]).toContain(encodeURIComponent(newSession));
  expect(savedJournal().events.map(({ event }) => event)).toEqual(['invalid.request']);
  expect(savedJournal().failures[oldSession]).toEqual({
    disposition: 'blocked',
    status: 400,
    error_code: 'VOICE_JOURNAL_REQUEST_INVALID',
  });
});

it('blocks writes without overwriting an unreadable persisted journal', async () => {
  const invalid = JSON.stringify([
    {
      voice_session_id: oldSession,
      conversation_id: conversationId,
      event_id: '32345678-1234-4234-8234-123456789abc',
      event: 'missing.required.fields',
    },
  ]);
  sessionStorage.setItem(storageKey, invalid);
  const post = jest.spyOn(request, 'post').mockResolvedValue({ stored: 1 });
  const journal = loadJournal();

  journal.persistVoiceEvent(entry(newSession, 'new.session.event'));
  await flushMicrotasks();

  expect(post).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(storageKey)).toBe(invalid);
});

it('retains 409 events and retries the same queue once during close-time flush', async () => {
  const post = jest
    .spyOn(request, 'post')
    .mockRejectedValueOnce(httpError(409, 'VOICE_ADMISSION_CLOSE_IN_PROGRESS'))
    .mockResolvedValue({ stored: 2 });

  const journal = loadJournal();
  journal.persistVoiceEvent(entry(oldSession, 'close.started'));
  await flushMicrotasks();
  const deferred = savedJournal();
  expect(deferred.events).toHaveLength(1);
  const firstEventId = deferred.events[0].event_id;
  expect(deferred.failures[oldSession]).toEqual({
    disposition: 'deferred',
    status: 409,
    error_code: 'VOICE_ADMISSION_CLOSE_IN_PROGRESS',
  });

  journal.persistVoiceEvent(entry(oldSession, 'close.completed'));
  await journal.flushVoiceEvents(oldSession);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][1].events).toEqual([
    expect.objectContaining({ event_id: firstEventId, event: 'close.started' }),
    expect.objectContaining({ event: 'close.completed' }),
  ]);
  expect(savedJournal()).toMatchObject({ version: 2, events: [], failures: {} });
});

it('rejects close-time flush when the retry fails and preserves the queued event', async () => {
  const post = jest
    .spyOn(request, 'post')
    .mockRejectedValueOnce(httpError(409, 'VOICE_ADMISSION_CLOSE_IN_PROGRESS'))
    .mockRejectedValueOnce(httpError(409, 'VOICE_ADMISSION_CLOSE_IN_PROGRESS'));
  const journal = loadJournal();

  journal.persistVoiceEvent(entry(oldSession, 'close.started'));
  await flushMicrotasks();
  const beforeClose = savedJournal();
  expect(beforeClose.events).toHaveLength(1);
  const eventId = beforeClose.events[0].event_id;

  await expect(journal.flushVoiceEvents(oldSession)).rejects.toThrow(
    'VOICE_JOURNAL_FLUSH_INCOMPLETE',
  );

  expect(post).toHaveBeenCalledTimes(2);
  expect(savedJournal().events).toEqual([
    expect.objectContaining({ event_id: eventId, event: 'close.started' }),
  ]);
  expect(savedJournal().failures[oldSession]).toEqual({
    disposition: 'deferred',
    status: 409,
    error_code: 'VOICE_ADMISSION_CLOSE_IN_PROGRESS',
  });
});

it('rejects close-time flush without retrying an already blocked journal', async () => {
  const post = jest
    .spyOn(request, 'post')
    .mockRejectedValueOnce(httpError(400, 'VOICE_JOURNAL_REQUEST_INVALID'));
  const journal = loadJournal();

  journal.persistVoiceEvent(entry(oldSession, 'invalid.request'));
  await flushMicrotasks();

  await expect(journal.flushVoiceEvents(oldSession)).rejects.toThrow(
    'VOICE_JOURNAL_FLUSH_INCOMPLETE',
  );
  expect(post).toHaveBeenCalledTimes(1);
  expect(savedJournal().events).toHaveLength(1);
});

it('defers 503/transport failures without letting unrelated sessions wake the old queue', async () => {
  const post = jest
    .spyOn(request, 'post')
    .mockRejectedValueOnce(httpError(503, 'VOICE_JOURNAL_UNAVAILABLE'))
    .mockResolvedValue({ stored: 1 });

  loadJournal().persistVoiceEvent(entry(oldSession, 'temporarily.unavailable'));
  await flushMicrotasks();
  expect(savedJournal().failures[oldSession]).toEqual({
    disposition: 'deferred',
    status: 503,
    error_code: 'VOICE_JOURNAL_UNAVAILABLE',
  });

  loadJournal().persistVoiceEvent(entry(newSession, 'unrelated.session'));
  await flushMicrotasks();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][0]).toContain(encodeURIComponent(newSession));
  expect(post.mock.calls[1][1].events).toEqual([
    expect.objectContaining({ event: 'unrelated.session' }),
  ]);
  expect(savedJournal().events.map(({ event }) => event)).toEqual(['temporarily.unavailable']);
});
