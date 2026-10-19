const { CacheKeys } = require('librechat-data-provider');

const mockRedisClient = {
  set: jest.fn(),
  eval: jest.fn(),
};
let mockIORedisClient = mockRedisClient;
const mockCaches = new Map();
const mockCacheConfig = {
  BAN_DURATION: 60_000,
  CI: true,
  DEBUG_MEMORY_CACHE: false,
  FORCED_IN_MEMORY_CACHE_NAMESPACES: [],
  USE_REDIS: true,
};
const mockKeyvConstructor = jest.fn(function (options) {
  this.opts = { ...options, store: options.store ?? new Map() };
  this.set = jest.fn(async (key, value) => this.opts.store.set(key, value));
  this.clear = jest.fn(async () => this.opts.store.clear());
});
const mockStandardCache = jest.fn((namespace, ttl) => {
  const store = new mockKeyvConstructor({ namespace, ttl, store: new Map() });
  mockCaches.set(namespace, store);
  return store;
});

jest.mock('keyv', () => ({ Keyv: mockKeyvConstructor }));
jest.mock('@librechat/api', () => ({
  auditCacheStores: jest.requireActual('../../packages/api/src/cache/audit.ts').auditCacheStores,
  cacheConfig: mockCacheConfig,
  formatMemoryUsage: jest.fn(),
  instrumentIORedisClient: jest.fn((client) => client),
  ioredisClient: mockIORedisClient,
  keyvMongo: {},
  keyvRedisClient: {},
  logFile: {},
  registerShutdownTask: jest.fn(),
  sessionCache: jest.fn(() => ({})),
  standardCache: mockStandardCache,
  userPrincipalsCache: jest.fn(() => ({})),
  violationCache: jest.fn(() => ({})),
}));

describe('role cache Redis lease wiring', () => {
  let roleCache;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIORedisClient = mockRedisClient;
    mockCacheConfig.FORCED_IN_MEMORY_CACHE_NAMESPACES = [];
    mockRedisClient.set.mockResolvedValue('OK');
    mockRedisClient.eval.mockResolvedValue(1);
    jest.resetModules();
    roleCache = require('./getLogStores')(CacheKeys.ROLES);
  });

  test('configures the shared role cache with a renewable cross-process lease', () => {
    expect(roleCache).toMatchObject({
      crossProcess: true,
      lockWaitMs: 30_000,
      lockTtlMs: 30_000,
      staleEvictionDelayMs: 30_500,
    });
    expect(roleCache.acquireLock).toEqual(expect.any(Function));
    expect(roleCache.renewLock).toEqual(expect.any(Function));
    expect(roleCache.releaseLock).toEqual(expect.any(Function));
  });

  test('acquires only an unclaimed Redis lock with an owner token', async () => {
    const token = await roleCache.acquireLock('role-lock:ADMIN');

    expect(token).toEqual(expect.any(String));
    expect(mockRedisClient.set).toHaveBeenCalledWith('role-lock:ADMIN', token, 'PX', 30_000, 'NX');
  });

  test('does not report ownership when Redis already holds the lock', async () => {
    mockRedisClient.set.mockResolvedValueOnce(null);

    await expect(roleCache.acquireLock('role-lock:ADMIN')).resolves.toBeNull();
  });

  test('fails closed when the shared Redis cache exists but the lock client is unavailable', () => {
    mockIORedisClient = null;
    jest.resetModules();

    const sharedCacheWithoutLockClient = require('./getLogStores')(CacheKeys.ROLES);

    expect(sharedCacheWithoutLockClient.crossProcess).toBe(true);
    expect(sharedCacheWithoutLockClient.acquireLock).toBeUndefined();
    expect(sharedCacheWithoutLockClient.renewLock).toBeUndefined();
    expect(sharedCacheWithoutLockClient.releaseLock).toBeUndefined();
  });

  test('renews and releases a lease only when its token still owns it', async () => {
    await expect(roleCache.renewLock('role-lock:ADMIN', 'owner-a')).resolves.toBe(true);
    expect(mockRedisClient.eval.mock.calls[0][0]).toContain(
      "redis.call('GET', KEYS[1]) == ARGV[1]",
    );
    expect(mockRedisClient.eval.mock.calls[0]).toEqual([
      expect.stringContaining("redis.call('PEXPIRE', KEYS[1], ARGV[2])"),
      1,
      'role-lock:ADMIN',
      'owner-a',
      30_000,
    ]);

    await roleCache.releaseLock('role-lock:ADMIN', 'owner-a');
    expect(mockRedisClient.eval.mock.calls[1][0]).toContain("redis.call('DEL', KEYS[1])");
    expect(mockRedisClient.eval.mock.calls[1].slice(1)).toEqual([1, 'role-lock:ADMIN', 'owner-a']);
  });

  test('does not report lease renewal when Redis says the token no longer owns the lock', async () => {
    mockRedisClient.eval.mockResolvedValueOnce(0);

    await expect(roleCache.renewLock('role-lock:ADMIN', 'expired-owner')).resolves.toBe(false);
  });

  test('surfaces Redis command failures instead of pretending a lease succeeded', async () => {
    const redisError = new Error('Redis unavailable');
    mockRedisClient.set.mockRejectedValueOnce(redisError);

    await expect(roleCache.acquireLock('role-lock:ADMIN')).rejects.toBe(redisError);

    mockRedisClient.eval.mockRejectedValueOnce(redisError);
    await expect(roleCache.renewLock('role-lock:ADMIN', 'owner-a')).rejects.toBe(redisError);
  });

  test('does not install cross-process locks when the role namespace is explicitly in memory', () => {
    mockCacheConfig.FORCED_IN_MEMORY_CACHE_NAMESPACES = [CacheKeys.ROLES];
    jest.resetModules();

    const localCache = require('./getLogStores')(CacheKeys.ROLES);

    expect(localCache.crossProcess).not.toBe(true);
    expect(localCache.acquireLock).toBeUndefined();
    expect(localCache.renewLock).toBeUndefined();
    expect(localCache.releaseLock).toBeUndefined();
  });
});

describe('auditCache', () => {
  it('logs counts and TTL info without cache keys or values', async () => {
    const secretKey = 'user-id-1234567890';
    const secretValue = 'super-secret-access-token';
    const getLogStores = require('./getLogStores');
    const logger = require('@librechat/data-schemas').logger;
    const store = getLogStores(CacheKeys.ADMIN_OAUTH_EXCHANGE);
    await store.set(secretKey, { access_token: secretValue });

    const info = jest.spyOn(logger, 'info').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    getLogStores.auditCache();

    const output = JSON.stringify(info.mock.calls);
    expect(output).toContain(CacheKeys.ADMIN_OAUTH_EXCHANGE);
    expect(output).toContain('count=1');
    expect(output).not.toContain(secretValue);
    expect(output).not.toContain(secretKey);
    expect(log).not.toHaveBeenCalled();

    info.mockRestore();
    log.mockRestore();
    await store.clear();
  });
});
