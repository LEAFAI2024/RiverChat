import { RoomEvent, ConnectionState, Track } from 'livekit-client';
import type { Room, RemoteTrack, RemoteTrackPublication, RemoteParticipant } from 'livekit-client';
import type { VoiceTextBridge } from '@leaf/voice-text-bridge';

const TRACK_REPLACEMENT_GRACE_MS = 750;

/** Audio for the SDK-verified sender only; never creates or connects a Room. */
export function createVoiceMedia(
  room: Room,
  bridge: Pick<VoiceTextBridge, 'getAgentIdentity'>,
  audio: HTMLAudioElement,
  onFailure: (error: Error) => void,
  onEvent?: (
    event: 'media.track_attached' | 'media.track_detached',
    track: MediaStreamTrack,
  ) => void,
) {
  let active = true;
  let attached: RemoteTrack | undefined;
  let hasAttachedAudioTrack = false;
  const pendingDetach = new Set<RemoteTrack>();
  let trackLossTimer: number | undefined;
  const changed = new Set<() => void>();
  const notify = () => changed.forEach((listener) => listener());
  const releaseAudioElement = () => {
    const failures: unknown[] = [];
    try {
      audio.pause();
    } catch (error) {
      failures.push(error);
    }
    try {
      audio.srcObject = null;
    } catch (error) {
      failures.push(error);
    }
    return failures;
  };
  const clearTrackLossTimer = () => {
    if (trackLossTimer !== undefined) {
      window.clearTimeout(trackLossTimer);
      trackLossTimer = undefined;
    }
  };
  const canStartMicrophone = () =>
    active &&
    room.state === ConnectionState.Connected &&
    bridge.getAgentIdentity() !== undefined &&
    room.canPlaybackAudio;
  const ready = () => canStartMicrophone() && attached !== undefined;
  const waitForReplacement = () => {
    if (
      !active ||
      room.state !== ConnectionState.Connected ||
      attached ||
      !hasAttachedAudioTrack
    )
      return;
    clearTrackLossTimer();
    trackLossTimer = window.setTimeout(() => {
      trackLossTimer = undefined;
      if (active && room.state === ConnectionState.Connected && !attached)
        onFailure(new Error('VOICE_AUDIO_TRACK_LOST'));
    }, TRACK_REPLACEMENT_GRACE_MS);
  };
  const attach = (
    track: RemoteTrack,
    _publication: RemoteTrackPublication,
    participant: RemoteParticipant,
  ) => {
    if (
      !active ||
      participant.identity !== bridge.getAgentIdentity() ||
      track.kind !== Track.Kind.Audio
    )
      return;
    clearTrackLossTimer();
    if (attached && attached !== track) {
      onFailure(new Error('VOICE_MULTIPLE_AUDIO_TRACKS'));
      return;
    }
    if (attached === track) return;
    try {
      track.attach(audio);
      attached = track;
      hasAttachedAudioTrack = true;
    } catch (cause) {
      pendingDetach.add(track);
      const cleanupFailures = releaseAudioElement();
      const failure = new Error('VOICE_AUDIO_ATTACH_FAILED');
      failure.cause = cause;
      onFailure(
        cleanupFailures.length
          ? new AggregateError([failure, ...cleanupFailures], 'VOICE_AUDIO_ATTACH_FAILED')
          : failure,
      );
      return;
    }
    onEvent?.('media.track_attached', track.mediaStreamTrack);
    notify();
  };
  const unsubscribe = (track: RemoteTrack) => {
    if (attached !== track) return;
    attached = undefined;
    try {
      track.detach(audio);
      pendingDetach.delete(track);
    } catch (cause) {
      pendingDetach.add(track);
      clearTrackLossTimer();
      const cleanupFailures = releaseAudioElement();
      const failure = new Error('VOICE_AUDIO_DETACH_FAILED');
      failure.cause = cause;
      onFailure(
        cleanupFailures.length
          ? new AggregateError([failure, ...cleanupFailures], 'VOICE_AUDIO_DETACH_FAILED')
          : failure,
      );
      notify();
      return;
    }
    onEvent?.('media.track_detached', track.mediaStreamTrack);
    notify();
    waitForReplacement();
  };
  const participantLeft = (participant: RemoteParticipant) => {
    if (!active || participant.identity !== bridge.getAgentIdentity()) return;
    clearTrackLossTimer();
    queueMicrotask(() => {
      if (
        !active ||
        room.state === ConnectionState.Reconnecting ||
        room.state === ConnectionState.Disconnected
      )
        return;
      onFailure(new Error('VOICE_AGENT_DISCONNECTED'));
    });
  };
  const reconnecting = () => {
    clearTrackLossTimer();
    notify();
  };
  const reconnected = () => {
    if (!active) return;
    const identity = bridge.getAgentIdentity();
    if (identity && !room.remoteParticipants.has(identity)) {
      onFailure(new Error('VOICE_AGENT_DISCONNECTED'));
      return;
    }
    refresh();
    waitForReplacement();
  };
  const disconnected = () => {
    clearTrackLossTimer();
    notify();
    if (active) onFailure(new Error('VOICE_ROOM_DISCONNECTED'));
  };
  room.on(RoomEvent.TrackSubscribed, attach);
  room.on(RoomEvent.TrackUnsubscribed, unsubscribe);
  room.on(RoomEvent.ParticipantDisconnected, participantLeft);
  room.on(RoomEvent.Reconnecting, reconnecting);
  room.on(RoomEvent.Reconnected, reconnected);
  room.on(RoomEvent.Disconnected, disconnected);
  room.on(RoomEvent.AudioPlaybackStatusChanged, notify);
  room.on(RoomEvent.ConnectionStateChanged, notify);
  const refresh = () => {
    const identity = bridge.getAgentIdentity();
    if (!active || !identity) return;
    const participant = room.remoteParticipants.get(identity);
    if (!participant) return;
    participant.audioTrackPublications.forEach((publication) => {
      if (publication.track) attach(publication.track, publication, participant);
    });
    notify();
  };
  const wait = (signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const finish = () => {
        changed.delete(check);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => {
        finish();
        reject(new Error('VOICE_MEDIA_WAIT_ABORTED'));
      };
      const check = () => {
        if (!active) {
          finish();
          reject(new Error('VOICE_MEDIA_CLOSED'));
          return;
        }
        if (canStartMicrophone()) {
          finish();
          resolve();
        }
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
      changed.add(check);
      refresh();
      check();
    });
  const dispose = () => {
    active = false;
    clearTrackLossTimer();
    const failures: unknown[] = [];
    const attempt = (operation: () => void) => {
      try {
        operation();
      } catch (error) {
        failures.push(error);
      }
    };
    for (const [event, handler] of [
      [RoomEvent.TrackSubscribed, attach],
      [RoomEvent.TrackUnsubscribed, unsubscribe],
      [RoomEvent.ParticipantDisconnected, participantLeft],
      [RoomEvent.Reconnecting, reconnecting],
      [RoomEvent.Reconnected, reconnected],
      [RoomEvent.Disconnected, disconnected],
      [RoomEvent.AudioPlaybackStatusChanged, notify],
      [RoomEvent.ConnectionStateChanged, notify],
    ] as const) {
      attempt(() => room.off(event, handler));
    }
    const tracks = new Set(pendingDetach);
    if (attached) tracks.add(attached);
    for (const track of tracks) {
      try {
        track.detach(audio);
        pendingDetach.delete(track);
        if (attached === track) attached = undefined;
        attempt(() => onEvent?.('media.track_detached', track.mediaStreamTrack));
      } catch (error) {
        pendingDetach.add(track);
        failures.push(error);
      }
    }
    failures.push(...releaseAudioElement());
    attempt(() => notify());
    changed.clear();
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'VOICE_MEDIA_CLEANUP_FAILED');
  };
  return { refresh, wait, dispose, isReady: ready, canStartMicrophone };
}
