import { createElement } from 'react';
import { TrackInfo } from '@livekit/protocol';
import { act, render, screen } from '@testing-library/react';
import {
  ConnectionState,
  LocalAudioTrack,
  LocalTrackPublication,
  RemoteAudioTrack,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
} from 'livekit-client';
import type { TextStreamHandler, TextStreamReader } from 'livekit-client';
import type { RemoteParticipant } from 'livekit-client';
import type { VoiceCaptionPorts } from './transcription';
import type { VoiceFailurePhase } from './diagnostics';
import { useVoiceAudioLevel } from './audioLevel';
import { createVoiceRoom } from './room';
import * as journal from './journal';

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
function setup(
  captions?: VoiceCaptionPorts,
  recordingFile?: File,
  onFailure?: (phase: VoiceFailurePhase, error: Error) => void,
) {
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
  const onConnectionState = jest.fn();
  jest.spyOn(element, 'pause').mockImplementation(() => undefined);
  return {
    hooks,
    connect,
    audio,
    disconnect,
    onConnectionState,
    room,
    element,
    voice: createVoiceRoom(
      element,
      hooks,
      1000,
      () => room,
      onFailure,
      captions,
      recordingFile,
      onConnectionState,
    ),
  };
}
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function readyMicrophoneFixture(
  onFailure?: (phase: VoiceFailurePhase, error: Error) => void,
  signal = new AbortController().signal,
) {
  const fixture = setup(undefined, undefined, onFailure);
  const { room, voice } = fixture;
  let handler!: TextStreamHandler;
  jest.spyOn(room, 'registerTextStreamHandler').mockImplementation((topic, callback) => {
    if (topic === 'leaf.voice.v1') handler = callback;
  });
  await voice.ports.connect(grant, context, signal);
  Object.defineProperty(room, 'state', { configurable: true, value: ConnectionState.Connected });
  jest.spyOn(room, 'canPlaybackAudio', 'get').mockReturnValue(true);
  const participant = {
    identity: 'agent',
    isAgent: true,
    audioTrackPublications: new Map(),
  } as RemoteParticipant;
  const remote = new RemoteAudioTrack(
    { id: 'sender-stats-remote' } as MediaStreamTrack,
    'sender-stats-remote',
    {} as RTCRtpReceiver,
  );
  jest.spyOn(remote, 'attach').mockImplementation((element?: HTMLMediaElement) => {
    if (!element) throw new Error('TEST_REQUIRES_AUDIO_ELEMENT');
    return element;
  });
  jest.spyOn(remote, 'detach').mockImplementation((element: HTMLMediaElement) => element);
  const publication = new RemoteTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'sender-stats-remote' }),
    true,
  );
  publication.track = remote;
  participant.audioTrackPublications.set(publication.trackSid, publication);
  room.remoteParticipants.set(participant.identity, participant);
  const reader = {
    withAbortSignal: () => reader,
    async *[Symbol.asyncIterator]() {
      yield JSON.stringify({
        contract_version: '1',
        voice_session_id: 'session',
        type: 'session.ready',
      });
    },
  };
  handler(reader as unknown as TextStreamReader, { identity: 'agent' });
  room.emit(RoomEvent.ParticipantConnected, participant);
  for (let index = 0; index < 12; index++) await Promise.resolve();
  room.emit(RoomEvent.TrackSubscribed, remote, publication, participant);
  await voice.ports.ready(new AbortController().signal);
  jest.spyOn(room.localParticipant, 'setMicrophoneEnabled').mockResolvedValue(undefined);
  return { ...fixture, participant, remote, publication };
}

function senderPublication(read: LocalAudioTrack['getSenderStats'] | undefined) {
  const track = Object.create(LocalAudioTrack.prototype) as LocalAudioTrack;
  Object.defineProperty(track, 'getSenderStats', { value: read });
  const publication = new LocalTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'sender-stats-local' }),
  );
  publication.track = track;
  return publication;
}

it.each([
  ['enabled', true],
  ['disabled', false],
  ['unavailable', undefined],
] as const)(
  'records actual browser capture settings as %s without device identifiers',
  async (status, value) => {
    const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);
    const fixture = await readyMicrophoneFixture();
    const getSettings = jest.fn(() => ({
      echoCancellation: value,
      noiseSuppression: value,
      autoGainControl: value,
      deviceId: 'PRIVATE_DEVICE_ID',
      groupId: 'PRIVATE_DEVICE_GROUP',
    }));
    const publication = senderPublication(jest.fn().mockResolvedValue(undefined));
    Object.defineProperty(publication.track, 'mediaStreamTrack', { value: { getSettings } });
    jest.spyOn(fixture.room.localParticipant, 'getTrackPublication').mockReturnValue(publication);
    await fixture.voice.ports.startMicrophone(new AbortController().signal);
    for (const key of ['echocancellation', 'noisesuppression', 'autogaincontrol']) {
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({
          event: `microphone.capture.${key}.${status}`,
          voice_session_id: grant.sessionId,
          conversation_id: context.conversationId,
        }),
      );
    }
    expect(getSettings).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(persist.mock.calls)).not.toContain('PRIVATE_DEVICE');
    await fixture.voice.ports.disposeMedia();
  },
);

it.each(['missing-track', 'missing-api'] as const)(
  'records unavailable capture settings without assuming enabled: %s',
  async (kind) => {
    const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);
    const fixture = await readyMicrophoneFixture();
    const publication = senderPublication(jest.fn().mockResolvedValue(undefined));
    Object.defineProperty(publication.track, 'mediaStreamTrack', { value: {} });
    jest
      .spyOn(fixture.room.localParticipant, 'getTrackPublication')
      .mockReturnValue(kind === 'missing-track' ? undefined : publication);
    await fixture.voice.ports.startMicrophone(new AbortController().signal);
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'microphone.capture_settings_unavailable',
        error_code: 'VOICE_CAPTURE_SETTINGS_UNAVAILABLE',
      }),
    );
    const settingsEvents = persist.mock.calls
      .map(([entry]) => entry.event)
      .filter((name) => name.startsWith('microphone.capture.'));
    expect(settingsEvents).toEqual([]);
    await fixture.voice.ports.disposeMedia();
  },
);

