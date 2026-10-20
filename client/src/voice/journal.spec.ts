import { request } from 'librechat-data-provider';
import { flushVoiceEvents, persistVoiceEvent } from './journal';

const journalEntry = (event: string) => ({
  voice_session_id: '12345678-1234-4234-8234-123456789abc',
  conversation_id: '906c17f1-c7ad-51d9-97ef-c1f40b9490d1',
  event,
  timestamp: '2026-10-10T17:24:23.000Z',
  elapsed_ms: 250,
});

it('sends metadata out of the speech path with keepalive and checks storage acknowledgment', async () => {
  const post = jest.spyOn(request, 'post').mockResolvedValue({ stored: 1 });
  persistVoiceEvent({
    voice_session_id: '12345678-1234-4234-8234-123456789abc',
    conversation_id: '906c17f1-c7ad-51d9-97ef-c1f40b9490d1',
    event: 'native.cancel_start',
    timestamp: '2026-10-10T17:24:23.000Z',
    elapsed_ms: 250,
    bridge_callback_initiated: true,
  });
  expect(post).not.toHaveBeenCalled();
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1]).toEqual({
    conversation_id: '906c17f1-c7ad-51d9-97ef-c1f40b9490d1',
    events: [
      expect.objectContaining({
        event: 'native.cancel_start',
        bridge_callback_initiated: true,
        event_id: expect.any(String),
      }),
    ],
  });
  expect(post.mock.calls[0][2]).toMatchObject({
    adapter: 'fetch',
    fetchOptions: { keepalive: true },
  });
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(JSON.parse(sessionStorage.getItem('riverchat.voice.pending-events.v1') ?? '[]')).toEqual(
    [],
  );
  post.mockRestore();
});

it('awaits an in-flight write, retries a close-time 409 once, and drains later events', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  let rejectPost!: (error: Error) => void;
  const post = jest
    .spyOn(request, 'post')
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPost = reject;
        }) as never,
    )
    .mockResolvedValue({ stored: 1 });
  const sessionId = '12345678-1234-4234-8234-123456789abc';
  persistVoiceEvent(journalEntry('room.dispose_start'));
  await Promise.resolve();
  const flushing = flushVoiceEvents(sessionId);
  let finished = false;
  void flushing.then(
    () => {
      finished = true;
    },
    () => {
      finished = true;
    },
  );
  await Promise.resolve();
  expect(finished).toBe(false);
  rejectPost(
    Object.assign(new Error('untrusted upstream detail'), {
      response: { status: 409, data: { error_code: 'VOICE_ADMISSION_CLOSE_IN_PROGRESS' } },
    }),
  );
  await flushing;
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][1].events).toEqual([
    expect.objectContaining({ event: 'room.dispose_start' }),
  ]);
  expect(JSON.parse(sessionStorage.getItem('riverchat.voice.pending-events.v1') ?? '[]')).toEqual(
    [],
  );
  persistVoiceEvent(journalEntry('room.dispose_complete'));
  await flushVoiceEvents(sessionId);
  expect(post).toHaveBeenCalledTimes(3);
  expect(post.mock.calls[2][1].events).toEqual([
    expect.objectContaining({ event: 'room.dispose_complete' }),
  ]);
  expect(JSON.parse(sessionStorage.getItem('riverchat.voice.pending-events.v1') ?? '[]')).toEqual(
    [],
  );

  const deferred = Object.assign(new Error('untrusted upstream detail'), {
    response: { status: 409, data: { error_code: 'VOICE_ADMISSION_CLOSE_IN_PROGRESS' } },
  });
  post.mockRejectedValueOnce(deferred).mockRejectedValueOnce(deferred);
  persistVoiceEvent(journalEntry('room.dispose_failed'));
  await expect(flushVoiceEvents(sessionId)).rejects.toThrow('VOICE_JOURNAL_FLUSH_INCOMPLETE');
  expect(post).toHaveBeenCalledTimes(5);
  expect(JSON.parse(sessionStorage.getItem('riverchat.voice.pending-events.v1') ?? '[]')).toEqual([
    expect.objectContaining({ event: 'room.dispose_failed' }),
  ]);
  post.mockResolvedValue({ stored: 1 });
  await flushVoiceEvents(sessionId);
  expect(JSON.parse(sessionStorage.getItem('riverchat.voice.pending-events.v1') ?? '[]')).toEqual(
    [],
  );
  errorLog.mockRestore();
  post.mockRestore();
});

it('retains an unacknowledged event across module reload, with the same event id', async () => {
  const post = jest.spyOn(request, 'post').mockRejectedValueOnce(new Error('offline'));
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const entry = {
    voice_session_id: '12345678-1234-4234-8234-123456789abc',
    conversation_id: '906c17f1-c7ad-51d9-97ef-c1f40b9490d1',
    event: 'native.cancel_start',
    timestamp: '2026-10-10T17:24:23.000Z',
    elapsed_ms: 250,
  };
  persistVoiceEvent(entry);
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  const saved = JSON.parse(sessionStorage.getItem('riverchat.voice.pending-events.v1') ?? '[]');
  expect(saved).toHaveLength(1);
  post.mockResolvedValue({ stored: 2 });
  jest.isolateModules(() => {
    jest.doMock('librechat-data-provider', () => ({ request, apiBaseUrl: () => '' }));
    const reloaded = jest.requireActual<typeof import('./journal')>('./journal');
    reloaded.persistVoiceEvent({ ...entry, event: 'answer.completed' });
  });
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(post.mock.calls[1][1]).toMatchObject({
    events: [
      expect.objectContaining({ event_id: saved[0].event_id }),
      expect.objectContaining({ event: 'answer.completed' }),
    ],
  });
  expect(JSON.parse(sessionStorage.getItem('riverchat.voice.pending-events.v1') ?? '[]')).toEqual(
    [],
  );
  post.mockRestore();
  error.mockRestore();
  jest.dontMock('librechat-data-provider');
});
