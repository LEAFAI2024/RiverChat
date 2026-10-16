import { LocalAudioTrack, Track } from 'livekit-client';
import type { Room } from 'livekit-client';

/** Explicit internal input only. Publication stays alive between manual plays. */
export function createVoiceRecording(file: File, mark: (event: string) => void) {
  let context: AudioContext | undefined;
  let buffer: AudioBuffer | undefined;
  let source: AudioBufferSourceNode | undefined;
  let track: LocalAudioTrack | undefined;
  let closed = false;
  let playing = false;
  let released: Promise<void> | undefined;
  const dispose = () => {
    if (released) return released;
    closed = true;
    if (source) {
      source.onended = null;
      source.stop();
      source.disconnect();
      source = undefined;
    }
    track?.stop();
    released = context ? context.close() : Promise.resolve();
    buffer = undefined;
    return released;
  };
  return {
    async start(room: Room, signal: AbortSignal) {
      if (closed || signal.aborted) throw new Error('VOICE_RECORDING_CLOSED');
      context = new AudioContext();
      const bytes = await file.arrayBuffer();
      if (closed || signal.aborted) throw new Error('VOICE_RECORDING_CLOSED');
      buffer = await context.decodeAudioData(bytes);
      if (closed || signal.aborted) throw new Error('VOICE_RECORDING_CLOSED');
      const destination = context.createMediaStreamDestination();
      const tracks = destination.stream.getAudioTracks();
      if (tracks.length !== 1) throw new Error('VOICE_RECORDING_TRACK_INVALID');
      track = new LocalAudioTrack(tracks[0], undefined, true);
      await room.localParticipant.publishTrack(track, { source: Track.Source.Microphone });
      if (closed || signal.aborted) {
        await room.localParticipant.unpublishTrack(track);
        track.stop();
        throw new Error('VOICE_RECORDING_CLOSED');
      }
      mark('recording.published');
      return destination;
    },
    async play(destination: MediaStreamAudioDestinationNode) {
      if (closed || !context || !buffer || playing) throw new Error('VOICE_RECORDING_NOT_READY');
      playing = true;
      try {
        await context.resume();
      } catch (error) {
        playing = false;
        throw error;
      }
      if (closed) throw new Error('VOICE_RECORDING_CLOSED');
      source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(destination);
      source.onended = () => {
        source?.disconnect();
        source = undefined;
        playing = false;
        mark('recording.file_end');
      };
      source.start();
      mark('recording.file_start');
    },
    dispose,
  };
}
