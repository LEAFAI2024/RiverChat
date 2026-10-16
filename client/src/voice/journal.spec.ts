import { request } from 'librechat-data-provider';
import { persistVoiceEvent } from './journal';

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
