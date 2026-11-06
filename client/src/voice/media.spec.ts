import { ParticipantInfo, TrackInfo } from '@livekit/protocol';
import {
  Room,
  RoomEvent,
  ConnectionState,
  RemoteAudioTrack,
  RemoteParticipant,
  RemoteTrackPublication,
  Track,
} from 'livekit-client';
import { createVoiceSession } from './session';
import { createVoiceMedia } from './media';

/** Actual unconnected Room event bus; remote track and peer are controlled network fixtures. */
function setup() {
  const room = new Room();
  room.state = ConnectionState.Connected;
  jest.spyOn(room, 'canPlaybackAudio', 'get').mockReturnValue(true);
  let identity: string | undefined;
  const bridge = { getAgentIdentity: () => identity };
  const track = new RemoteAudioTrack(
    { id: 'fixture' } as MediaStreamTrack,
    'sid',
    {} as RTCRtpReceiver,
  );
  jest.spyOn(track, 'attach').mockImplementation((element?: HTMLMediaElement) => {
    if (!element) throw new Error('TEST_REQUIRES_AUDIO_ELEMENT');
    return element;
  });
  jest.spyOn(track, 'detach').mockImplementation((element: HTMLMediaElement) => element);
  const publication = new RemoteTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'audio' }),
    true,
  );
  publication.track = track;
  const participant = {
    identity: 'verified-agent',
    audioTrackPublications: new Map([['audio', publication]]),
  } as RemoteParticipant;
  room.remoteParticipants.set(participant.identity, participant);
  const onFailure = jest.fn();
  const element = document.createElement('audio');
  jest.spyOn(element, 'pause').mockImplementation(() => undefined);
  const media = createVoiceMedia(room, bridge, element, onFailure);
  return {
    room,
    media,
    track,
    publication,
    participant,
    onFailure,
    element,
    verify: () => {
      identity = participant.identity;
      media.refresh();
    },
  };
}
it('does not attach an early subscribed track until the SDK verifies its sender', () => {
  const fixture = setup();
  fixture.room.emit(
    RoomEvent.TrackSubscribed,
    fixture.track,
    fixture.publication,
    fixture.participant,
  );
  expect(fixture.track.attach).not.toHaveBeenCalled();
  fixture.verify();
  expect(fixture.track.attach).toHaveBeenCalledTimes(1);
  expect(fixture.media.isReady()).toBe(true);
  fixture.media.dispose();
  expect(fixture.track.detach).toHaveBeenCalledTimes(1);
});
it('starts the microphone when the verified agent is present before its audio track is published', async () => {
  const fixture = setup();
  fixture.publication.track = undefined;
  fixture.verify();

  await expect(fixture.media.wait(new AbortController().signal)).resolves.toBeUndefined();
  expect(fixture.track.attach).not.toHaveBeenCalled();
  expect(fixture.media.canStartMicrophone()).toBe(true);
  expect(fixture.media.isReady()).toBe(false);
  fixture.media.dispose();
});
it('removes listeners even when the browser fails to detach audio', () => {
  const fixture = setup();
  fixture.verify();
  Object.defineProperty(fixture.element, 'srcObject', {
    configurable: true,
    writable: true,
    value: {},
  });
  const pause = jest.spyOn(fixture.element, 'pause').mockImplementation(() => undefined);
  jest.spyOn(fixture.track, 'detach').mockImplementation(() => {
    throw new Error('detach failed');
  });
  expect(() => fixture.media.dispose()).toThrow('detach failed');
  expect(pause).toHaveBeenCalledTimes(1);
  expect(fixture.element.srcObject).toBeNull();
  fixture.room.emit(RoomEvent.ParticipantDisconnected, fixture.participant);
  expect(fixture.onFailure).not.toHaveBeenCalled();
  expect(fixture.media.isReady()).toBe(false);
});
it('retries a failed unsubscribe detach during Off and does not report stale media as ready', () => {
  const fixture = setup();
  fixture.verify();
  Object.defineProperty(fixture.element, 'srcObject', {
    configurable: true,
    writable: true,
    value: {},
  });
  jest.spyOn(fixture.element, 'pause').mockImplementation(() => undefined);
  jest
    .spyOn(fixture.track, 'detach')
    .mockImplementationOnce(() => {
      throw new Error('transient detach failure');
    })
    .mockImplementation(() => fixture.element);

  expect(() =>
    fixture.room.emit(
      RoomEvent.TrackUnsubscribed,
      fixture.track,
      fixture.publication,
      fixture.participant,
    ),
  ).not.toThrow();
  expect(fixture.onFailure).toHaveBeenCalledWith(new Error('VOICE_AUDIO_DETACH_FAILED'));
  expect(fixture.media.isReady()).toBe(false);
  expect(fixture.element.srcObject).toBeNull();

  expect(() => fixture.media.dispose()).not.toThrow();
  expect(fixture.track.detach).toHaveBeenCalledTimes(2);
});
it('attempts every listener removal and audio detach when one listener removal throws', () => {
  const fixture = setup();
  fixture.verify();
  const originalOff = fixture.room.off;
  const off = jest
    .spyOn(fixture.room, 'off')
    .mockImplementationOnce(() => {
      throw new Error('listener removal failed');
    })
    .mockImplementation((...args) => originalOff.apply(fixture.room, args));

  expect(() => fixture.media.dispose()).toThrow('listener removal failed');
  expect(off).toHaveBeenCalledTimes(8);
  expect(fixture.track.detach).toHaveBeenCalledTimes(1);
  expect(() => fixture.media.dispose()).not.toThrow();
  expect(off).toHaveBeenCalledTimes(16);
});
it('keeps the same track attached across speaker changes and repeated refresh', () => {
  const fixture = setup();
  fixture.verify();
  for (let index = 0; index < 20; index++) {
    fixture.room.emit(RoomEvent.ActiveSpeakersChanged, []);
    fixture.media.refresh();
    fixture.room.emit(
      RoomEvent.TrackSubscribed,
      fixture.track,
      fixture.publication,
      fixture.participant,
    );
  }
  expect(fixture.track.attach).toHaveBeenCalledTimes(1);
  expect(fixture.track.detach).not.toHaveBeenCalled();
  expect(fixture.onFailure).not.toHaveBeenCalled();
  fixture.media.dispose();
});
it('ignores another participant and removes listeners on dispose', () => {
  const fixture = setup();
  fixture.verify();
  const wrong = { ...fixture.participant, identity: 'another-agent' } as RemoteParticipant;
  fixture.room.emit(RoomEvent.ParticipantDisconnected, wrong);
  expect(fixture.onFailure).not.toHaveBeenCalled();
  fixture.media.dispose();
  fixture.room.emit(RoomEvent.ParticipantDisconnected, fixture.participant);
  expect(fixture.onFailure).not.toHaveBeenCalled();
});
it('does not report ready if browser playback is blocked; wait is cancellable', async () => {
  const fixture = setup();
  jest.spyOn(fixture.room, 'canPlaybackAudio', 'get').mockReturnValue(false);
  fixture.verify();
  expect(fixture.media.isReady()).toBe(false);
  const abort = new AbortController();
  const waiting = fixture.media.wait(abort.signal);
  abort.abort();
  await expect(waiting).rejects.toThrow('VOICE_MEDIA_WAIT_ABORTED');
  fixture.media.dispose();
});
it('keeps the session alive when LiveKit replaces an audio track', () => {
  const fixture = setup();
  fixture.verify();
  const replacement = new RemoteAudioTrack(
    { id: 'replacement' } as MediaStreamTrack,
    'replacement-sid',
    {} as RTCRtpReceiver,
  );
  jest.spyOn(replacement, 'attach').mockImplementation((element?: HTMLMediaElement) => {
    if (!element) throw new Error('TEST_REQUIRES_AUDIO_ELEMENT');
    return element;
  });
  jest.spyOn(replacement, 'detach').mockImplementation((element: HTMLMediaElement) => element);

  // LiveKit's RemoteTrackPublication.setTrack emits Unsubscribed(old) before
  // Subscribed(new), synchronously in the same replacement operation.
  fixture.room.emit(
    RoomEvent.TrackUnsubscribed,
    fixture.track,
    fixture.publication,
    fixture.participant,
  );
  fixture.room.emit(
    RoomEvent.TrackSubscribed,
    replacement,
    fixture.publication,
    fixture.participant,
  );

  expect(fixture.onFailure).not.toHaveBeenCalled();
  expect(fixture.media.isReady()).toBe(true);
  expect(fixture.track.detach).toHaveBeenCalledWith(expect.any(HTMLAudioElement));
  expect(replacement.attach).toHaveBeenCalledTimes(1);
  fixture.media.dispose();
});
it('reports a real audio-track loss only after the replacement grace period', () => {
  jest.useFakeTimers();
  try {
    const fixture = setup();
    fixture.verify();
    fixture.room.emit(
      RoomEvent.TrackUnsubscribed,
      fixture.track,
      fixture.publication,
      fixture.participant,
    );

    expect(fixture.onFailure).not.toHaveBeenCalled();
    jest.advanceTimersByTime(749);
    expect(fixture.onFailure).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(fixture.onFailure).toHaveBeenCalledWith(new Error('VOICE_AUDIO_TRACK_LOST'));
    fixture.media.dispose();
  } finally {
    jest.useRealTimers();
  }
});
it('cancels the pending audio-track failure when the room is disposed', () => {
  jest.useFakeTimers();
  try {
    const fixture = setup();
    fixture.verify();
    fixture.room.emit(
      RoomEvent.TrackUnsubscribed,
      fixture.track,
      fixture.publication,
      fixture.participant,
    );
    fixture.media.dispose();
    jest.advanceTimersByTime(750);
    expect(fixture.onFailure).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
it('disposal rejects pending media readiness and reports verified participant loss', async () => {
  const fixture = setup();
  const waiting = fixture.media.wait(new AbortController().signal);
  fixture.media.dispose();
  await expect(waiting).rejects.toThrow('VOICE_MEDIA_CLOSED');
  const second = setup();
  second.verify();
  second.room.remoteParticipants.delete(second.participant.identity);
  second.room.emit(RoomEvent.ParticipantDisconnected, second.participant);
  await Promise.resolve();
  expect(second.onFailure).toHaveBeenCalledWith(new Error('VOICE_AGENT_DISCONNECTED'));
  second.media.dispose();
});
it('does not close during the SDK synchronous restart event batch', async () => {
  const fixture = setup();
  fixture.verify();
  fixture.room.remoteParticipants.delete(fixture.participant.identity);
  fixture.room.emit(RoomEvent.ParticipantDisconnected, fixture.participant);
  fixture.room.state = ConnectionState.Reconnecting;
  fixture.room.emit(RoomEvent.Reconnecting);
  await Promise.resolve();
  expect(fixture.onFailure).not.toHaveBeenCalled();
  expect(fixture.media.isReady()).toBe(false);
  fixture.room.remoteParticipants.set(fixture.participant.identity, fixture.participant);
  fixture.room.state = ConnectionState.Connected;
  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.media.isReady()).toBe(true);
  fixture.media.dispose();
});
it('keeps the existing agent and track across a signal-only resume', () => {
  const fixture = setup();
  fixture.verify();
  fixture.room.state = ConnectionState.SignalReconnecting;
  fixture.room.emit(RoomEvent.SignalReconnecting);
  fixture.room.state = ConnectionState.Connected;
  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.onFailure).not.toHaveBeenCalled();
  expect(fixture.track.attach).toHaveBeenCalledTimes(1);
  expect(fixture.track.detach).not.toHaveBeenCalled();
  expect(fixture.media.isReady()).toBe(true);
  fixture.media.dispose();
});
it('runs SDK track removal and both session cleanup sweeps without synchronous disconnect reentry', async () => {
  const fixture = setup();
  fixture.verify();
  const sdkRoom = fixture.room as unknown as {
    handleRestarting: () => void;
    getOrCreateParticipant: (identity: string, info: ParticipantInfo) => RemoteParticipant;
  };
  fixture.room.remoteParticipants.delete(fixture.participant.identity);
  const participant = sdkRoom.getOrCreateParticipant(
    fixture.participant.identity,
    new ParticipantInfo({
      sid: 'verified-agent-sid',
      identity: fixture.participant.identity,
      tracks: [new TrackInfo({ sid: 'audio', type: 0 })],
    }),
  );
  const publication = participant.audioTrackPublications.get('audio');
  expect(publication).toBeDefined();
  jest.spyOn(fixture.track, 'stop').mockImplementation(() => undefined);
  publication!.setTrack(fixture.track);
  const unsubscribed = jest.fn();
  fixture.room.on(RoomEvent.TrackUnsubscribed, unsubscribed);
  const stopNative = jest.fn().mockResolvedValue(undefined);
  const closeServer = jest.fn().mockResolvedValue(undefined);
  const disconnect = jest.spyOn(fixture.room, 'disconnect').mockResolvedValue(undefined);
  const disposeMedia = jest.fn(async () => {
    fixture.media.dispose();
    await fixture.room.disconnect(true);
  });
  const context = {
    principalId: 'user',
    groupId: '764',
    conversationId: 'conversation',
    agentId: null,
    model: 'model',
    endpoint: 'openAI',
  };
  const session = createVoiceSession(
    context,
    {
      create: async (_context, _signal, requestId) => ({
        sessionId: 'session',
        requestId,
        contextRef: 'conversation',
        expiresAt: Date.now() + 60000,
      }),
      join: async () => ({
        sessionId: 'session',
        contextRef: 'conversation',
        serverUrl: 'test-only',
        token: 'test-only',
      }),
      connect: async () => undefined,
      ready: async () => undefined,
      startMicrophone: async () => undefined,
      stopNative,
      disposeMedia,
      close: closeServer,
    },
    1000,
  );
  await session.start();
  let closing: Promise<void> | undefined;
  fixture.onFailure.mockImplementation(() => {
    closing = session.close();
  });
  // Exercise installed Room.handleRestarting, not a hand-authored event sequence.
  // Network connect/disconnect and remote audio are controlled test boundaries.
  sdkRoom.handleRestarting();
  await Promise.resolve();
  expect(fixture.onFailure).not.toHaveBeenCalled();
  expect(session.getState()).toBe('ready');
  expect(disconnect).not.toHaveBeenCalled();
  expect(closing).toBeUndefined();
  closing = session.close();
  await closing;
  expect(session.getState()).toBe('closed');
  expect(stopNative).toHaveBeenCalledTimes(1);
  expect(closeServer).toHaveBeenCalledTimes(1);
  expect(disposeMedia).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalledTimes(2);
  expect(unsubscribed).toHaveBeenCalledTimes(1);
  expect(unsubscribed).toHaveBeenCalledWith(fixture.track, publication, participant);
  expect(fixture.track.stop).toHaveBeenCalledTimes(1);
  // SDK publication.setTrack detaches all sinks; RiverChat then removes its exact audio sink.
  expect(fixture.track.detach).toHaveBeenCalledTimes(2);
  expect(
    (fixture.track.detach as jest.Mock).mock.calls.filter((args) => args.length === 0),
  ).toHaveLength(1);
  expect(
    (fixture.track.detach as jest.Mock).mock.calls.filter((args) => args.length === 1),
  ).toHaveLength(1);
  expect(fixture.track.detach).toHaveBeenCalledWith(
    (fixture.track.attach as jest.Mock).mock.calls[0][0],
  );
  expect(fixture.media.isReady()).toBe(false);
  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.onFailure).not.toHaveBeenCalled();
  disconnect.mockRestore();
});
it('reports an absent verified agent after native reconnection', () => {
  const fixture = setup();
  fixture.verify();
  fixture.room.remoteParticipants.delete(fixture.participant.identity);
  fixture.room.emit(RoomEvent.Reconnected);
  expect(fixture.onFailure).toHaveBeenCalledWith(new Error('VOICE_AGENT_DISCONNECTED'));
  fixture.media.dispose();
});
it('waits for the first subscribed audio track after reconnect without reporting track loss', () => {
  jest.useFakeTimers();
  try {
    const fixture = setup();
    fixture.publication.track = undefined;
    fixture.verify();
    fixture.room.state = ConnectionState.Reconnecting;
    fixture.room.emit(RoomEvent.Reconnecting);
    fixture.room.state = ConnectionState.Connected;
    fixture.room.emit(RoomEvent.Reconnected);
    fixture.room.emit(RoomEvent.TrackPublished, fixture.publication, fixture.participant);
    jest.advanceTimersByTime(750);
    expect(fixture.onFailure).not.toHaveBeenCalled();
    expect(fixture.media.isReady()).toBe(false);

    fixture.publication.track = fixture.track;
    fixture.room.emit(
      RoomEvent.TrackSubscribed,
      fixture.track,
      fixture.publication,
      fixture.participant,
    );
    expect(fixture.media.isReady()).toBe(true);
    expect(fixture.onFailure).not.toHaveBeenCalled();
    fixture.media.dispose();
  } finally {
    jest.useRealTimers();
  }
});
it('preserves the existing track-replacement bound after native reconnection', () => {
  jest.useFakeTimers();
  try {
    const fixture = setup();
    fixture.verify();
    fixture.room.state = ConnectionState.Reconnecting;
    fixture.room.emit(RoomEvent.Reconnecting);
    fixture.room.emit(
      RoomEvent.TrackUnsubscribed,
      fixture.track,
      fixture.publication,
      fixture.participant,
    );
    fixture.publication.track = undefined;
    jest.advanceTimersByTime(750);
    expect(fixture.onFailure).not.toHaveBeenCalled();
    fixture.room.state = ConnectionState.Connected;
    fixture.room.emit(RoomEvent.Reconnected);
    expect(fixture.media.isReady()).toBe(false);
    jest.advanceTimersByTime(749);
    expect(fixture.onFailure).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(fixture.onFailure).toHaveBeenCalledWith(new Error('VOICE_AUDIO_TRACK_LOST'));
    fixture.media.dispose();
  } finally {
    jest.useRealTimers();
  }
});
it('ignores participant departure only when media was already disposed', () => {
  const fixture = setup();
  fixture.verify();
  fixture.media.dispose();
  fixture.room.remoteParticipants.delete(fixture.participant.identity);
  fixture.room.emit(RoomEvent.ParticipantDisconnected, fixture.participant);
  expect(fixture.onFailure).not.toHaveBeenCalled();
});
