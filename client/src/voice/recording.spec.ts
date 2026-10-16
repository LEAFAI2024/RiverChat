import { createVoiceRecording } from './recording';
import type { Room } from 'livekit-client';

jest.mock('livekit-client', () => ({
  Track: { Source: { Microphone: 'microphone' } },
  LocalAudioTrack: class {
    stop = jest.fn();
  },
}));

function fixture() {
  const node = {
    connect: jest.fn(),
    disconnect: jest.fn(),
    stop: jest.fn(),
    start: jest.fn(),
    onended: null as (() => void) | null,
    buffer: null,
  };
  const destination = { stream: { getAudioTracks: () => [{}] } };
  const context = {
    close: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(undefined),
    decodeAudioData: jest.fn().mockResolvedValue({}),
    createMediaStreamDestination: jest.fn(() => destination),
    createBufferSource: jest.fn(() => node),
  };
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => context),
  });
  const room = {
    localParticipant: {
      publishTrack: jest.fn().mockResolvedValue(undefined),
      unpublishTrack: jest.fn().mockResolvedValue(undefined),
    },
  };
  const file = new File([], 'recording.wav', { type: 'audio/wav' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: jest.fn().mockResolvedValue(new ArrayBuffer(4)),
  });
  const mark = jest.fn();
  const recording = createVoiceRecording(file, mark);
  return { node, context, room, mark, recording, signal: new AbortController() };
}

it('publishes once, plays only on explicit action, and retains the publication between plays', async () => {
  const f = fixture();
  const destination = await f.recording.start(f.room as unknown as Room, f.signal.signal);
  expect(f.node.start).not.toHaveBeenCalled();
  await f.recording.play(destination);
  f.node.onended!();
  await f.recording.play(destination);
  expect(f.room.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
  expect(f.node.connect).toHaveBeenCalledWith(destination);
  expect(f.node.start).toHaveBeenCalledTimes(2);
  await f.recording.dispose();
  await f.recording.dispose();
  expect(f.context.close).toHaveBeenCalledTimes(1);
  await expect(f.recording.play(destination)).rejects.toThrow('VOICE_RECORDING_NOT_READY');
});

it('fails on invalid audio without publishing or silently using the microphone', async () => {
  const f = fixture();
  f.context.decodeAudioData.mockRejectedValue(new Error('DECODE_FAILED'));
  await expect(f.recording.start(f.room as unknown as Room, f.signal.signal)).rejects.toThrow(
    'DECODE_FAILED',
  );
  expect(f.room.localParticipant.publishTrack).not.toHaveBeenCalled();
  await f.recording.dispose();
});

it('unpublishes the exact late publication when Off occurs while publishing', async () => {
  const f = fixture();
  let release!: () => void;
  f.room.localParticipant.publishTrack.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const starting = f.recording.start(f.room as unknown as Room, f.signal.signal);
  await Promise.resolve();
  await Promise.resolve();
  await f.recording.dispose();
  release();
  await expect(starting).rejects.toThrow('VOICE_RECORDING_CLOSED');
  expect(f.room.localParticipant.unpublishTrack).toHaveBeenCalledWith(
    f.room.localParticipant.publishTrack.mock.calls[0][0],
  );
  expect(f.context.createBufferSource).not.toHaveBeenCalled();
});

it('does not publish after an aborted decode', async () => {
  const f = fixture();
  f.signal.abort();
  await expect(f.recording.start(f.room as unknown as Room, f.signal.signal)).rejects.toThrow(
    'VOICE_RECORDING_CLOSED',
  );
  expect(f.room.localParticipant.publishTrack).not.toHaveBeenCalled();
});
