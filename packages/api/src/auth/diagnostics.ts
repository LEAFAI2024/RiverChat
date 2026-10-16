import { randomUUID } from 'node:crypto';
import { logger } from '@librechat/data-schemas';
import type { Request, Response } from 'express';

/** Logs only server-observed auth metadata; never bodies, headers, cookies or credentials. */
export function observeAuthRefresh(
  req: Pick<Request, 'method'>,
  res: Pick<Response, 'statusCode' | 'setHeader'> & {
    once(event: 'finish', listener: () => void): void;
  },
): void {
  const requestId = randomUUID();
  const started = performance.now();
  const fields = {
    requestId,
    stage: 'native-refresh',
    method: req.method,
    path: '/api/auth/refresh',
  };
  res.setHeader('X-Auth-Request-ID', requestId);
  logger.info(`[auth-lifecycle] ${JSON.stringify({ event: 'started', ...fields })}`);
  res.once('finish', () => {
    let outcome = 'response-sent';
    if (res.statusCode >= 400) outcome = 'rejected';
    if (res.statusCode >= 500) outcome = 'service-failed';
    logger.info(
      `[auth-lifecycle] ${JSON.stringify({
        event: 'finished',
        ...fields,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - started),
        outcome,
      })}`,
    );
  });
}
