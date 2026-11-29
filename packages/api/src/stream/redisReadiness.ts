import type { Redis, Cluster } from 'ioredis';

const REDIS_READINESS_TIMEOUT = 'STREAM_SERVICES_REDIS_READINESS_TIMEOUT';
const REDIS_CONNECTION_ENDED = 'STREAM_SERVICES_REDIS_CONNECTION_ENDED';
const REDIS_READINESS_ABORTED = 'STREAM_SERVICES_REDIS_READINESS_ABORTED';

/** Wait until ioredis has completed its handshake and entered the ready state. */
export function waitForRedisReady(
  client: Redis | Cluster,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error(REDIS_READINESS_ABORTED));
  }

  if (client.status === 'ready') {
    return Promise.resolve();
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new Error(REDIS_READINESS_TIMEOUT));
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => finish(new Error(REDIS_READINESS_TIMEOUT)), timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timeout);
      client.removeListener('ready', onReady);
      client.removeListener('end', onEnd);
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = (error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };

    const onReady = (): void => finish();
    const onEnd = (): void => finish(new Error(REDIS_CONNECTION_ENDED));
    const onAbort = (): void => finish(new Error(REDIS_READINESS_ABORTED));

    client.once('ready', onReady);
    client.once('end', onEnd);
    signal?.addEventListener('abort', onAbort, { once: true });

    // The connection may have become ready between the initial check and listener setup.
    if (client.status === 'ready') {
      finish();
    } else if (signal?.aborted) {
      finish(new Error(REDIS_READINESS_ABORTED));
    }
  });
}
