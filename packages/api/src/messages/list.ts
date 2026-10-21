import { InvalidMessageCursorError } from '@librechat/data-schemas';
import type { Response } from 'express';

export function sendMessageListError(
  response: Response,
  error: unknown,
  logError: (label: string, error: unknown) => void,
): Response {
  if (error instanceof InvalidMessageCursorError) {
    return response.status(400).json({ error: 'INVALID_MESSAGE_CURSOR' });
  }
  logError('Error fetching messages:', error);
  return response.status(500).json({ error: 'Internal server error' });
}
