import { EventEmitter } from 'events';
import type { Redis, Cluster } from 'ioredis';
import { waitForRedisReady } from './redisReadiness';

class RedisConnectionStub extends EventEmitter {
  status = 'connecting';
}

const asRedisConnection = (connection: RedisConnectionStub): Redis | Cluster =>
  connection as unknown as Redis | Cluster;

describe('waitForRedisReady', () => {
  test('resolves immediately for an already-ready connection', async () => {
    const connection = new RedisConnectionStub();
    connection.status = 'ready';

    await expect(waitForRedisReady(asRedisConnection(connection), 10)).resolves.toBeUndefined();
  });

  test('honors an already-aborted signal even when the connection is ready', async () => {
    const connection = new RedisConnectionStub();
    connection.status = 'ready';
    const controller = new AbortController();
    controller.abort();

    await expect(
      waitForRedisReady(asRedisConnection(connection), 10, controller.signal),
    ).rejects.toThrow('STREAM_SERVICES_REDIS_READINESS_ABORTED');
  });

  test('waits for a real ready event', async () => {
    const connection = new RedisConnectionStub();
    const ready = waitForRedisReady(asRedisConnection(connection), 1000);

    connection.status = 'ready';
    connection.emit('ready');

    await expect(ready).resolves.toBeUndefined();
  });

  test('fails with a stable code if the connection ends before becoming ready', async () => {
    const connection = new RedisConnectionStub();
    const ready = waitForRedisReady(asRedisConnection(connection), 1000);

    connection.emit('end');

    await expect(ready).rejects.toThrow('STREAM_SERVICES_REDIS_CONNECTION_ENDED');
  });

  test('fails with a stable code when readiness exceeds the configured timeout', async () => {
    const connection = new RedisConnectionStub();

    await expect(waitForRedisReady(asRedisConnection(connection), 1)).rejects.toThrow(
      'STREAM_SERVICES_REDIS_READINESS_TIMEOUT',
    );
  });

  test('rejects an unbounded readiness wait', async () => {
    const connection = new RedisConnectionStub();

    await expect(waitForRedisReady(asRedisConnection(connection), 0)).rejects.toThrow(
      'STREAM_SERVICES_REDIS_READINESS_TIMEOUT',
    );
  });

  test('removes its listeners and timer when another connection fails first', async () => {
    const connection = new RedisConnectionStub();
    const controller = new AbortController();
    const ready = waitForRedisReady(asRedisConnection(connection), 1000, controller.signal);

    controller.abort();

    await expect(ready).rejects.toThrow('STREAM_SERVICES_REDIS_READINESS_ABORTED');
    expect(connection.listenerCount('ready')).toBe(0);
    expect(connection.listenerCount('end')).toBe(0);
  });
});
