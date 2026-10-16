import { Room, RoomEvent } from 'livekit-client';
import { createElement } from 'react';
import { act, render, screen } from '@testing-library/react';
import { createVoiceRoom } from './room';
import { useVoiceAudioLevel } from './audioLevel';
import type { VoiceCaptionPorts } from './transcription';
import type { TextStreamHandler, TextStreamReader } from 'livekit-client';
import type { RemoteParticipant } from 'livekit-client';

function AudioLevelProbe() {
  return createElement('output', { 'data-testid': 'audio-level' }, useVoiceAudioLevel());
}

const grant = {
  sessionId: 'session',
  contextRef: 'conversation',
  serverUrl: 'ws://127.0.0.1:17884',
  token: 'test-only',
};
const context = {
  principalId: 'user',
  groupId: '764',
  conversationId: 'conversation',
  agentId: 'agent',
  model: 'model',
  endpoint: 'agents',
};
function setup(captions?: VoiceCaptionPorts, recordingFile?: File) {
  const hooks = {
    onReady: jest.fn(),
    onTurn: jest.fn().mockResolvedValue(undefined),
    onCancel: jest.fn().mockResolvedValue(undefined),
    onError: jest.fn(),
  };
  const room = new Room();
  const connect = jest.spyOn(room, 'connect').mockResolvedValue(undefined);
  const audio = jest.spyOn(room, 'startAudio').mockResolvedValue(undefined);
  const disconnect = jest.spyOn(room, 'disconnect').mockResolvedValue(undefined);
  const element = document.createElement('audio');
  return {
    hooks,
    connect,
    audio,
    disconnect,
    room,
    element,
    voice: createVoiceRoom(element, hooks, 1000, () => room, undefined, captions, recordingFile),
  };
}
afterEach(() => jest.restoreAllMocks());
it('observes official participant order only during recording tests and removes observers on Off', async () => {
  const fixture = setup(undefined, new File(['audio'], 'test.wav', { type: 'audio/wav' }));
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  const participant = { identity: 'agent-test', kind: 4, isAgent: true } as RemoteParticipant;
  fixture.room.emit(RoomEvent.ParticipantConnected, participant);
  expect(info).toHaveBeenCalledWith(
    '[NaturalVoice] Participant event',
    expect.stringContaining('"event":"participant.connected"'),
  );
  await fixture.voice.ports.disposeMedia();
  info.mockClear();
  fixture.room.emit(RoomEvent.ParticipantConnected, participant);
  fixture.room.emit(RoomEvent.ParticipantDisconnected, participant);
  expect(info).not.toHaveBeenCalled();
});
it('does not read an unknown opening sender before official membership and rejects a non-agent', async () => {
  const fixture = setup(undefined, new File(['audio'], 'test.wav', { type: 'audio/wav' }));
  let handler!: TextStreamHandler;
  const register = jest
    .spyOn(fixture.room, 'registerTextStreamHandler')
    .mockImplementation((_topic, callback) => {
      handler = callback;
    });
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  expect(fixture.room.registerTextStreamHandler).toBe(register);
  const readAll = jest.fn().mockRejectedValue(new DOMException('aborted', 'AbortError'));
  handler({ readAll } as unknown as TextStreamReader, { identity: 'unverified-peer' });
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(info).toHaveBeenCalledWith(
    '[NaturalVoice] Sender at receive',
    expect.stringContaining('"participant_found":false'),
  );
  expect(fixture.hooks.onReady).not.toHaveBeenCalled();
  expect(readAll).not.toHaveBeenCalled();
  expect(fixture.hooks.onError).not.toHaveBeenCalled();
  const participant = { identity: 'unverified-peer', isAgent: false } as RemoteParticipant;
  fixture.room.remoteParticipants.set(participant.identity, participant);
  fixture.room.emit(RoomEvent.ParticipantConnected, participant);
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(fixture.hooks.onError).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'UNAUTHORIZED_VOICE_SENDER' }),
  );
  await fixture.voice.ports.disposeMedia();
});
it('delivers a delayed opening once to the real SDK after official agent membership', async () => {
  const fixture = setup();
  let handler!: TextStreamHandler;
  jest.spyOn(fixture.room, 'registerTextStreamHandler').mockImplementation((_topic, callback) => {
    handler = callback;
  });
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  const iterate = jest.fn();
  const reader = {
    withAbortSignal: () => reader,
    async *[Symbol.asyncIterator]() {
      iterate();
      yield JSON.stringify({
        contract_version: '1',
        voice_session_id: 'session',
        type: 'session.ready',
      });
    },
  };
  handler(reader as unknown as TextStreamReader, { identity: 'agent' });
  expect(iterate).not.toHaveBeenCalled();
  expect(fixture.hooks.onReady).not.toHaveBeenCalled();
  const participant = {
    identity: 'agent',
    isAgent: true,
    audioTrackPublications: new Map(),
  } as RemoteParticipant;
  fixture.room.remoteParticipants.set(participant.identity, participant);
  fixture.room.emit(RoomEvent.ParticipantConnected, participant);
  fixture.room.emit(RoomEvent.ParticipantConnected, participant);
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(iterate).toHaveBeenCalledTimes(1);
  expect(fixture.hooks.onReady).toHaveBeenCalledTimes(1);
  expect(fixture.hooks.onError).not.toHaveBeenCalled();
  await fixture.voice.ports.disposeMedia();
});
it('releases an unverified opening on Off and never dispatches a late participant', async () => {
  const fixture = setup();
  let handler!: TextStreamHandler;
  jest.spyOn(fixture.room, 'registerTextStreamHandler').mockImplementation((_topic, callback) => {
    handler = callback;
  });
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  const readAll = jest.fn(async ({ signal }: { signal: AbortSignal }) => {
    throw signal.reason;
  });
  handler({ readAll } as unknown as TextStreamReader, { identity: 'agent' });
  await fixture.voice.ports.disposeMedia();
  expect(readAll).toHaveBeenCalledTimes(1);
  expect(readAll.mock.calls[0][0].signal.aborted).toBe(true);
  fixture.room.emit(RoomEvent.ParticipantConnected, {
    identity: 'agent',
    isAgent: true,
  } as RemoteParticipant);
  expect(fixture.hooks.onReady).not.toHaveBeenCalled();
  expect(fixture.hooks.onTurn).not.toHaveBeenCalled();
});
it('does not replace the pending opening with a second unknown sender', async () => {
  const fixture = setup();
  let handler!: TextStreamHandler;
  jest.spyOn(fixture.room, 'registerTextStreamHandler').mockImplementation((_topic, callback) => {
    handler = callback;
  });
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  const first = jest.fn(async ({ signal }: { signal: AbortSignal }) => {
    throw signal.reason;
  });
  const second = jest.fn(async ({ signal }: { signal: AbortSignal }) => {
    throw signal.reason;
  });
  handler({ readAll: first } as unknown as TextStreamReader, { identity: 'first' });
  handler({ readAll: second } as unknown as TextStreamReader, { identity: 'second' });
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
  expect(fixture.hooks.onError).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'UNAUTHORIZED_VOICE_SENDER' }),
  );
  await fixture.voice.ports.disposeMedia();
  expect(first).toHaveBeenCalledTimes(1);
});
it('never dispatches a pending opening after the existing connection signal is aborted', async () => {
  const fixture = setup();
  let handler!: TextStreamHandler;
  jest.spyOn(fixture.room, 'registerTextStreamHandler').mockImplementation((_topic, callback) => {
    handler = callback;
  });
  const controller = new AbortController();
  await fixture.voice.ports.connect(grant, context, controller.signal);
  const readAll = jest.fn(async ({ signal }: { signal: AbortSignal }) => {
    throw signal.reason;
  });
  handler({ readAll } as unknown as TextStreamReader, { identity: 'agent' });
  controller.abort();
  fixture.room.emit(RoomEvent.ParticipantConnected, {
    identity: 'agent',
    isAgent: true,
  } as RemoteParticipant);
  expect(readAll).not.toHaveBeenCalled();
  expect(fixture.hooks.onReady).not.toHaveBeenCalled();
  await fixture.voice.ports.disposeMedia();
  expect(readAll).toHaveBeenCalledTimes(1);
});
it('records native playback transitions without changing playback and removes observers on Off', async () => {
  const fixture = setup();
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const play = jest.spyOn(fixture.element, 'play');
  const pause = jest.spyOn(fixture.element, 'pause');
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  for (const type of ['playing', 'waiting', 'stalled', 'pause']) {
    fixture.element.dispatchEvent(new Event(type));
    expect(info).toHaveBeenCalledWith(
      '[NaturalVoice] Media event',
      expect.stringContaining(`playback.${type}`),
    );
  }
  expect(play).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  await fixture.voice.ports.disposeMedia();
  info.mockClear();
  fixture.element.dispatchEvent(new Event('waiting'));
  expect(info).not.toHaveBeenCalled();
});
it('registers one official transcription listener on the existing room and removes it on Off', async () => {
  const { voice, room, connect } = setup({ update: jest.fn(), fail: jest.fn() });
  const register = jest.spyOn(room, 'registerTextStreamHandler');
  const unregister = jest.spyOn(room, 'unregisterTextStreamHandler');
  await voice.ports.connect(grant, context, new AbortController().signal);
  expect(register.mock.calls.filter(([topic]) => topic === 'lk.transcription')).toHaveLength(1);
  room.emit(RoomEvent.Reconnecting);
  room.emit(RoomEvent.Reconnected);
  expect(register.mock.calls.filter(([topic]) => topic === 'lk.transcription')).toHaveLength(1);
  expect(connect).toHaveBeenCalledTimes(1);
  await voice.ports.disposeMedia();
  await voice.ports.disposeMedia();
  expect(unregister.mock.calls.filter(([topic]) => topic === 'lk.transcription')).toHaveLength(1);
});
it('still disconnects the room when removing its transcription listener fails', async () => {
  const { voice, room, disconnect } = setup({ update: jest.fn(), fail: jest.fn() });
  await voice.ports.connect(grant, context, new AbortController().signal);
  const unregister = jest.spyOn(room, 'unregisterTextStreamHandler');
  unregister.mockImplementation((topic) => {
    if (topic === 'lk.transcription') throw new Error('unsubscribe failed');
  });
  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
  expect(disconnect).toHaveBeenCalledTimes(1);
});
it('does not connect or capture on construction; registers SDK before explicit connect', async () => {
  const { voice, connect, room } = setup();
  expect(connect).not.toHaveBeenCalled();
  const register = jest.spyOn(room, 'registerTextStreamHandler');
  await voice.ports.connect(grant, context, new AbortController().signal);
  expect(register.mock.invocationCallOrder[0]).toBeLessThan(connect.mock.invocationCallOrder[0]);
  expect(voice.getBridge()).toBeDefined();
  await voice.ports.disposeMedia();
  expect(voice.getBridge()).toBeUndefined();
});
it('an aborted connection releases its exact Room even when connect settles late', async () => {
  const { voice, connect, disconnect } = setup();
  let complete!: () => void;
  connect.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const abort = new AbortController();
  const connecting = voice.ports.connect(grant, context, abort.signal);
  abort.abort();
  await expect(connecting).rejects.toThrow('VOICE_ROOM_OPERATION_ABORTED');
  await voice.ports.disposeMedia();
  complete();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(disconnect).toHaveBeenCalledTimes(2);
});
it('does not replace an aborted connection error with a late room failure', async () => {
  const { voice, connect, hooks } = setup();
  let fail!: (error: Error) => void;
  connect.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  const abort = new AbortController();
  const connecting = voice.ports.connect(grant, context, abort.signal);
  abort.abort();
  await expect(connecting).rejects.toThrow('VOICE_ROOM_OPERATION_ABORTED');
  await voice.ports.disposeMedia();
  fail(new Error('ICE_FAILED'));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(hooks.onError).not.toHaveBeenCalled();
});
it('refuses capture without SDK and track readiness and cancels pending ready', async () => {
  const { voice } = setup();
  await voice.ports.connect(grant, context, new AbortController().signal);
  await expect(voice.ports.startMicrophone(new AbortController().signal)).rejects.toThrow(
    'VOICE_ROOM_NOT_READY',
  );
  const abort = new AbortController();
  const waiting = voice.ports.ready(abort.signal);
  abort.abort();
  await expect(waiting).rejects.toThrow('VOICE_ROOM_OPERATION_ABORTED');
  await voice.ports.disposeMedia();
});
it('does not hide a failed disconnect as successful cleanup', async () => {
  const { voice, disconnect } = setup();
  await voice.ports.connect(grant, context, new AbortController().signal);
  disconnect.mockRejectedValue(new Error('NETWORK_FAILED'));
  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
});
it('reports only the local microphone level and clears the meter when the room closes', async () => {
  const { voice, room } = setup();
  render(createElement(AudioLevelProbe));
  await voice.ports.connect(grant, context, new AbortController().signal);

  Object.defineProperty(room.localParticipant, 'sid', { configurable: true, value: 'local-test' });
  act(() => {
    room.emit(RoomEvent.ActiveSpeakersChanged, [
      { sid: 'local-test', audioLevel: 0.65 } as typeof room.localParticipant,
    ]);
  });
  expect(screen.getByTestId('audio-level')).toHaveTextContent('0.65');

  await act(async () => voice.ports.disposeMedia());
  expect(screen.getByTestId('audio-level')).toHaveTextContent('0');
  act(() => {
    room.emit(RoomEvent.ActiveSpeakersChanged, [
      { sid: 'local-test', audioLevel: 0.9 } as typeof room.localParticipant,
    ]);
  });
  expect(screen.getByTestId('audio-level')).toHaveTextContent('0');
});
