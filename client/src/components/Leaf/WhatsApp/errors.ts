import { isAxiosError } from 'axios';

export function getWhatsAppErrorCode(error: unknown): string | undefined {
  if (!isAxiosError<{ error_code?: string }>(error)) return undefined;
  const code = error.response?.data?.error_code;
  return typeof code === 'string' ? code : undefined;
}

export function isWhatsAppSessionInvalid(error: unknown): boolean {
  return getWhatsAppErrorCode(error) === 'SESSION_INVALID';
}
