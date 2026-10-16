import { Room } from 'livekit-client';
import { ReadableStream } from 'node:stream/web';
import type { ReadableStreamDefaultController } from 'node:stream/web';
import type { TextStreamHandler, TextStreamInfo } from 'livekit-client';
import { subscribeVoiceTranscriptions } from './transcription';
import type { VoiceTranscriptionReader } from './transcription';

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function stream(segment: string, final = false) {
  const info: TextStreamInfo = {
    id: `${segment}-${final}`,
    topic: 'lk.transcription',
    mimeType: 'text/plain',
    timestamp: Date.now(),
    encryptionType: 0,
    attributes: {
      'lk.segment_id': segment,
      'lk.transcribed_track_id': 'track',
      'lk.transcription_final': String(final),
    },
  };
  let controller!: ReadableStreamDefaultController<string>;
  const data = new ReadableStream<string>({
    start(value) {
      controller = value;
    },
  });
  const reader: VoiceTranscriptionReader = {
    info,
    withAbortSignal: (signal) => ({
      async *[Symbol.asyncIterator]() {
        const incoming = data.getReader();
        try {
          while (!signal.aborted) {
            const { done, value } = await new Promise<ReadableStreamReadResult<string>>(
              (resolve, reject) => {
                const abort = () => reject(signal.reason);
                signal.addEventListener('abort', abort, { once: true });
                incoming
                  .read()
                  .then(resolve, reject)
                  .finally(() => signal.removeEventListener('abort', abort));
              },
            );
            if (done || signal.aborted) return;
            yield value;
          }
        } finally {
          incoming.releaseLock();
        }
      },
    }),
  };
  return {
    reader,
    push: (text: string) => controller.enqueue(text),
    close: (finalAtClose = final) => {
      info.attributes!['lk.transcription_final'] = String(finalAtClose);
      controller.close();
    },
    error: () => controller.error(new Error('network read failed')),
  };
}

function setup() {
  const room = new Room();
  Object.defineProperty(room.localParticipant, 'identity', {
    value: 'voice-user-session',
    configurable: true,
  });
  let handler!: (
    reader: VoiceTranscriptionReader,
    participant: { identity: string },
  ) => Promise<void>;
  const register = jest
    .spyOn(room, 'registerTextStreamHandler')
    .mockImplementation((_topic, callback: TextStreamHandler) => {
      handler = callback as typeof handler;
    });
  const unregister = jest.spyOn(room, 'unregisterTextStreamHandler');
  const update = jest.fn();
  const fail = jest.fn();
  const dispose = subscribeVoiceTranscriptions(room, () => 'agent', { update, fail });
  return {
    room,
    register,
    unregister,
    update,
    fail,
    dispose,
    receive: (value: ReturnType<typeof stream>, identity = 'voice-user-session') =>
      handler(value.reader, { identity }),
  };
}
afterEach(() => jest.restoreAllMocks());

it('replaces same-segment user interim snapshots with final text and never doubles the prefix', async () => {
  const test = setup();
  const first = stream('user-1');
  test.receive(first);
  first.push('Hello');
  first.close();
  await settle();
  const next = stream('user-1');
  test.receive(next);
  next.push('Hello, can you');
  next.push(' hear me?');
  next.close();
  await settle();
  expect(test.update.mock.calls.at(-1)![0].text).toBe('Hello, can you hear me?');
  const final = stream('user-1', true);
  test.receive(final);
  final.push('Hello, can you hear me?');
  final.close();
  await settle();
  expect(test.update.mock.calls.at(-1)![0]).toEqual({
    role: 'user',
    segmentId: 'user-1',
    text: 'Hello, can you hear me?',
    final: true,
  });
  const late = stream('user-1');
  test.receive(late);
  late.push('Hello');
  late.close();
  await settle();
  expect(test.update.mock.calls.at(-1)![0].final).toBe(true);
  expect(test.fail).not.toHaveBeenCalled();
  test.dispose();
});

it('accumulates assistant reader deltas and reads final attributes after the stream closes', async () => {
  const test = setup();
  const answer = stream('assistant-1');
  test.receive(answer, 'agent');
  answer.push('Yes, ');
  await settle();
  expect(test.update.mock.calls.at(-1)![0].text).toBe('Yes, ');
  answer.push('I can help.');
  answer.close(true);
  await settle();
  expect(test.update.mock.calls.at(-1)![0]).toEqual({
    role: 'assistant',
    segmentId: 'assistant-1',
    text: 'Yes, I can help.',
    final: true,
  });
  test.dispose();
});

it('ignores other participants and reports invalid or failed streams without fabricating final captions', async () => {
  const test = setup();
  const stranger = stream('stranger');
  test.receive(stranger, 'other');
  stranger.close();
  await settle();
  expect(test.update).not.toHaveBeenCalled();
  const invalid = stream('invalid');
  delete invalid.reader.info.attributes!['lk.segment_id'];
  test.receive(invalid);
  invalid.close();
  await settle();
  expect(test.fail).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'VOICE_TRANSCRIPTION_INVALID' }),
  );
  const failed = stream('failed');
  test.receive(failed);
  failed.push('part');
  await settle();
  failed.error();
  await settle();
  expect(test.fail).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'VOICE_TRANSCRIPTION_READ_FAILED' }),
  );
  expect(test.update.mock.calls.at(-1)![0].final).toBe(false);
  test.dispose();
});

it('removes its listener and fences an old session reader while another room continues', async () => {
  const old = setup();
  const pending = stream('old');
  const reading = old.receive(pending);
  pending.push('old text');
  await settle();
  old.dispose();
  await reading;
  const calls = old.update.mock.calls.length;
  pending.push(' late');
  pending.close();
  await settle();
  expect(old.unregister).toHaveBeenCalledWith('lk.transcription');
  expect(old.update).toHaveBeenCalledTimes(calls);
  expect(old.fail).not.toHaveBeenCalled();
  const next = setup();
  const current = stream('new');
  next.receive(current);
  current.push('new room');
  current.close(true);
  await settle();
  expect(next.update.mock.calls.at(-1)![0].text).toBe('new room');
  expect(next.register).toHaveBeenCalledTimes(1);
  next.dispose();
});

it('accepts an authenticated transcription without the optional track attribute', async () => {
  const test = setup();
  const value = stream('no-track', true);
  delete value.reader.info.attributes!['lk.transcribed_track_id'];
  const reading = test.receive(value);
  value.push('complete user text');
  value.close();
  await reading;
  expect(test.update.mock.calls.at(-1)![0]).toEqual({
    role: 'user',
    segmentId: 'no-track',
    text: 'complete user text',
    final: true,
  });
  expect(test.fail).not.toHaveBeenCalled();
  test.dispose();
});

it('does not let a superseded reader failure mark the current caption as failed', async () => {
  const test = setup();
  const old = stream('old-segment');
  const oldReading = test.receive(old);
  old.push('old');
  await settle();
  const next = stream('new-segment', true);
  const nextReading = test.receive(next);
  next.push('new final');
  next.close();
  await nextReading;
  old.error();
  await oldReading;
  expect(test.fail).not.toHaveBeenCalled();
  expect(test.update.mock.calls.at(-1)![0].text).toBe('new final');
  test.dispose();
});
