import { logger } from '@librechat/data-schemas';
import type { Redis, Cluster } from 'ioredis';
import type { IJobStoreV2, IEventTransport } from './interfaces/IJobStore';
import { InMemoryEventTransport } from './implementations/InMemoryEventTransport';
import { RedisEventTransport } from './implementations/RedisEventTransport';
import { resolveStreamServicesBackend } from '~/stream/streamServicePolicy';
import { InMemoryJobStore } from './implementations/InMemoryJobStore';
import { RedisJobStore } from './implementations/RedisJobStore';
import { createIoRedisSubscriber } from '~/cache/redisUtils';
import { waitForRedisReady } from './redisReadiness';
import { ioredisClient } from '~/cache/redisClients';
import { cacheConfig } from '~/cache/cacheConfig';

/**
 * Configuration for stream services (optional overrides)
 */
export interface StreamServicesConfig {
  /**
   * Override Redis detection. If not provided, uses cacheConfig.USE_REDIS_STREAMS.
   */
  useRedis?: boolean;

  /**
   * Override Redis client. If not provided, uses ioredisClient from cache.
   */
  redisClient?: Redis | Cluster | null;

  /**
   * Dedicated Redis client for pub/sub subscribing.
   * If not provided, will duplicate the main client.
   */
  redisSubscriber?: Redis | Cluster | null;

  /**
   * Options for in-memory job store
   */
  inMemoryOptions?: {
    ttlAfterComplete?: number;
    maxJobs?: number;
    staleJobTimeout?: number;
  };
}

/**
 * Stream services result
 */
export interface StreamServices {
  jobStore: IJobStoreV2;
  eventTransport: IEventTransport;
  isRedis: boolean;
  /** Waits for both Redis connections to finish connecting before accepting API traffic. */
  waitUntilReady?: () => Promise<void>;
}

/**
 * Create stream services (job store + event transport).
 *
 * Automatically detects Redis from cacheConfig.USE_REDIS_STREAMS and uses
 * the existing ioredisClient. In-memory services are used only when Redis
 * streams are disabled. If Redis streams are requested but cannot be created,
 * initialization fails instead of silently creating process-local state.
 *
 * USE_REDIS_STREAMS defaults to USE_REDIS if not explicitly set,
 * allowing users to disable Redis for streams while keeping it for other caches.
 *
 * @example Auto-detect (uses cacheConfig)
 * ```ts
 * const services = createStreamServices();
 * // Uses Redis if USE_REDIS_STREAMS=true (defaults to USE_REDIS), otherwise in-memory.
 * // Requested Redis that is unavailable throws instead of falling back.
 * ```
 *
 * @example Force in-memory
 * ```ts
 * const services = createStreamServices({ useRedis: false });
 * ```
 */
export function createStreamServices(config: StreamServicesConfig = {}): StreamServices {
  // Use provided config or fall back to cache config (USE_REDIS_STREAMS for stream-specific override)
  const useRedis = config.useRedis ?? cacheConfig.USE_REDIS_STREAMS;
  const redisClient = config.redisClient === undefined ? ioredisClient : config.redisClient;
  const { redisSubscriber, inMemoryOptions } = config;
  const backend = resolveStreamServicesBackend({
    useRedis,
    redisClientAvailable: redisClient != null,
    subscriberAvailable:
      redisSubscriber === undefined
        ? redisClient != null && 'duplicate' in redisClient
        : redisSubscriber != null,
  });

  if (backend === 'in-memory') {
    return createInMemoryServices(inMemoryOptions);
  }

  if (!redisClient) {
    throw new Error('STREAM_SERVICES_REDIS_CLIENT_UNAVAILABLE');
  }

  // For subscribing, we need a dedicated connection. If none was supplied,
  // duplicate the main client when the driver supports it.
  let subscriber = redisSubscriber ?? undefined;
  let ownsSubscriber = false;

  if (redisSubscriber === undefined && !subscriber && 'duplicate' in redisClient) {
    try {
      subscriber = createIoRedisSubscriber(redisClient, '[StreamServices] subscriber');
      ownsSubscriber = true;
      logger.info('[StreamServices] Duplicated Redis client for subscriber');
    } catch {
      logger.error('[StreamServices] Redis subscriber initialization failed');
      throw new Error('STREAM_SERVICES_REDIS_INITIALIZATION_FAILED');
    }
  }

  if (!subscriber) {
    throw new Error('STREAM_SERVICES_REDIS_SUBSCRIBER_UNAVAILABLE');
  }

  try {
    const jobStore = new RedisJobStore(redisClient);
    const eventTransport = new RedisEventTransport(redisClient, subscriber);

    logger.info('[StreamServices] Created Redis-backed stream services');

    return {
      jobStore,
      eventTransport,
      isRedis: true,
      waitUntilReady: async () => {
        const readinessController = new AbortController();
        try {
          await Promise.all([
            waitForRedisReady(
              redisClient,
              cacheConfig.REDIS_CONNECT_TIMEOUT,
              readinessController.signal,
            ),
            waitForRedisReady(
              subscriber,
              cacheConfig.REDIS_CONNECT_TIMEOUT,
              readinessController.signal,
            ),
          ]);
        } catch {
          readinessController.abort();
          if (ownsSubscriber) {
            try {
              subscriber.disconnect();
            } catch {
              // Keep startup diagnostics independent of driver error text.
            }
          }
          logger.error('[StreamServices] Redis connections did not become ready');
          throw new Error('STREAM_SERVICES_REDIS_READINESS_FAILED');
        }
      },
    };
  } catch {
    if (ownsSubscriber) {
      try {
        subscriber.disconnect();
      } catch {
        // Keep initialization diagnostics independent of driver error text.
      }
    }

    logger.error('[StreamServices] Redis-backed stream initialization failed');
    throw new Error('STREAM_SERVICES_REDIS_INITIALIZATION_FAILED');
  }
}

/**
 * Create in-memory stream services
 */
function createInMemoryServices(options?: StreamServicesConfig['inMemoryOptions']): StreamServices {
  const jobStore = new InMemoryJobStore({
    ttlAfterComplete: options?.ttlAfterComplete ?? 300000, // 5 minutes
    maxJobs: options?.maxJobs ?? 1000,
    // Failsafe for crashed/hung generations (mirrors RedisJobStore's running-job TTL).
    staleJobTimeout: options?.staleJobTimeout ?? 1_200_000, // 20 minutes
  });

  const eventTransport = new InMemoryEventTransport();

  logger.info('[StreamServices] Created in-memory stream services');

  return {
    jobStore,
    eventTransport,
    isRedis: false,
  };
}
