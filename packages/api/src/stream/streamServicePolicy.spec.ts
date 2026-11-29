import { resolveStreamServicesBackend } from './streamServicePolicy';

describe('resolveStreamServicesBackend', () => {
  test('uses in-memory services only when Redis streams are disabled', () => {
    expect(
      resolveStreamServicesBackend({
        useRedis: false,
        redisClientAvailable: false,
        subscriberAvailable: false,
      }),
    ).toBe('in-memory');
  });

  test('fails when Redis streams are requested without a Redis client', () => {
    expect(() =>
      resolveStreamServicesBackend({
        useRedis: true,
        redisClientAvailable: false,
        subscriberAvailable: false,
      }),
    ).toThrow('STREAM_SERVICES_REDIS_CLIENT_UNAVAILABLE');
  });

  test('fails when Redis streams are requested without a usable subscriber', () => {
    expect(() =>
      resolveStreamServicesBackend({
        useRedis: true,
        redisClientAvailable: true,
        subscriberAvailable: false,
      }),
    ).toThrow('STREAM_SERVICES_REDIS_SUBSCRIBER_UNAVAILABLE');
  });

  test('selects Redis only when both Redis connections are available', () => {
    expect(
      resolveStreamServicesBackend({
        useRedis: true,
        redisClientAvailable: true,
        subscriberAvailable: true,
      }),
    ).toBe('redis');
  });
});
