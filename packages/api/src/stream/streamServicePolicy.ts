export interface StreamServicesBackendInput {
  useRedis: boolean;
  redisClientAvailable: boolean;
  subscriberAvailable: boolean;
}

export type StreamServicesBackend = 'in-memory' | 'redis';

/** Resolve the configured backend without allowing requested Redis to degrade to local state. */
export function resolveStreamServicesBackend({
  useRedis,
  redisClientAvailable,
  subscriberAvailable,
}: StreamServicesBackendInput): StreamServicesBackend {
  if (!useRedis) {
    return 'in-memory';
  }

  if (!redisClientAvailable) {
    throw new Error('STREAM_SERVICES_REDIS_CLIENT_UNAVAILABLE');
  }

  if (!subscriberAvailable) {
    throw new Error('STREAM_SERVICES_REDIS_SUBSCRIBER_UNAVAILABLE');
  }

  return 'redis';
}
