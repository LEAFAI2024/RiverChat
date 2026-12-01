import { VoiceTextBridge } from '@leaf/voice-text-bridge';
import { ConnectionState, LocalAudioTrack, Room, RoomEvent, Track } from 'livekit-client';
import type { RemoteParticipant, TextStreamReader } from 'livekit-client';
import type { Hooks } from '@leaf/voice-text-bridge';
import type { VoiceCaptionPorts } from './transcription';
import type { VoiceFailurePhase } from './diagnostics';
import type { SessionPorts } from './session';
import { flushVoiceEvents, persistVoiceEvent } from './journal';
import { subscribeVoiceTranscriptions } from './transcription';
import { createVoiceAudioLevelChannel } from './audioLevel';
import { createVoicePcmBenchmark } from './benchmark';
import { voiceFailureDetails } from './diagnostics';
import { createVoiceRecording } from './recording';
import { voiceNetworkStats } from './network';
import { createVoiceMedia } from './media';

const RECONNECT_STABILITY_WINDOW_MS = 500;

/** One owned Room per explicit foreground session; no work occurs at construction. */
export function createVoiceRoom(
  audio: HTMLAudioElement,
  hooks: Hooks,
  timeoutMs: number,
  makeRoom: () => Room = () => new Room(),
  onFailure?: (phase: VoiceFailurePhase, error: Error) => void,
  captions?: VoiceCaptionPorts,
  recordingFile?: File,
  onConnectionState?: (state: 'reconnecting' | 'microphone-ready') => void,
) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
    throw new Error('VOICE_ROOM_TIMEOUT_INVALID');
  let room: Room | undefined;
  let bridge: VoiceTextBridge | undefined;
  let media: ReturnType<typeof createVoiceMedia> | undefined;
  let audioLevel: ReturnType<typeof createVoiceAudioLevelChannel> | undefined;
  let activeSpeakersHandler:
    | ((speakers: Array<{ sid: string; audioLevel: number }>) => void)
    | undefined;
  let signalReconnectingHandler: (() => void) | undefined;
  let reconnectingHandler: (() => void) | undefined;
  let reconnectedHandler: (() => void) | undefined;
  let disconnectedHandler: (() => void) | undefined;
  let closed = false;
  let connectionSignal: AbortSignal | undefined;
  let unsubscribeTranscriptions: (() => void) | undefined;
  let identity: { voice_session_id: string; conversation_id: string } | undefined;
  let activeRequestId: string | undefined;
  let outputRequestId: string | undefined;
  const outputProbeRequests = new Map<'output' | 'output_input', string | undefined>();
  let began = 0;
  let recording: ReturnType<typeof createVoiceRecording> | undefined;
  let benchmark: ReturnType<typeof createVoicePcmBenchmark> | undefined;
  let networkTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectStabilityTimer: ReturnType<typeof setTimeout> | undefined;
  let networkSampling = false;
  let recordingDestination: MediaStreamAudioDestinationNode | undefined;
  let openingStream:
    | { identity: string; reader: TextStreamReader; receive: () => void }
    | undefined;
  let disposingMedia: Promise<void> | undefined;
  const senderSnapshots = new Set<'ready' | 'before_close'>();
  const disconnectingRooms = new WeakMap<Room, Promise<void>>();
  const disconnectedRooms = new WeakSet<Room>();
  const disconnectRoom = (target: Room) => {
    if (disconnectedRooms.has(target)) return Promise.resolve();
    const existing = disconnectingRooms.get(target);
    if (existing) return existing;
    const operation = Promise.resolve().then(() => target.disconnect(true));
    disconnectingRooms.set(target, operation);
    void operation.then(
      () => {
        disconnectedRooms.add(target);
        if (disconnectingRooms.get(target) === operation) disconnectingRooms.delete(target);
      },
      () => {
        if (disconnectingRooms.get(target) === operation) disconnectingRooms.delete(target);
      },
    );
    return operation;
  };
  const participantConnected = (participant: RemoteParticipant) => {
    if (closed) return;
    if (recordingFile) participantEvent('participant.connected', participant);
    if (connectionSignal?.aborted) return;
    if (openingStream?.identity !== participant.identity) return;
    const opening = openingStream;
    openingStream = undefined;
    opening.receive();
  };
  const participantDisconnected = (participant: RemoteParticipant) => {
    if (!closed && recordingFile) participantEvent('participant.disconnected', participant);
  };
  const participantEvent = (event: string, participant: RemoteParticipant) => {
    console.info(
      '[NaturalVoice] Participant event',
      JSON.stringify({
        ...identity,
        event,
        timestamp: new Date().toISOString(),
        participant_identity: participant.identity,
        participant_kind: participant.kind,
        is_agent: participant.isAgent,
        connection_state: room?.state,
      }),
    );
  };
  const playbackEvents = [
    'playing',
    'pause',
    'waiting',
    'stalled',
    'emptied',
    'ended',
    'error',
  ] as const;
  const playbackEvent = (event: Event) => {
    if (closed) return;
    mark(`playback.${event.type}`, undefined, undefined, false, outputRequestId ?? activeRequestId);
    if (event.type === 'playing') {
      void benchmark?.resume();
    }
  };
  const mark = (
    event: string,
    error_code?: string,
    sample_interval_ms?: number,
    allowClosed = false,
    requestId?: string,
    failurePhase?: VoiceFailurePhase,
    levels?: {
      sample_rms?: number;
      sample_peak?: number;
      input_output_envelope_correlation?: number;
      input_output_lag_ms?: number;
      net_packets_received?: number;
      net_packets_lost?: number;
      net_jitter_ms?: number;
      net_rtt_ms?: number;
      net_jitter_buffer_delay_ms?: number;
      net_jitter_buffer_emitted?: number;
    },
  ) => {
    if (!identity || (closed && !allowClosed)) return;
    let correlatedRequestId = requestId;
    if (event === 'benchmark.remote_start') {
      outputRequestId = activeRequestId;
      correlatedRequestId = outputRequestId;
    } else if (event === 'benchmark.remote_end' || event === 'benchmark.remote_track_removed') {
      correlatedRequestId = outputRequestId;
    } else if (event === 'benchmark.remote_unavailable') {
      outputRequestId = activeRequestId;
      correlatedRequestId = outputRequestId;
    } else if (event === 'benchmark.input_output_correlation') {
      correlatedRequestId = outputRequestId ?? activeRequestId;
    } else if (event.startsWith('benchmark.output_')) {
      const probe = event.startsWith('benchmark.output_input_') ? 'output_input' : 'output';
      // Each probe can drain after the next remote onset. Keep its own onset ID,
      // including an unassociated onset, until that segment ends or is removed.
      if (event.endsWith('_start')) outputProbeRequests.set(probe, outputRequestId);
      correlatedRequestId = outputProbeRequests.get(probe);
      if (
        event.endsWith('_end') ||
        event.endsWith('_unavailable') ||
        event.endsWith('_track_removed')
      ) {
        outputProbeRequests.delete(probe);
      }
    }
    const entry = {
      ...identity,
      event,
      timestamp: new Date().toISOString(),
      elapsed_ms: performance.now() - began,
      ...(correlatedRequestId ? { request_id: correlatedRequestId } : {}),
      playback_allowed: room?.canPlaybackAudio ?? false,
      audio_paused: audio.paused,
      audio_muted: audio.muted,
      audio_volume: audio.volume,
      audio_current_time: audio.currentTime,
      audio_ready_state: audio.readyState,
      ...(sample_interval_ms === undefined ? {} : { sample_interval_ms }),
      ...(levels ?? {}),
      ...(error_code ? { error_code } : {}),
      ...(failurePhase ? { failure_phase: failurePhase } : {}),
    };
    console.info('[NaturalVoice] Media event', JSON.stringify(entry));
    persistVoiceEvent(entry);
    if (event === 'benchmark.remote_track_removed' || event === 'benchmark.remote_unavailable') {
      if (activeRequestId === outputRequestId) activeRequestId = undefined;
      outputRequestId = undefined;
    }
  };
  const report = (phase: VoiceFailurePhase, error: Error) => {
    if (closed) return;
    if (phase === 'bridge')
      console.info(
        '[NaturalVoice] Bridge participant metadata',
        JSON.stringify({
          ...identity,
          participants: Array.from(room?.remoteParticipants.values() ?? []).map((participant) => ({
            kind: participant.kind,
            is_agent: participant.isAgent,
            pinned: participant.identity === bridge?.getAgentIdentity(),
          })),
        }),
      );
    mark(
      `${phase}.failed`,
      voiceFailureDetails(phase, error).error_code,
      undefined,
      false,
      undefined,
      phase,
    );
    if (onFailure) onFailure(phase, error);
    else hooks.onError(error);
  };
  const reportTimeout = (phase: VoiceFailurePhase, error: unknown, stage: string) => {
    if (error instanceof Error && error.message === 'VOICE_ROOM_OPERATION_TIMEOUT') {
      mark(stage, 'VOICE_ROOM_OPERATION_TIMEOUT', undefined, false, undefined, phase);
      report(phase, error);
    }
  };
  const bounded = (operation: Promise<void>, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve();
      };
      const aborted = () => finish(new Error('VOICE_ROOM_OPERATION_ABORTED'));
      const timer = setTimeout(() => finish(new Error('VOICE_ROOM_OPERATION_TIMEOUT')), timeoutMs);
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
      operation.then(() => finish(), finish);
    });
  const snapshotMicrophoneSender = (stage: 'ready' | 'before_close', owned: Room) => {
    if (!identity || recordingFile || senderSnapshots.has(stage)) return;
    senderSnapshots.add(stage);
    const owner = { ...identity };
    let completed = false;
    const emit = (counters?: { bytes_sent?: number; packets_sent?: number }) => {
      if (completed) return;
      completed = true;
      const entry = {
        ...owner,
        event: `microphone.sender_stats_${stage}`,
        timestamp: new Date().toISOString(),
        elapsed_ms: performance.now() - began,
        ...(counters ?? { error_code: 'VOICE_MICROPHONE_SENDER_STATS_UNAVAILABLE' }),
      };
      console.info('[NaturalVoice] Media event', JSON.stringify(entry));
      persistVoiceEvent(entry);
    };
    try {
      const track = owned.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
      if (!(track instanceof LocalAudioTrack) || typeof track.getSenderStats !== 'function') {
        emit();
        return;
      }
      const stats = track.getSenderStats();
      const operation = stats.then((value) => {
        const validCounter = (counter: number | undefined): counter is number =>
          counter !== undefined && Number.isSafeInteger(counter) && counter >= 0;
        const bytes = value?.bytesSent;
        const packets = value?.packetsSent;
        if (!validCounter(bytes) && !validCounter(packets)) {
          emit();
          return;
        }
        emit({
          ...(validCounter(bytes) ? { bytes_sent: bytes } : {}),
          ...(validCounter(packets) ? { packets_sent: packets } : {}),
        });
      });
      void bounded(operation, new AbortController().signal).catch(() => emit());
    } catch {
      emit();
    }
  };
  const disposeMedia = () => {
    if (disposingMedia) return disposingMedia;
    const operation = (async () => {
      mark('room.dispose_start');
      if (room) snapshotMicrophoneSender('before_close', room);
      closed = true;
      if (networkTimer !== undefined) clearInterval(networkTimer);
      networkTimer = undefined;
      if (reconnectStabilityTimer !== undefined) clearTimeout(reconnectStabilityTimer);
      reconnectStabilityTimer = undefined;
      const failures: Array<{ stage: string; error: unknown }> = [];
      const attempt = (stage: string, cleanup: () => void) => {
        try {
          cleanup();
        } catch (error) {
          failures.push({ stage, error });
          mark(
            `room.cleanup.${stage}.failed`,
            voiceFailureDetails('cleanup', error).error_code,
            undefined,
            true,
            undefined,
            'cleanup',
          );
        }
      };
      const unsubscribe = unsubscribeTranscriptions;
      const opening = openingStream;
      openingStream = undefined;
      // This probe is optional. Journal its failure before continuing, but never let
      // its cleanup status change the outcome of required room/session resources.
      const benchmarkCleanup = Promise.resolve()
        .then(() => benchmark?.dispose())
        .catch((error: unknown) => {
          mark(
            'benchmark.dispose_failed',
            voiceFailureDetails('cleanup', error).error_code,
            undefined,
            true,
            undefined,
            'cleanup',
          );
        });
      const speakersHandler = activeSpeakersHandler;
      const activeRoom = room;
      if (activeRoom && speakersHandler)
        attempt('active_speakers_listener_remove', () => {
          activeRoom.off(RoomEvent.ActiveSpeakersChanged, speakersHandler);
          if (activeSpeakersHandler === speakersHandler) activeSpeakersHandler = undefined;
        });
      const signalReconnecting = signalReconnectingHandler;
      if (activeRoom && signalReconnecting)
        attempt('signal_reconnecting_listener_remove', () => {
          activeRoom.off(RoomEvent.SignalReconnecting, signalReconnecting);
          if (signalReconnectingHandler === signalReconnecting)
            signalReconnectingHandler = undefined;
        });
      const reconnecting = reconnectingHandler;
      if (activeRoom && reconnecting)
        attempt('reconnecting_listener_remove', () => {
          activeRoom.off(RoomEvent.Reconnecting, reconnecting);
          if (reconnectingHandler === reconnecting) reconnectingHandler = undefined;
        });
      const reconnected = reconnectedHandler;
      if (activeRoom && reconnected)
        attempt('reconnected_listener_remove', () => {
          activeRoom.off(RoomEvent.Reconnected, reconnected);
          if (reconnectedHandler === reconnected) reconnectedHandler = undefined;
        });
      const disconnected = disconnectedHandler;
      if (activeRoom && disconnected)
        attempt('disconnected_listener_remove', () => {
          activeRoom.off(RoomEvent.Disconnected, disconnected);
          if (disconnectedHandler === disconnected) disconnectedHandler = undefined;
        });
      attempt('participant_connected_listener_remove', () =>
        activeRoom?.off(RoomEvent.ParticipantConnected, participantConnected),
      );
      attempt('participant_disconnected_listener_remove', () =>
        activeRoom?.off(RoomEvent.ParticipantDisconnected, participantDisconnected),
      );
      const level = audioLevel;
      attempt('audio_level_dispose', () => {
        level?.dispose();
        if (audioLevel === level) audioLevel = undefined;
      });
      const cleanupOperations: Array<[string, Promise<unknown>]> = [
        [
          'transcription_unsubscribe',
          Promise.resolve()
            .then(() => unsubscribe?.())
            .then(() => {
              if (unsubscribeTranscriptions === unsubscribe) unsubscribeTranscriptions = undefined;
            }),
        ],
        ['media_dispose', Promise.resolve().then(() => media?.dispose())],
        ['bridge_dispose', Promise.resolve().then(() => bridge?.dispose())],
        [
          'room_disconnect',
          Promise.resolve().then(() => (activeRoom ? disconnectRoom(activeRoom) : undefined)),
        ],
        ['recording_dispose', Promise.resolve().then(() => recording?.dispose())],
        [
          'stream_reader_abort',
          Promise.resolve().then(async () => {
            if (!opening) return;
            const reason = new DOMException('Voice room closed', 'AbortError');
            try {
              await opening.reader.readAll({ signal: AbortSignal.abort(reason) });
            } catch (error) {
              if (error !== reason) throw error;
            }
          }),
        ],
      ];
      const results = await Promise.allSettled(cleanupOperations.map(([, operation]) => operation));
      results.forEach((result, index) => {
        if (result.status !== 'rejected') return;
        const cleanup = cleanupOperations[index];
        if (!cleanup) return;
        const [stage] = cleanup;
        failures.push({ stage, error: result.reason });
        mark(
          `room.cleanup.${stage}.failed`,
          voiceFailureDetails('cleanup', result.reason).error_code,
          undefined,
          true,
          undefined,
          'cleanup',
        );
      });
      await benchmarkCleanup;
      for (const event of playbackEvents)
        attempt(`playback_listener_${event}_remove`, () =>
          audio.removeEventListener(event, playbackEvent),
        );
      if (failures.length) {
        mark(
          'room.dispose_failed',
          'VOICE_ROOM_CLEANUP_FAILED',
          undefined,
          true,
          undefined,
          'cleanup',
        );
        throw new AggregateError(
          failures.map(({ error }) => error),
          'VOICE_ROOM_CLEANUP_FAILED',
        );
      }
      mark('room.dispose_complete', undefined, undefined, true);
    })();
    disposingMedia = operation;
    void operation.then(
      () => {
        if (disposingMedia === operation) disposingMedia = undefined;
      },
      () => {
        if (disposingMedia === operation) disposingMedia = undefined;
      },
    );
    return operation;
  };
  const ports: Pick<
    SessionPorts,
    'connect' | 'ready' | 'startMicrophone' | 'disposeMedia' | 'flushDiagnostics'
  > = {
    async connect(grant, context, signal) {
      if (closed || signal.aborted) throw new Error('VOICE_ROOM_CLOSED');
      if (room) throw new Error('VOICE_ROOM_ALREADY_CREATED');
      identity = { voice_session_id: grant.sessionId, conversation_id: context.conversationId };
      connectionSignal = signal;
      began = performance.now();
      benchmark = createVoicePcmBenchmark((event, interval, code, levels) =>
        mark(
          event,
          code,
          interval,
          event === 'benchmark.close_failed',
          undefined,
          undefined,
          levels,
        ),
      );
      for (const event of playbackEvents) audio.addEventListener(event, playbackEvent);
      mark('room.connect_start');
      const owned = makeRoom();
      room = owned;
      owned.on(RoomEvent.ParticipantConnected, participantConnected);
      if (recordingFile) {
        owned.on(RoomEvent.ParticipantDisconnected, participantDisconnected);
      }
      audioLevel = createVoiceAudioLevelChannel();
      let localSpeaking = false;
      let agentSpeaking = false;
      activeSpeakersHandler = (speakers) => {
        if (closed) return;
        const local = speakers.find((speaker) => speaker.sid === owned.localParticipant.sid);
        audioLevel?.report(local?.audioLevel ?? 0);
        const agent = owned.remoteParticipants.get(bridge?.getAgentIdentity() ?? '');
        const nextLocal = (local?.audioLevel ?? 0) > 0;
        const nextAgent = !!agent && speakers.some((speaker) => speaker.sid === agent.sid);
        if (nextLocal !== localSpeaking)
          mark(nextLocal ? 'local.speech_activity_start' : 'local.speech_activity_end');
        if (nextAgent !== agentSpeaking)
          mark(nextAgent ? 'agent.audio_activity_start' : 'agent.audio_activity_end');
        localSpeaking = nextLocal;
        agentSpeaking = nextAgent;
      };
      owned.on(RoomEvent.ActiveSpeakersChanged, activeSpeakersHandler);
      const registerTextStream = owned.registerTextStreamHandler;
      owned.registerTextStreamHandler = (topic, callback) =>
        registerTextStream.call(owned, topic, (reader, sender) => {
          const participant = owned.remoteParticipants.get(sender.identity);
          if (recordingFile)
            console.info(
              '[NaturalVoice] Sender at receive',
              JSON.stringify({
                ...identity,
                timestamp: new Date().toISOString(),
                sender_identity: sender.identity,
                participant_found: participant !== undefined,
                participant_kind: participant?.kind,
                is_agent: participant?.isAgent,
                pinned_identity: bridge?.getAgentIdentity(),
                connection_state: owned.state,
                topic,
              }),
            );
          if (!closed && !participant && !bridge?.getAgentIdentity() && !openingStream) {
            openingStream = {
              identity: sender.identity,
              reader,
              receive: () => callback(reader, sender),
            };
            return;
          }
          return callback(reader, sender);
        });
      try {
        bridge = new VoiceTextBridge(
          owned,
          grant.sessionId,
          context.conversationId,
          {
            ...hooks,
            onError: (error) => report('bridge', error),
            onReady: () => {
              if (closed) return;
              mark('bridge.ready');
              media?.refresh();
              hooks.onReady();
            },
          },
          timeoutMs,
        );
      } finally {
        owned.registerTextStreamHandler = registerTextStream;
      }
      disconnectedHandler = () => {
        if (closed || connectionSignal?.aborted) return;
        mark('room.disconnected', undefined, undefined, false, outputRequestId ?? activeRequestId);
        report('room', new Error('VOICE_ROOM_DISCONNECTED'));
      };
      owned.on(RoomEvent.Disconnected, disconnectedHandler);
      media = createVoiceMedia(
        owned,
        bridge,
        audio,
        (error) => {
          if (closed || signal.aborted) return;
          report('media', error);
        },
        (event, track) => {
          mark(event);
          if (event === 'media.track_attached') {
            benchmark?.attach('remote', track);
            benchmark?.attachOutput(audio);
            if (networkTimer === undefined) {
              const sampleNetwork = () => {
                if (closed || networkSampling) return;
                const participant = owned.remoteParticipants.get(bridge?.getAgentIdentity() ?? '');
                const remoteTrack = Array.from(participant?.audioTrackPublications.values() ?? [])
                  .map((publication) => publication.track)
                  .find((candidate) => candidate?.mediaStreamTrack === track);
                if (!remoteTrack) {
                  mark('network.stats_unavailable');
                  return;
                }
                networkSampling = true;
                void Promise.resolve()
                  .then(() => remoteTrack.getRTCStatsReport())
                  .then((stats) => {
                    if (closed) return;
                    const measurements = stats ? voiceNetworkStats(stats) : {};
                    if (Object.keys(measurements).length === 0) {
                      mark('network.stats_unavailable');
                      return;
                    }
                    mark(
                      'network.sample',
                      undefined,
                      10000,
                      false,
                      outputRequestId ?? activeRequestId,
                      undefined,
                      measurements,
                    );
                  })
                  .catch(() => mark('network.stats_unavailable'))
                  .finally(() => {
                    networkSampling = false;
                  });
              };
              sampleNetwork();
              networkTimer = setInterval(sampleNetwork, 10_000);
            }
          } else {
            if (networkTimer !== undefined) clearInterval(networkTimer);
            networkTimer = undefined;
            benchmark?.remove('remote');
            benchmark?.remove('output');
            benchmark?.remove('output_input');
          }
        },
      );
      const handleReconnecting = (event: 'room.reconnecting' | 'room.signal_reconnecting') => {
        if (closed || connectionSignal?.aborted) return;
        if (reconnectStabilityTimer !== undefined) clearTimeout(reconnectStabilityTimer);
        reconnectStabilityTimer = undefined;
        mark(event, undefined, undefined, false, outputRequestId ?? activeRequestId);
        onConnectionState?.('reconnecting');
      };
      signalReconnectingHandler = () => handleReconnecting('room.signal_reconnecting');
      reconnectingHandler = () => handleReconnecting('room.reconnecting');
      reconnectedHandler = () => {
        if (closed || connectionSignal?.aborted) return;
        mark('room.reconnected', undefined, undefined, false, outputRequestId ?? activeRequestId);
        if (reconnectStabilityTimer !== undefined) clearTimeout(reconnectStabilityTimer);
        reconnectStabilityTimer = setTimeout(() => {
          reconnectStabilityTimer = undefined;
          if (closed || connectionSignal?.aborted || room?.state !== ConnectionState.Connected)
            return;
          const microphone = room.localParticipant.getTrackPublication(
            Track.Source.Microphone,
          )?.track;
          const mediaTrack = microphone?.mediaStreamTrack;
          if (
            !microphone ||
            microphone.isMuted ||
            mediaTrack?.kind !== 'audio' ||
            !mediaTrack.enabled ||
            mediaTrack.readyState !== 'live'
          ) {
            report('media', new Error('VOICE_MICROPHONE_NOT_RESTORED'));
            return;
          }
          onConnectionState?.('microphone-ready');
        }, RECONNECT_STABILITY_WINDOW_MS);
      };
      owned.on(RoomEvent.SignalReconnecting, signalReconnectingHandler);
      owned.on(RoomEvent.Reconnecting, reconnectingHandler);
      owned.on(RoomEvent.Reconnected, reconnectedHandler);
      if (captions)
        unsubscribeTranscriptions = subscribeVoiceTranscriptions(
          owned,
          () => bridge?.getAgentIdentity(),
          captions,
        );
      const connecting = owned.connect(grant.serverUrl, grant.token, {
        autoSubscribe: true,
        websocketTimeout: timeoutMs,
        peerConnectionTimeout: timeoutMs,
      });
      const connected = connecting.then(async () => {
        if (closed || signal.aborted) {
          await disconnectRoom(owned);
          throw new Error('VOICE_ROOM_CLOSED');
        }
      });
      try {
        await bounded(connected, signal);
      } catch (error) {
        reportTimeout('room', error, 'room.connect_timeout');
        throw error;
      }
      mark('room.connect_complete');
      if (closed || signal.aborted) throw new Error('VOICE_ROOM_CLOSED');
      try {
        await bounded(owned.startAudio(), signal);
      } catch (error) {
        reportTimeout('room', error, 'room.start_audio_timeout');
        throw error;
      }
      mark('room.start_audio_complete');
      media.refresh();
    },
    async ready(signal) {
      if (closed || !media) throw new Error('VOICE_ROOM_NOT_CONNECTED');
      mark('media.ready_wait_start');
      try {
        await bounded(media.wait(signal), signal);
        mark('media.ready_wait_complete');
      } catch (error) {
        mark(
          'media.ready_wait_failed',
          voiceFailureDetails('media', error).error_code,
          undefined,
          false,
          undefined,
          'media',
        );
        reportTimeout('media', error, 'media.ready_wait_timeout');
        throw error;
      }
    },
    async startMicrophone(signal) {
      if (closed || signal.aborted || !room || !media?.canStartMicrophone())
        throw new Error('VOICE_ROOM_NOT_READY');
      const owned = room;
      if (recordingFile) {
        recording = createVoiceRecording(recordingFile, mark);
        try {
          await bounded(
            recording.start(owned, signal).then((value) => {
              recordingDestination = value;
            }),
            signal,
          );
        } catch (error) {
          reportTimeout('media', error, 'recording.start_timeout');
          throw error;
        }
        return;
      }
      mark('microphone.start');
      const capture = owned.localParticipant.setMicrophoneEnabled(true).then(async () => {
        // Browser capture may settle after cancellation; release that exact owned Room again.
        if (closed || signal.aborted) {
          const cleanup = await Promise.allSettled([
            owned.localParticipant.setMicrophoneEnabled(false),
            disconnectRoom(owned),
          ]);
          const failures = cleanup.flatMap((result) =>
            result.status === 'rejected' ? [result.reason] : [],
          );
          if (failures.length > 0) throw new AggregateError(failures, 'VOICE_ROOM_CLEANUP_FAILED');
          throw new Error('VOICE_ROOM_CLOSED');
        }
      });
      try {
        await bounded(capture, signal);
      } catch (error) {
        reportTimeout('media', error, 'microphone.start_timeout');
        throw error;
      }
      mark('microphone.ready');
      try {
        const track = owned.localParticipant.getTrackPublication(Track.Source.Microphone)?.track
          ?.mediaStreamTrack;
        if (!track || typeof track.getSettings !== 'function') {
          mark('microphone.capture_settings_unavailable', 'VOICE_CAPTURE_SETTINGS_UNAVAILABLE');
        } else {
          const settings = track.getSettings();
          for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const) {
            const value = settings[key];
            let status = 'unavailable';
            if (value === true) status = 'enabled';
            if (value === false) status = 'disabled';
            mark(`microphone.capture.${key.toLowerCase()}.${status}`);
          }
        }
      } catch {
        mark('microphone.capture_settings_unavailable', 'VOICE_CAPTURE_SETTINGS_READ_FAILED');
      }
      snapshotMicrophoneSender('ready', owned);
      benchmark?.attach(
        'input',
        owned.localParticipant.getTrackPublication(Track.Source.Microphone)?.track
          ?.mediaStreamTrack,
      );
    },
    disposeMedia,
    async flushDiagnostics(sessionId) {
      if (identity?.voice_session_id === sessionId) await flushVoiceEvents(sessionId);
    },
  };
  return {
    ports,
    setActiveRequestId: (requestId?: string, clearedRequestId?: string) => {
      if (requestId) {
        activeRequestId = requestId;
        mark('turn.output_correlation_started', undefined, undefined, false, requestId);
        return;
      }
      if (clearedRequestId && activeRequestId !== clearedRequestId) return;
      activeRequestId = undefined;
      if (!clearedRequestId || outputRequestId === clearedRequestId) outputRequestId = undefined;
    },
    getBridge: () => (closed ? undefined : bridge),
    playRecording: async () => {
      if (closed || !recording || !recordingDestination)
        throw new Error('VOICE_RECORDING_NOT_READY');
      await recording.play(recordingDestination);
    },
  };
}
