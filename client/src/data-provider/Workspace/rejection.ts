import { isAxiosError } from 'axios';

/** Only audited pre-enqueue rejections permit replacing a dispatch identity. */
export function workspaceDispatchRejected(error: unknown): boolean {
  if (!isAxiosError<{ code?: string }>(error) || !error.response) return false;
  const { status, data } = error.response;
  switch (data?.code) {
    case 'WINDOW_DESCRIPTION_CHANGED':
    case 'WINDOW_NOT_STARTED':
      return status === 409;
    case 'WINDOW_AGENT_UNSUPPORTED':
      return status === 501;
    case 'WINDOW_AGENT_FORBIDDEN':
      return status === 403;
    case 'INVALID_WORKSPACE_DISPATCH':
      return status === 400;
    default:
      return false;
  }
}
