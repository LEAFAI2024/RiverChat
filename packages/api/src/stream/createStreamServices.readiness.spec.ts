import { EventEmitter } from 'events';
import type { Redis, Cluster } from 'ioredis';
import { createStreamServices } from './createStreamServices';
import { createIoRedisSubscriber } from '~/cache/redisUtils';

jest.mock('~/cache/cacheConfig', () => ({
  cacheConfig: {
    USE_REDIS_STREAMS: false,
    REDIS_CONNECT_TIMEOUT: 25,
  },
}));

jest.mock('~/cache/redisClients', () => ({ ioredisClient: null }));
jest.mock('~/cache/redisUtils', () => ({ createIoRedisSubscriber: jest.fn() }));
jest.mock('./implementations/RedisJobStore', () => ({
  RedisJobStore: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('./implementations/RedisEventTransport', () => ({
  RedisEventTransport: jest.fn().mockImplementation(() => ({})),
}));

class RedisConnectionStub extends EventEmitter {
  status = 'connecting';
  disconnect = jest.fn();
  duplicate = jest.fn();
}

const asRedisConnection = (connection: RedisConnectionStub): Redis | Cluster =>
  connection as unknown as Redis | Cluster;

describe('createStreamServices Redis readiness', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('waits for both the publisher and subscriber to become ready', async () => {
    const publisher = new RedisConnectionStub();
    const subscriber = new RedisConnectionStub();
    const services = createStreamServices({
      useRedis: true,
      redisClient: asRedisConnection(publisher),
      redisSubscriber: asRedisConnection(subscriber),
    });
    let settled = false;
    const readiness = services.waitUntilReady?.().then(() => {
      settled = true;
    });

    publisher.status = 'ready';
    publisher.emit('ready');
    await Promise.resolve();
    expect(settled).toBe(false);

    subscriber.status = 'ready';
    subscriber.emit('ready');
    await readiness;

    expect(settled).toBe(true);
  });

  test('fails with a stable safe error and disconnects an owned subscriber on timeout', async () => {
    const publisher = new RedisConnectionStub();
    publisher.duplicate.mockReturnValue({});
    const subscriber = new RedisConnectionStub();
    jest.mocked(createIoRedisSubscriber).mockReturnValue(asRedisConnection(subscriber));
    const services = createStreamServices({
      useRedis: true,
      redisClient: asRedisConnection(publisher),
    });

    await expect(services.waitUntilReady?.()).rejects.toThrow(
      'STREAM_SERVICES_REDIS_READINESS_FAILED',
    );
    expect(subscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  test('does not disconnect a caller-owned subscriber when its connection ends', async () => {
    const publisher = new RedisConnectionStub();
    const subscriber = new RedisConnectionStub();
    const services = createStreamServices({
      useRedis: true,
      redisClient: asRedisConnection(publisher),
      redisSubscriber: asRedisConnection(subscriber),
    });
    const readiness = services.waitUntilReady?.();

    subscriber.emit('end');

    await expect(readiness).rejects.toThrow('STREAM_SERVICES_REDIS_READINESS_FAILED');
    expect(subscriber.disconnect).not.toHaveBeenCalled();
  });

  test('does not create or wait for Redis when stream Redis is disabled', async () => {
    const services = createStreamServices({ useRedis: false });

    expect(services.isRedis).toBe(false);
    expect(services.waitUntilReady).toBeUndefined();
    expect(createIoRedisSubscriber).not.toHaveBeenCalled();
  });
});