it('records capture settings read failure without leaking the exception or stopping capture', async () => {
  const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);
  const fixture = await readyMicrophoneFixture();
  const publication = senderPublication(jest.fn().mockResolvedValue(undefined));
  Object.defineProperty(publication.track, 'mediaStreamTrack', {
    value: {
      getSettings: () => {
        throw new Error('PRIVATE_DEVICE_DETAIL');
      },
    },
  });
  jest.spyOn(fixture.room.localParticipant, 'getTrackPublication').mockReturnValue(publication);
  await expect(
    fixture.voice.ports.startMicrophone(new AbortController().signal),
  ).resolves.toBeUndefined();
  expect(persist).toHaveBeenCalledWith(
    expect.objectContaining({
      event: 'microphone.capture_settings_unavailable',
      error_code: 'VOICE_CAPTURE_SETTINGS_READ_FAILED',
    }),
  );
  expect(JSON.stringify(persist.mock.calls)).not.toContain('PRIVATE_DEVICE_DETAIL');
  expect(fixture.disconnect).not.toHaveBeenCalled();
  await fixture.voice.ports.disposeMedia();
});

it('records bounded public microphone sender counters at ready and before close', async () => {
  const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);
  const fixture = await readyMicrophoneFixture();
  const stats = jest
    .fn<ReturnType<LocalAudioTrack['getSenderStats']>, []>()
    .mockResolvedValueOnce({
      type: 'audio',
      timestamp: 1,
      bytesSent: 12,
      packetsSent: 2,
      streamId: 'DO_NOT_LOG_STREAM',
    })
    .mockResolvedValueOnce({ type: 'audio', timestamp: 2, bytesSent: 120, packetsSent: 20 });
  jest
    .spyOn(fixture.room.localParticipant, 'getTrackPublication')
    .mockReturnValue(senderPublication(stats));

  await fixture.voice.ports.startMicrophone(new AbortController().signal);
  await fixture.voice.ports.disposeMedia();
  await fixture.voice.ports.disposeMedia();

  expect(stats).toHaveBeenCalledTimes(2);
  expect(stats.mock.invocationCallOrder[1]).toBeLessThan(
    fixture.disconnect.mock.invocationCallOrder[0],
  );
  expect(persist).toHaveBeenCalledWith(
    expect.objectContaining({
      event: 'microphone.sender_stats_ready',
      bytes_sent: 12,
      packets_sent: 2,
    }),
  );
  expect(persist).toHaveBeenCalledWith(
    expect.objectContaining({
      event: 'microphone.sender_stats_before_close',
      bytes_sent: 120,
      packets_sent: 20,
    }),
  );
  const snapshots = persist.mock.calls
    .map(([event]) => event)
    .filter((event) => event.event.startsWith('microphone.sender_stats_'));
  expect(snapshots).toHaveLength(2);
  expect(JSON.stringify(snapshots)).not.toContain('DO_NOT_LOG_STREAM');
});

it.each(['missing-track', 'missing-api', 'rejected', 'invalid-counters'] as const)(
  'records unavailable sender stats without fabricated counters or leaking details: %s',
  async (kind) => {
    const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);
    const fixture = await readyMicrophoneFixture();
    const stats = jest
      .fn<ReturnType<LocalAudioTrack['getSenderStats']>, []>()
      .mockImplementation(() => {
        if (kind === 'rejected') return Promise.reject(new Error('PRIVATE_DEVICE_LABEL'));
        if (kind === 'invalid-counters')
          return Promise.resolve({ type: 'audio', timestamp: 1, bytesSent: -1, packetsSent: NaN });
        return Promise.resolve(undefined);
      });
    jest
      .spyOn(fixture.room.localParticipant, 'getTrackPublication')
      .mockReturnValue(
        kind === 'missing-track'
          ? undefined
          : senderPublication(kind === 'missing-api' ? undefined : stats),
      );

    await fixture.voice.ports.startMicrophone(new AbortController().signal);
    await fixture.voice.ports.disposeMedia();
    for (let index = 0; index < 8; index++) await Promise.resolve();

    const snapshots = persist.mock.calls
      .map(([event]) => event)
      .filter((event) => event.event.startsWith('microphone.sender_stats_'));
    expect(snapshots).toHaveLength(2);
    for (const snapshot of snapshots) {
      expect(snapshot.error_code).toBe('VOICE_MICROPHONE_SENDER_STATS_UNAVAILABLE');
      expect(snapshot).not.toHaveProperty('bytes_sent');
      expect(snapshot).not.toHaveProperty('packets_sent');
    }
    expect(JSON.stringify(snapshots)).not.toContain('PRIVATE_DEVICE_LABEL');
    expect(fixture.hooks.onError).not.toHaveBeenCalled();
  },
);

