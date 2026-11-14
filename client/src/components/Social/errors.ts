import { isAxiosError } from 'axios';

const SAFE_SEND_ERROR_CODES = [
  'HUB_AGENT_SEND_UNAVAILABLE',
  'HUB_AGENT_SEND_UNAUTHORIZED',
  'HUB_AGENT_SEND_CONFLICT',
  'INVALID_HUB_AGENT_SEND',
] as const;

type SafeSendErrorCode = (typeof SAFE_SEND_ERROR_CODES)[number];

export type SocialAgentSendError =
  | { kind: 'http'; status: number; code?: SafeSendErrorCode }
  | { kind: 'network' }
  | { kind: 'unknown' };

type SocialSendErrorResponse = { error?: unknown };

/** Returns only bounded HTTP metadata and explicitly approved Social error codes. */
export function classifySocialAgentSendError(error: unknown): SocialAgentSendError {
  if (!isAxiosError<SocialSendErrorResponse>(error)) return { kind: 'unknown' };

  const response = error.response;
  if (!response) return { kind: 'network' };

  const { status } = response;
  if (!Number.isInteger(status) || status < 100 || status > 599) return { kind: 'unknown' };

  const responseCode = response.data?.error;
  const code = SAFE_SEND_ERROR_CODES.find((safeCode) => safeCode === responseCode);
  return code ? { kind: 'http', status, code } : { kind: 'http', status };
}
