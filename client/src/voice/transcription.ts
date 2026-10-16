import type { Room, TextStreamHandler, TextStreamInfo } from 'livekit-client';

export type VoiceTranscriptionReader = {
  info: TextStreamInfo;
  withAbortSignal: (signal: AbortSignal) => AsyncIterable<string>;
};

export type VoiceCaption = {
  role: 'user' | 'assistant';
  segmentId: string;
  text: string;
  final: boolean;
};

export type VoiceCaptionPorts = {
  update: (caption: VoiceCaption) => void;
  fail: (error: Error) => void;
};

/** Display-only subscription: never submits, cancels or owns capture. */
export function subscribeVoiceTranscriptions(
  room: Room,
  agentIdentity: () => string | undefined,
  ports: VoiceCaptionPorts,
) {
  const lifetime = new AbortController();
  const current = new Map<VoiceCaption['role'], VoiceCaption>();
  const handler: TextStreamHandler = async (reader, participant) => {
    if (lifetime.signal.aborted) return;
    let role: VoiceCaption['role'] | undefined;
    if (participant.identity === room.localParticipant.identity) role = 'user';
    else if (participant.identity === agentIdentity()) role = 'assistant';
    if (!role) return;
    const segmentId = reader.info.attributes?.['lk.segment_id'];
    if (!segmentId) {
      ports.fail(new Error('VOICE_TRANSCRIPTION_INVALID'));
      return;
    }
    const previous = current.get(role);
    if (
      previous?.segmentId === segmentId &&
      previous.final &&
      reader.info.attributes?.['lk.transcription_final'] !== 'true'
    )
      return;
    const caption: VoiceCaption = { role, segmentId, text: '', final: false };
    current.set(role, caption);
    const publish = () => {
      if (!lifetime.signal.aborted && current.get(role) === caption) ports.update({ ...caption });
    };
    try {
      for await (const chunk of reader.withAbortSignal(lifetime.signal)) {
        caption.text += chunk;
        publish();
      }
      caption.final = reader.info.attributes?.['lk.transcription_final'] === 'true';
      publish();
    } catch {
      if (!lifetime.signal.aborted && current.get(role) === caption)
        ports.fail(new Error('VOICE_TRANSCRIPTION_READ_FAILED'));
    }
  };
  room.registerTextStreamHandler('lk.transcription', handler);
  return () => {
    lifetime.abort();
    current.clear();
    room.unregisterTextStreamHandler('lk.transcription');
  };
}