it('does not delay room cleanup for pending sender stats and keeps late results on their session', async () => {
  const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);
  const fixture = await readyMicrophoneFixture();
  let finish!: (value: Awaited<ReturnType<LocalAudioTrack['getSenderStats']>>) => void;
  const stats = jest
    .fn<ReturnType<LocalAudioTrack['getSenderStats']>, []>()
    .mockResolvedValueOnce({ type: 'audio', timestamp: 1, bytesSent: 0 })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  jest
    .spyOn(fixture.room.localParticipant, 'getTrackPublication')
    .mockReturnValue(senderPublication(stats));

  await fixture.voice.ports.startMicrophone(new AbortController().signal);
  const cleanup = fixture.voice.ports.disposeMedia();
  await cleanup;

  expect(fixture.disconnect).toHaveBeenCalledTimes(1);
  expect(
    persist.mock.calls.some(([event]) => event.event === 'microphone.sender_stats_before_close'),
  ).toBe(false);

  finish({ type: 'audio', timestamp: 2, packetsSent: 9 });
  for (let index = 0; index < 8; index++) await Promise.resolve();

  const lateSnapshot = persist.mock.calls
    .map(([event]) => event)
    .find((event) => event.event === 'microphone.sender_stats_before_close');
  expect(lateSnapshot).toMatchObject({
    voice_session_id: 'session',
    conversation_id: 'conversation',
    packets_sent: 9,
  });
  expect(lateSnapshot).not.toHaveProperty('bytes_sent');
  expect(lateSnapshot).not.toHaveProperty('bytes');
});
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
it('suppresses agent disconnect failures after session shutdown has begun', async () => {
  const onFailure = jest.fn();
  const controller = new AbortController();
  const fixture = await readyMicrophoneFixture(onFailure, controller.signal);

  controller.abort();
  fixture.room.emit(RoomEvent.ParticipantDisconnected, fixture.participant);
  await Promise.resolve();

  expect(onFailure).not.toHaveBeenCalled();
  await fixture.voice.ports.disposeMedia();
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
  const requestId = 'native-playback-request';
  fixture.voice.setActiveRequestId(requestId);
  for (const type of ['playing', 'waiting', 'stalled', 'pause']) {
    fixture.element.dispatchEvent(new Event(type));
    expect(info).toHaveBeenCalledWith(
      '[NaturalVoice] Media event',
      expect.stringContaining(`"event":"playback.${type}","timestamp"`),
    );
    expect(JSON.parse(info.mock.calls.at(-1)?.[1] as string)).toMatchObject({
      request_id: requestId,
    });
  }
  expect(play).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  fixture.voice.setActiveRequestId(undefined, requestId);
  fixture.element.dispatchEvent(new Event('waiting'));
  expect(JSON.parse(info.mock.calls.at(-1)?.[1] as string)).not.toHaveProperty('request_id');
  await fixture.voice.ports.disposeMedia();
  info.mockClear();
  fixture.element.dispatchEvent(new Event('waiting'));
  expect(info).not.toHaveBeenCalled();
});
it('persists correlated reconnect events and removes their listeners on Off', async () => {
  const fixture = setup();
  const requestId = crypto.randomUUID();
  const voiceSessionId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const on = jest.spyOn(fixture.room, 'on');
  const off = jest.spyOn(fixture.room, 'off');
  const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);
  await fixture.voice.ports.connect(
    { ...grant, sessionId: voiceSessionId },
    { ...context, conversationId },
    new AbortController().signal,
  );
  const reconnectingHandler = on.mock.calls
    .filter(([event]) => event === RoomEvent.Reconnecting)
    .at(-1)?.[1];
  const signalReconnectingHandler = on.mock.calls
    .filter(([event]) => event === RoomEvent.SignalReconnecting)
    .at(-1)?.[1];
  const reconnectedHandler = on.mock.calls
    .filter(([event]) => event === RoomEvent.Reconnected)
    .at(-1)?.[1];
  expect(reconnectingHandler).toEqual(expect.any(Function));
  expect(signalReconnectingHandler).toEqual(expect.any(Function));
  expect(reconnectedHandler).toEqual(expect.any(Function));

  fixture.voice.setActiveRequestId(requestId);
  persist.mockClear();

  fixture.room.emit(RoomEvent.SignalReconnecting);
  fixture.room.emit(RoomEvent.Reconnecting);
  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting'], ['reconnecting']]);
  expect(persist.mock.calls.map(([entry]) => entry)).toEqual([
    expect.objectContaining({
      voice_session_id: voiceSessionId,
      conversation_id: conversationId,
      event: 'room.signal_reconnecting',
      request_id: requestId,
    }),
    expect.objectContaining({
      voice_session_id: voiceSessionId,
      conversation_id: conversationId,
      event: 'room.reconnecting',
      request_id: requestId,
    }),
    expect.objectContaining({
      voice_session_id: voiceSessionId,
      conversation_id: conversationId,
      event: 'room.reconnected',
      request_id: requestId,
    }),
  ]);

  fixture.voice.setActiveRequestId(undefined, requestId);
  fixture.room.emit(RoomEvent.Reconnecting);
  expect(persist.mock.calls.at(-1)?.[0]).not.toHaveProperty('request_id');

  await fixture.voice.ports.disposeMedia();
  expect(off).toHaveBeenCalledWith(RoomEvent.SignalReconnecting, signalReconnectingHandler);
  expect(off).toHaveBeenCalledWith(RoomEvent.Reconnecting, reconnectingHandler);
  expect(off).toHaveBeenCalledWith(RoomEvent.Reconnected, reconnectedHandler);
  persist.mockClear();
  fixture.onConnectionState.mockClear();
  fixture.room.emit(RoomEvent.SignalReconnecting);
  fixture.room.emit(RoomEvent.Reconnecting);
  fixture.room.emit(RoomEvent.Reconnected);
  expect(persist).not.toHaveBeenCalled();
  expect(fixture.onConnectionState).not.toHaveBeenCalled();
});
it('signals recovery only after LiveKit and the local microphone are ready', async () => {
  jest.useFakeTimers();
  const fixture = await readyMicrophoneFixture();
  fixture.onConnectionState.mockClear();
  const microphoneTrack = {
    isMuted: false,
    mediaStreamTrack: { kind: 'audio', enabled: true, readyState: 'live' },
  } as LocalAudioTrack;
  const microphonePublication = new LocalTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'sender-stats-local' }),
  );
  microphonePublication.track = microphoneTrack;
  jest
    .spyOn(fixture.room.localParticipant, 'getTrackPublication')
    .mockReturnValue(microphonePublication);

  fixture.room.emit(RoomEvent.Reconnecting);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting']]);

  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting']]);
  jest.advanceTimersByTime(500);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting'], ['microphone-ready']]);
  await fixture.voice.ports.disposeMedia();
});
it('keeps recovery pending when media reconnecting follows signal reconnected', async () => {
  jest.useFakeTimers();
  const fixture = await readyMicrophoneFixture();
  fixture.onConnectionState.mockClear();
  const microphoneTrack = {
    isMuted: false,
    mediaStreamTrack: { kind: 'audio', enabled: true, readyState: 'live' },
  } as LocalAudioTrack;
  const microphonePublication = new LocalTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'sender-stats-local' }),
  );
  microphonePublication.track = microphoneTrack;
  jest
    .spyOn(fixture.room.localParticipant, 'getTrackPublication')
    .mockReturnValue(microphonePublication);

  fixture.room.emit(RoomEvent.SignalReconnecting);
  fixture.room.emit(RoomEvent.Reconnected);
  fixture.room.emit(RoomEvent.Reconnecting);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting'], ['reconnecting']]);

  jest.advanceTimersByTime(500);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting'], ['reconnecting']]);

  fixture.room.emit(RoomEvent.Reconnected);
  jest.advanceTimersByTime(500);
  expect(fixture.onConnectionState.mock.calls).toEqual([
    ['reconnecting'],
    ['reconnecting'],
    ['microphone-ready'],
  ]);
  await fixture.voice.ports.disposeMedia();
});
it('re-enters recovery when LiveKit reports transport loss after recovery settles', async () => {
  jest.useFakeTimers();
  const fixture = await readyMicrophoneFixture();
  fixture.onConnectionState.mockClear();
  const microphoneTrack = {
    isMuted: false,
    mediaStreamTrack: { kind: 'audio', enabled: true, readyState: 'live' },
  } as LocalAudioTrack;
  const microphonePublication = new LocalTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'sender-stats-local' }),
  );
  microphonePublication.track = microphoneTrack;
  jest
    .spyOn(fixture.room.localParticipant, 'getTrackPublication')
    .mockReturnValue(microphonePublication);

  fixture.room.emit(RoomEvent.SignalReconnecting);
  fixture.room.emit(RoomEvent.Reconnected);
  jest.advanceTimersByTime(500);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting'], ['microphone-ready']]);

  jest.advanceTimersByTime(12_000);
  fixture.room.emit(RoomEvent.Reconnecting);
  expect(fixture.onConnectionState.mock.calls).toEqual([
    ['reconnecting'],
    ['microphone-ready'],
    ['reconnecting'],
  ]);
  await fixture.voice.ports.disposeMedia();
});
it('reports terminal LiveKit disconnects and ignores disconnects after media disposal', async () => {
  const connection = new AbortController();
  const onFailure = jest.fn((_phase: VoiceFailurePhase, _error: Error) => connection.abort());
  const fixture = setup(undefined, undefined, onFailure);
  const on = jest.spyOn(fixture.room, 'on');
  const off = jest.spyOn(fixture.room, 'off');
  const persist = jest.spyOn(journal, 'persistVoiceEvent').mockImplementation(() => undefined);

  await fixture.voice.ports.connect(grant, context, connection.signal);
  const disconnectedHandler = on.mock.calls
    .filter(([event]) => event === RoomEvent.Disconnected)
    .at(0)?.[1];
  expect(disconnectedHandler).toEqual(expect.any(Function));

  fixture.room.emit(RoomEvent.Disconnected, undefined);
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(onFailure).toHaveBeenCalledWith('room', expect.any(Error));
  expect(onFailure.mock.calls[0][1].message).toBe('VOICE_ROOM_DISCONNECTED');
  expect(persist).toHaveBeenCalledWith(expect.objectContaining({ event: 'room.disconnected' }));

  await fixture.voice.ports.disposeMedia();
  expect(off).toHaveBeenCalledWith(RoomEvent.Disconnected, disconnectedHandler);

  onFailure.mockClear();
  fixture.room.emit(RoomEvent.Disconnected, undefined);
  expect(onFailure).not.toHaveBeenCalled();
});
it('fails recovery when the local microphone track was not restored', async () => {
  jest.useFakeTimers();
  const onFailure = jest.fn();
  const fixture = await readyMicrophoneFixture(onFailure);
  fixture.onConnectionState.mockClear();
  jest.spyOn(fixture.room.localParticipant, 'getTrackPublication').mockReturnValue(undefined);

  fixture.room.emit(RoomEvent.Reconnecting);
  fixture.room.emit(RoomEvent.Reconnected);

  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting']]);
  expect(onFailure).not.toHaveBeenCalled();
  jest.advanceTimersByTime(500);
  expect(onFailure).toHaveBeenCalledWith('media', expect.any(Error));
  expect(onFailure.mock.calls[0][1].message).toBe('VOICE_MICROPHONE_NOT_RESTORED');
  await fixture.voice.ports.disposeMedia();
});
it('does not report room recovery if LiveKit is still disconnected', async () => {
  const fixture = await readyMicrophoneFixture();
  fixture.onConnectionState.mockClear();

  Object.defineProperty(fixture.room, 'state', {
    configurable: true,
    value: ConnectionState.Connecting,
  });
  fixture.room.emit(RoomEvent.Reconnecting);
  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting']]);
  await fixture.voice.ports.disposeMedia();
});
it('does not report room recovery after media disposal', async () => {
  jest.useFakeTimers();
  const fixture = setup();
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  Object.defineProperty(fixture.room, 'state', {
    configurable: true,
    value: ConnectionState.Connected,
  });

  fixture.room.emit(RoomEvent.Reconnecting);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting']]);
  const timersBeforeReconnected = jest.getTimerCount();
  fixture.room.emit(RoomEvent.Reconnected);
  expect(jest.getTimerCount()).toBe(timersBeforeReconnected + 1);
  await fixture.voice.ports.disposeMedia();
  expect(jest.getTimerCount()).toBe(timersBeforeReconnected);
  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.onConnectionState.mock.calls).toEqual([['reconnecting']]);
});
it('retries reconnect listener cleanup after a synchronous Off failure', async () => {
  const { voice, room, disconnect } = setup();
  const on = jest.spyOn(room, 'on');
  await voice.ports.connect(grant, context, new AbortController().signal);
  const reconnectingHandler = on.mock.calls
    .filter(([event]) => event === RoomEvent.Reconnecting)
    .at(-1)?.[1];
  const originalOff = room.off;
  let failed = false;
  const off = jest.spyOn(room, 'off').mockImplementation((...args) => {
    if (args[0] === RoomEvent.Reconnecting && args[1] === reconnectingHandler && !failed) {
      failed = true;
      throw new Error('reconnecting listener removal failed');
    }
    return originalOff.apply(room, args);
  });

  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
  const ownListenerRemovals = () =>
    off.mock.calls.filter(
      ([event, listener]) => event === RoomEvent.Reconnecting && listener === reconnectingHandler,
    );
  expect(ownListenerRemovals()).toHaveLength(1);
  await voice.ports.disposeMedia();
  expect(ownListenerRemovals()).toHaveLength(2);
  expect(disconnect).toHaveBeenCalledTimes(1);
});
it('correlates remote and playback PCM across pauses, reconnects and stale cancellations', async () => {
  const originalContext = window.AudioContext;
  const originalStream = window.MediaStream;
  const originalFrame = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let nextFrame: FrameRequestCallback | undefined;
  const amplitudes = [0, 0, 0];
  const source = { connect: jest.fn(), disconnect: jest.fn() };
  let analyserIndex = 0;
  const createAnalyser = () => {
    const index = analyserIndex++ % amplitudes.length;
    return {
      fftSize: 512,
      connect: jest.fn(),
      disconnect: jest.fn(),
      getFloatTimeDomainData: jest.fn((buffer: Float32Array) => buffer.fill(amplitudes[index])),
    };
  };
  const gain = { gain: { value: 1 }, connect: jest.fn(), disconnect: jest.fn() };
  const audioContext = {
    state: 'running',
    destination: {},
    onstatechange: null,
    createGain: jest.fn(() => gain),
    createMediaStreamSource: jest.fn(() => source),
    createAnalyser: jest.fn(createAnalyser),
    close: jest.fn().mockResolvedValue(undefined),
  };
  class ProbeStream {
    constructor(private tracks: Pick<MediaStreamTrack, 'readyState' | 'stop'>[] = []) {}

    getAudioTracks() {
      return this.tracks;
    }

    getTracks() {
      return this.tracks;
    }
  }
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => audioContext),
  });
  Object.defineProperty(window, 'MediaStream', { configurable: true, value: ProbeStream });
  window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  window.cancelAnimationFrame = jest.fn();

  const fixture = setup();
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const persisted = jest.spyOn(journal, 'persistVoiceEvent');
  const capturedTrack = { readyState: 'live' as const, stop: jest.fn() };
  Object.defineProperty(fixture.element, 'captureStream', {
    configurable: true,
    value: () => new ProbeStream([capturedTrack]),
  });
  let handler!: TextStreamHandler;
  jest.spyOn(fixture.room, 'registerTextStreamHandler').mockImplementation((_topic, callback) => {
    handler = callback;
  });
  try {
    await fixture.voice.ports.connect(grant, context, new AbortController().signal);
    const reader = {
      withAbortSignal: () => reader,
      async *[Symbol.asyncIterator]() {
        yield JSON.stringify({
          contract_version: '1',
          voice_session_id: grant.sessionId,
          type: 'session.ready',
        });
      },
    };
    const participant = {
      identity: 'agent',
      isAgent: true,
      audioTrackPublications: new Map(),
    } as RemoteParticipant;
    fixture.room.remoteParticipants.set(participant.identity, participant);
    handler(reader as unknown as TextStreamReader, { identity: participant.identity });
    fixture.room.emit(RoomEvent.ParticipantConnected, participant);
    for (let index = 0; index < 12; index++) await Promise.resolve();
    expect(fixture.voice.getBridge()?.getAgentIdentity()).toBe(participant.identity);

    const requestId = crypto.randomUUID();
    const olderRequestId = crypto.randomUUID();
    fixture.voice.setActiveRequestId(olderRequestId);
    fixture.voice.setActiveRequestId(requestId);
    fixture.voice.setActiveRequestId(undefined, olderRequestId);
    const track = new RemoteAudioTrack(
      { id: 'request-correlation', readyState: 'live' } as MediaStreamTrack,
      'request-correlation',
      {} as RTCRtpReceiver,
    );
    jest.spyOn(track, 'attach').mockImplementation((element?: HTMLMediaElement) => {
      if (!element) throw new Error('TEST_REQUIRES_AUDIO_ELEMENT');
      Object.defineProperty(element, 'srcObject', {
        configurable: true,
        writable: true,
        value: new ProbeStream([track.mediaStreamTrack]),
      });
      return element;
    });
    jest.spyOn(track, 'detach').mockImplementation((element: HTMLMediaElement) => element);
    const publication = new RemoteTrackPublication(
      Track.Kind.Audio,
      new TrackInfo({ sid: 'request-correlation' }),
      true,
    );
    publication.track = track;
    participant.audioTrackPublications.set(publication.trackSid, publication);
    fixture.room.emit(RoomEvent.TrackSubscribed, track, publication, participant);

    expect(nextFrame).toBeDefined();
    nextFrame!(0);
    amplitudes.fill(0.1);
    nextFrame!(16);
    const newerRequestId = crypto.randomUUID();
    fixture.voice.setActiveRequestId(newerRequestId);
    amplitudes.fill(0);
    nextFrame!(32);

    const outputEvents = info.mock.calls
      .filter(([label]) => label === '[NaturalVoice] Media event')
      .map(([, payload]) => JSON.parse(payload as string))
      .filter((entry) =>
        [
          'benchmark.remote_start',
          'benchmark.remote_end',
          'benchmark.output_start',
          'benchmark.output_end',
          'benchmark.output_input_start',
          'benchmark.output_input_end',
        ].includes(entry.event),
      );
    expect(outputEvents).toMatchObject([
      { event: 'benchmark.remote_start', request_id: requestId },
      { event: 'benchmark.output_input_start', request_id: requestId },
      { event: 'benchmark.output_start', request_id: requestId },
      { event: 'benchmark.remote_end', request_id: requestId },
      { event: 'benchmark.output_input_end', request_id: requestId },
      { event: 'benchmark.output_end', request_id: requestId },
    ]);
    expect(persisted).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'benchmark.output_start', request_id: requestId }),
    );

    fixture.room.emit(RoomEvent.Reconnecting);
    expect(JSON.parse(info.mock.calls.at(-1)?.[1] as string)).toMatchObject({
      event: 'room.reconnecting',
      request_id: requestId,
    });
    fixture.room.emit(RoomEvent.Reconnected);
    expect(JSON.parse(info.mock.calls.at(-1)?.[1] as string)).toMatchObject({
      event: 'room.reconnected',
      request_id: requestId,
    });
    fixture.voice.setActiveRequestId(requestId);

    // An amplitude dip is a speech pause, not the end of the request.
    fixture.element.dispatchEvent(new Event('waiting'));
    expect(JSON.parse(info.mock.calls.at(-1)?.[1] as string)).toMatchObject({
      event: 'playback.waiting',
      request_id: requestId,
    });
    amplitudes.fill(0.1);
    nextFrame!(40);
    const resumedStart = info.mock.calls
      .filter(([label]) => label === '[NaturalVoice] Media event')
      .map(([, payload]) => JSON.parse(payload as string))
      .filter((entry) => entry.event === 'benchmark.remote_start')
      .at(-1);
    expect(resumedStart).toMatchObject({ request_id: requestId });
    const resumedOutput = info.mock.calls
      .filter(([label]) => label === '[NaturalVoice] Media event')
      .map(([, payload]) => JSON.parse(payload as string))
      .filter((entry) => entry.event === 'benchmark.output_start')
      .at(-1);
    expect(resumedOutput).toMatchObject({ request_id: requestId });
    fixture.element.dispatchEvent(new Event('waiting'));
    expect(JSON.parse(info.mock.calls.at(-1)?.[1] as string)).toMatchObject({
      event: 'playback.waiting',
      request_id: requestId,
    });
    amplitudes.fill(0);
    nextFrame!(44);

    // The decoded and captureStream probes drain independently of remote PCM.
    expect(audioContext.createAnalyser).toHaveBeenCalledTimes(3);
    fixture.voice.setActiveRequestId(requestId);
    amplitudes.fill(0.1);
    nextFrame!(60);
    fixture.voice.setActiveRequestId(newerRequestId);
    amplitudes[0] = 0;
    nextFrame!(64);
    amplitudes[0] = 0.1;
    nextFrame!(68);
    amplitudes[1] = 0;
    nextFrame!(72);
    amplitudes[2] = 0;
    nextFrame!(76);
    const lastEvent = (event: string) =>
      info.mock.calls
        .filter(([label]) => label === '[NaturalVoice] Media event')
        .map(([, payload]) => JSON.parse(payload as string))
        .filter((entry) => entry.event === event)
        .at(-1);
    expect(lastEvent('benchmark.remote_start')).toMatchObject({ request_id: newerRequestId });
    expect(lastEvent('benchmark.output_input_end')).toMatchObject({ request_id: requestId });
    expect(lastEvent('benchmark.output_end')).toMatchObject({ request_id: requestId });

    amplitudes.fill(0.1);
    nextFrame!(80);
    expect(lastEvent('benchmark.output_start')).toMatchObject({ request_id: newerRequestId });
    fixture.voice.setActiveRequestId(undefined, newerRequestId);
    amplitudes.fill(0);
    nextFrame!(84);
    // Cancellation clears future associations, not the identity of a draining segment.
    expect(lastEvent('benchmark.output_input_end')).toMatchObject({ request_id: newerRequestId });
    expect(lastEvent('benchmark.output_end')).toMatchObject({ request_id: newerRequestId });
    const priorCallCount = info.mock.calls.length;
    amplitudes.fill(0.1);
    nextFrame!(88);
    const uncorrelatedStart = info.mock.calls
      .slice(priorCallCount)
      .filter(([label]) => label === '[NaturalVoice] Media event')
      .map(([, payload]) => JSON.parse(payload as string))
      .find((entry) => entry.event === 'benchmark.remote_start');
    expect(uncorrelatedStart).not.toHaveProperty('request_id');
    const uncorrelatedOutput = info.mock.calls
      .slice(priorCallCount)
      .filter(([label]) => label === '[NaturalVoice] Media event')
      .map(([, payload]) => JSON.parse(payload as string))
      .find((entry) => entry.event === 'benchmark.output_start');
    expect(uncorrelatedOutput).toBeDefined();
    expect(uncorrelatedOutput).not.toHaveProperty('request_id');
    expect(lastEvent('benchmark.output_input_start')).not.toHaveProperty('request_id');
    // A known next request cannot retroactively label an unassociated segment.
    fixture.voice.setActiveRequestId(requestId);
    amplitudes.fill(0);
    nextFrame!(92);
    expect(lastEvent('benchmark.output_input_end')).not.toHaveProperty('request_id');
    expect(lastEvent('benchmark.output_end')).not.toHaveProperty('request_id');
    amplitudes.fill(0.1);
    nextFrame!(96);
    fixture.room.emit(RoomEvent.TrackUnsubscribed, track, publication, participant);
    // Remote removal clears its latch before the output probes are removed.
    expect(lastEvent('benchmark.output_input_track_removed')).toMatchObject({
      request_id: requestId,
    });
    expect(lastEvent('benchmark.output_track_removed')).toMatchObject({ request_id: requestId });
    fixture.room.emit(RoomEvent.TrackSubscribed, track, publication, participant);
    fixture.voice.setActiveRequestId(requestId);
    nextFrame!(100);
    const failSample = () => {
      throw new Error('PCM sample unavailable');
    };
    audioContext.createAnalyser.mock.results[5].value.getFloatTimeDomainData.mockImplementationOnce(
      failSample,
    );
    nextFrame!(104);
    expect(lastEvent('benchmark.output_unavailable')).toMatchObject({ request_id: requestId });
    expect(lastEvent('benchmark.output_track_removed')).not.toHaveProperty('request_id');
    audioContext.createAnalyser.mock.results[4].value.getFloatTimeDomainData.mockImplementationOnce(
      failSample,
    );
    nextFrame!(108);
    expect(lastEvent('benchmark.output_input_unavailable')).toMatchObject({
      request_id: requestId,
    });
    expect(lastEvent('benchmark.output_input_track_removed')).not.toHaveProperty('request_id');
    await fixture.voice.ports.disposeMedia();
  } finally {
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: originalContext });
    Object.defineProperty(window, 'MediaStream', { configurable: true, value: originalStream });
    window.requestAnimationFrame = originalFrame;
    window.cancelAnimationFrame = originalCancel;
  }
});
it('records room disposal completion after the room has been marked closed', async () => {
  const fixture = setup();
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);

  await fixture.voice.ports.disposeMedia();

  const mediaEvents = info.mock.calls.flatMap(([label, payload]) =>
    label === '[NaturalVoice] Media event' && typeof payload === 'string'
      ? [(JSON.parse(payload) as { event: string }).event]
      : [],
  );
  expect(mediaEvents).toContain('room.dispose_start');
  expect(mediaEvents).toContain('room.dispose_complete');
});
it('records room disposal failure after the room has been marked closed', async () => {
  const fixture = setup();
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  await fixture.voice.ports.connect(grant, context, new AbortController().signal);
  jest.spyOn(fixture.room, 'off').mockImplementationOnce(() => {
    throw new Error('listener removal failed');
  });

  await expect(fixture.voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');

  const mediaEvents = info.mock.calls.flatMap(([label, payload]) =>
    label === '[NaturalVoice] Media event' && typeof payload === 'string'
      ? [(JSON.parse(payload) as { event: string }).event]
      : [],
  );
  expect(mediaEvents).toContain('room.dispose_start');
  expect(mediaEvents).toContain('room.dispose_failed');
  expect(mediaEvents).toContain('room.cleanup.active_speakers_listener_remove.failed');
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
it('retries listener removal without repeating a successful room disconnect', async () => {
  const { voice, room, disconnect } = setup({ update: jest.fn(), fail: jest.fn() });
  await voice.ports.connect(grant, context, new AbortController().signal);
  const originalUnregister = room.unregisterTextStreamHandler;
  let failedTranscriptionUnsubscribe = false;
  const unregister = jest.spyOn(room, 'unregisterTextStreamHandler');
  unregister.mockImplementation((topic) => {
    if (topic === 'lk.transcription' && !failedTranscriptionUnsubscribe) {
      failedTranscriptionUnsubscribe = true;
      throw new Error('unsubscribe failed');
    }
    return originalUnregister.call(room, topic);
  });
  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
  expect(disconnect).toHaveBeenCalledTimes(1);
  await voice.ports.disposeMedia();
  expect(unregister.mock.calls.filter(([topic]) => topic === 'lk.transcription')).toHaveLength(2);
  expect(disconnect).toHaveBeenCalledTimes(1);
});
it('continues Room cleanup and retries listener removal after a synchronous off failure', async () => {
  const { voice, room, disconnect, hooks } = setup();
  await voice.ports.connect(grant, context, new AbortController().signal);
  const originalOff = room.off;
  const off = jest
    .spyOn(room, 'off')
    .mockImplementationOnce(() => {
      throw new Error('room listener removal failed');
    })
    .mockImplementation((...args) => originalOff.apply(room, args));

  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(off).toHaveBeenCalledTimes(15);
  room.emit(RoomEvent.ActiveSpeakersChanged, []);
  expect(hooks.onError).not.toHaveBeenCalled();

  await voice.ports.disposeMedia();
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(off).toHaveBeenCalledTimes(26);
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
it('shares an in-flight room disposal instead of disconnecting the same Room twice', async () => {
  const { voice, disconnect } = setup();
  await voice.ports.connect(grant, context, new AbortController().signal);
  let finishDisconnect!: () => void;
  disconnect.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishDisconnect = resolve;
      }),
  );

  const first = voice.ports.disposeMedia();
  const second = voice.ports.disposeMedia();
  expect(second).toBe(first);
  for (let index = 0; index < 8; index++) await Promise.resolve();
  expect(disconnect).toHaveBeenCalledTimes(1);

  finishDisconnect();
  await first;
  expect(voice.getBridge()).toBeUndefined();
});
it('does not disconnect a room again when a timed-out connect settles after disposal', async () => {
  jest.useFakeTimers();
  try {
    const { voice, connect, disconnect } = setup();
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    let complete!: () => void;
    connect.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const starting = voice.ports.connect(grant, context, new AbortController().signal);
    const timedOut = starting.catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(1000);
    await expect(timedOut).resolves.toMatchObject({ message: 'VOICE_ROOM_OPERATION_TIMEOUT' });
    expect(
      info.mock.calls.some(
        ([, entry]) => typeof entry === 'string' && entry.includes('room.connect_timeout'),
      ),
    ).toBe(true);
    await voice.ports.disposeMedia();
    complete();
    for (let index = 0; index < 12; index++) await Promise.resolve();
    expect(disconnect).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
it('an aborted connection releases its exact Room even when connect settles late', async () => {
  const onFailure = jest.fn();
  const { voice, connect, disconnect } = setup(undefined, undefined, onFailure);
  let complete!: () => void;
  let finishDisconnect!: () => void;
  let activeDisconnects = 0;
  let maxActiveDisconnects = 0;
  connect.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  disconnect.mockImplementation(
    () =>
      new Promise((resolve) => {
        activeDisconnects++;
        maxActiveDisconnects = Math.max(maxActiveDisconnects, activeDisconnects);
        finishDisconnect = () => {
          activeDisconnects--;
          resolve();
        };
      }),
  );
  const abort = new AbortController();
  const connecting = voice.ports.connect(grant, context, abort.signal);
  abort.abort();
  await expect(connecting).rejects.toThrow('VOICE_ROOM_OPERATION_ABORTED');
  const cleanup = voice.ports.disposeMedia();
  for (let i = 0; i < 8 && disconnect.mock.calls.length === 0; i++) await Promise.resolve();
  expect(disconnect).toHaveBeenCalledTimes(1);
  finishDisconnect();
  await cleanup;
  complete();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(maxActiveDisconnects).toBe(1);
});
it('does not replace an aborted connection error with a late room failure', async () => {
  const onFailure = jest.fn();
  const { voice, connect, hooks } = setup(undefined, undefined, onFailure);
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
  expect(onFailure).not.toHaveBeenCalled();
});
it('reports an operation timeout immediately without waiting for a late connection to settle', async () => {
  jest.useFakeTimers();
  try {
    let complete!: () => void;
    const onFailure = jest.fn();
    const { voice, connect } = setup(undefined, undefined, onFailure);
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const persist = jest.spyOn(journal, 'persistVoiceEvent');
    connect.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const starting = voice.ports.connect(grant, context, new AbortController().signal);
    const rejected = starting.then(
      () => undefined,
      (error: unknown) => error,
    );
    await jest.advanceTimersByTimeAsync(1000);
    await expect(rejected).resolves.toMatchObject({ message: 'VOICE_ROOM_OPERATION_TIMEOUT' });
    expect(onFailure).toHaveBeenCalledWith(
      'room',
      expect.objectContaining({ message: 'VOICE_ROOM_OPERATION_TIMEOUT' }),
    );
    expect(
      info.mock.calls.some(
        ([, payload]) => typeof payload === 'string' && payload.includes('room.connect_timeout'),
      ),
    ).toBe(true);
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'room.connect_timeout',
        error_code: 'VOICE_ROOM_OPERATION_TIMEOUT',
        failure_phase: 'room',
      }),
    );
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'room.failed', failure_phase: 'room' }),
    );

    await voice.ports.disposeMedia();
    complete();
    for (let index = 0; index < 8; index++) await Promise.resolve();
    expect(onFailure).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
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
  disconnect.mockRejectedValueOnce(new Error('NETWORK_FAILED')).mockResolvedValueOnce(undefined);
  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
  expect(disconnect).toHaveBeenCalledTimes(1);
  await voice.ports.disposeMedia();
  expect(disconnect).toHaveBeenCalledTimes(2);
});
it('still disconnects a late microphone room when disabling capture fails', async () => {
  const { voice, room, disconnect } = setup();
  let handler!: TextStreamHandler;
  jest.spyOn(room, 'registerTextStreamHandler').mockImplementation((topic, callback) => {
    if (topic === 'leaf.voice.v1') handler = callback;
  });
  await voice.ports.connect(grant, context, new AbortController().signal);
  Object.defineProperty(room, 'state', {
    configurable: true,
    value: ConnectionState.Connected,
  });
  jest.spyOn(room, 'canPlaybackAudio', 'get').mockReturnValue(true);
  const participant = {
    identity: 'agent',
    isAgent: true,
    audioTrackPublications: new Map(),
  } as RemoteParticipant;
  const track = new RemoteAudioTrack(
    { id: 'late-microphone-cleanup' } as MediaStreamTrack,
    'late-microphone-cleanup',
    {} as RTCRtpReceiver,
  );
  jest.spyOn(track, 'attach').mockImplementation((element?: HTMLMediaElement) => {
    if (!element) throw new Error('TEST_REQUIRES_AUDIO_ELEMENT');
    return element;
  });
  jest.spyOn(track, 'detach').mockImplementation((element: HTMLMediaElement) => element);
  const publication = new RemoteTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'late-microphone-cleanup' }),
    true,
  );
  publication.track = track;
  participant.audioTrackPublications.set(publication.trackSid, publication);
  room.remoteParticipants.set(participant.identity, participant);
  const reader = {
    withAbortSignal: () => reader,
    async *[Symbol.asyncIterator]() {
      yield JSON.stringify({
        contract_version: '1',
        voice_session_id: 'session',
        type: 'session.ready',
      });
    },
  };
  handler(reader as unknown as TextStreamReader, { identity: 'agent' });
  room.emit(RoomEvent.ParticipantConnected, participant);
  for (let index = 0; index < 12; index++) await Promise.resolve();
  room.emit(RoomEvent.TrackSubscribed, track, publication, participant);
  await voice.ports.ready(new AbortController().signal);

  let enableMicrophone!: () => void;
  jest.spyOn(room.localParticipant, 'setMicrophoneEnabled').mockImplementation((enabled) =>
    enabled
      ? new Promise<undefined>((resolve) => {
          enableMicrophone = () => resolve(undefined);
        })
      : Promise.reject(new Error('MICROPHONE_DISABLE_FAILED')),
  );
  let finishDisconnect!: () => void;
  disconnect.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishDisconnect = resolve;
      }),
  );
  const abort = new AbortController();
  const startingMicrophone = voice.ports.startMicrophone(abort.signal);
  const rejected = startingMicrophone.then(
    () => undefined,
    (error: unknown) => error,
  );
  abort.abort();
  await expect(rejected).resolves.toMatchObject({ message: 'VOICE_ROOM_OPERATION_ABORTED' });

  const cleanup = voice.ports.disposeMedia();
  for (let index = 0; index < 8 && disconnect.mock.calls.length === 0; index++)
    await Promise.resolve();
  expect(disconnect).toHaveBeenCalledTimes(1);
  enableMicrophone();
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(disconnect).toHaveBeenCalledTimes(1);
  finishDisconnect();
  await cleanup;
  await expect(startingMicrophone).rejects.toThrow('VOICE_ROOM_OPERATION_ABORTED');
});
it('retries a room disconnect only after the previous disconnect failed', async () => {
  const { voice, disconnect } = setup();
  await voice.ports.connect(grant, context, new AbortController().signal);
  disconnect.mockRejectedValueOnce(new Error('NETWORK_FAILED')).mockResolvedValueOnce(undefined);
  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
  await voice.ports.disposeMedia();
  expect(disconnect).toHaveBeenCalledTimes(2);
});
it('retains terminal room disposal events after marking the room closed', async () => {
  const { voice } = setup();
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  await voice.ports.connect(grant, context, new AbortController().signal);
  await voice.ports.disposeMedia();
  const events = info.mock.calls
    .filter(([label]) => label === '[NaturalVoice] Media event')
    .map(([, entry]) => JSON.parse(String(entry)).event);
  expect(events).toContain('room.dispose_start');
  expect(events).toContain('room.dispose_complete');
});
it('retains the failed terminal room disposal event after marking the room closed', async () => {
  const { voice, disconnect } = setup();
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  await voice.ports.connect(grant, context, new AbortController().signal);
  disconnect.mockRejectedValue(new Error('VOICE_ROOM_DISCONNECT_FAILED'));
  await expect(voice.ports.disposeMedia()).rejects.toThrow('VOICE_ROOM_CLEANUP_FAILED');
  const events = info.mock.calls
    .filter(([label]) => label === '[NaturalVoice] Media event')
    .map(
      ([, entry]) =>
        JSON.parse(String(entry)) as { event: string; error_code?: string; failure_phase?: string },
    );
  expect(events.map(({ event }) => event)).toContain('room.dispose_failed');
  expect(events).toContainEqual(
    expect.objectContaining({
      event: 'room.cleanup.room_disconnect.failed',
      error_code: 'VOICE_ROOM_DISCONNECT_FAILED',
      failure_phase: 'cleanup',
    }),
  );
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
