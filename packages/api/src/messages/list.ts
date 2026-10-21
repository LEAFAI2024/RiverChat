import { InvalidMessageCursorError } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { GetAppConfigOptions } from '~/app/service';

export class InvalidMessagePageSizeError extends Error {
  constructor() {
    super('Invalid message page size');
    this.name = 'InvalidMessagePageSizeError';
  }
}

export async function resolveMessagePageSize(
  raw: unknown,
  options: GetAppConfigOptions,
  getAppConfig: (options: GetAppConfigOptions) => Promise<AppConfig | undefined>,
): Promise<number> {
  const config = await getAppConfig({
    ...options,
    skipRuntimeAugmentation: true,
    failClosed: true,
  });
  const maxPageSize = config?.messageHistory?.maxPageSize;
  if (typeof maxPageSize !== 'number' || !Number.isSafeInteger(maxPageSize) || maxPageSize < 1) {
    throw new Error('Message history page policy unavailable');
  }
  if (raw === undefined) {
    return Math.min(25, maxPageSize);
  }
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
    throw new InvalidMessagePageSizeError();
  }
  const pageSize = Number(raw);
  if (!Number.isSafeInteger(pageSize) || pageSize > maxPageSize) {
    throw new InvalidMessagePageSizeError();
  }
  return pageSize;
}

export function sendMessageListError(
  response: Response,
  error: unknown,
  logError: (label: string, error: unknown) => void,
): Response {
  if (error instanceof InvalidMessageCursorError) {
    return response.status(400).json({ error: 'INVALID_MESSAGE_CURSOR' });
  }
  if (error instanceof InvalidMessagePageSizeError) {
    return response.status(400).json({ error: 'INVALID_MESSAGE_PAGE_SIZE' });
  }
  logError('Error fetching messages:', error);
  return response.status(500).json({ error: 'Internal server error' });
}
