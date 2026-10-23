import { isAxiosError } from 'axios';

export type VoiceFailurePhase =
  | 'bridge'
  | 'cleanup'
  | 'media'
  | 'native'
  | 'room'
  | 'session'
  | 'transcription';
export type VoiceDiagnosticPhase = VoiceFailurePhase | 'bootstrap';

export type VoiceFailureContext = {
  failure_scope: 'turn' | 'session' | 'unscoped';
  session_state: 'off' | 'starting' | 'ready' | 'closing' | 'closed' | 'failed';
  notice_decision:
    | 'ignored_cancel'
    | 'shown_keep_session'
    | 'shown_close_session'
    | 'shown_no_session'
    | 'suppressed_duplicate';
  request_id?: string;
};

const SAFE_ERROR_CODE =
  /^(?:VOICE|LEAF|INVALID|PLATFORM|STALE|TERMINAL|ANSWER|TURN|SESSION|BRIDGE)_[A-Z0-9_]{1,63}$/;
const SDK_ERROR_CODES = new Set([
  'UNAUTHORIZED_VOICE_SENDER',
  'UNKNOWN_VOICE_CANCELLATION',
  'UNKNOWN_VOICE_REQUEST',
  'CANCEL_GENERATION_MISMATCH',
  'UNSUPPORTED_VOICE_EVENT',
  'INCOMPLETE_ANSWER',
]);

export function voiceFailureDetails<P extends VoiceDiagnosticPhase>(phase: P, error: unknown) {
  const serverCode = isAxiosError<{ error_code?: string }>(error)
    ? error.response?.data?.error_code
    : undefined;
  let message = '';
  if (typeof serverCode === 'string' && SAFE_ERROR_CODE.test(serverCode)) message = serverCode;
  else if (error instanceof Error) message = error.message;
  const streamReason = error instanceof DataStreamError ? DataStreamErrorReason[error.reason] : '';
  let errorCode = 'VOICE_UNCLASSIFIED_ERROR';
  if (SAFE_ERROR_CODE.test(message) || SDK_ERROR_CODES.has(message)) errorCode = message;
  else if (streamReason)
    errorCode = `VOICE_STREAM_${streamReason.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}`;
  return {
    phase,
    error_code: errorCode,
  } as const;
}

export function logVoiceFailure<P extends VoiceDiagnosticPhase>(
  phase: P,
  error: unknown,
  context?: VoiceFailureContext,
) {
  const details = voiceFailureDetails(phase, error);
  const origins =
    error instanceof Error
      ? (error.stack?.split('\n').slice(1) ?? []).flatMap((line) => {
          const match = line.match(
            /https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/assets\/[\w.-]+\.js:\d+:\d+/,
          );
          return match ? [match[0]] : [];
        })
      : [];
  console.error(
    '[NaturalVoice] Voice failed',
    JSON.stringify({
      timestamp: new Date().toISOString(),
      ...details,
      ...(context ?? {}),
      ...(error instanceof Error &&
      [
        'Error',
        'TypeError',
        'SyntaxError',
        'AbortError',
        'AggregateError',
        'DataStreamError',
      ].includes(error.name)
        ? { error_type: error.name }
        : {}),
      ...(origins.length ? { error_origins: origins.slice(0, 3) } : {}),
    }),
  );
  return details;
}
import { DataStreamError, DataStreamErrorReason } from 'livekit-client';
