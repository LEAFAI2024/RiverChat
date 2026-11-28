const { Keyv } = require('keyv');

const mockBanCacheStore = new Map();
const mockBanCache = new Keyv({ store: mockBanCacheStore, namespace: 'ban', ttl: 0 });
const mockBanLogs = new Keyv({ store: new Map(), namespace: 'social-ban-logs', ttl: 60000 });
const mockLogger = { warn: jest.fn(), error: jest.fn() };
let mockBanLogsError;

jest.mock(
  '@librechat/data-schemas',
  () => ({ logger: mockLogger }),
  { virtual: true },
);
jest.mock(
  'librechat-data-provider',
  () => ({
    ErrorTypes: { AUTH_BANNED: 'AUTH_BANNED' },
    ViolationTypes: { BAN: 'ban' },
  }),
  { virtual: true },
);
jest.mock(
  '@librechat/api',
  () => ({
    getBanIp: jest.fn((req) => req.ip),
    isEnabled: (value) => value === 'true',
    keyvMongo: mockBanCacheStore,
    removePorts: jest.fn((req) => req.ip),
  }),
  { virtual: true },
);
jest.mock(
  '~/cache',
  () => ({
    getLogStores: () => {
      if (mockBanLogsError) {
        throw mockBanLogsError;
      }
      return mockBanLogs;
    },
  }),
  { virtual: true },
);
jest.mock('~/models', () => ({ findUser: jest.fn() }), { virtual: true });
jest.mock('ua-parser-js', () => jest.fn(() => ({ browser: { name: 'Chrome' } })), {
  virtual: true,
});
jest.mock('./oauthNavigation', () => ({
  isOAuthNavigation: jest.fn(() => false),
  redirectOAuthFailure: jest.fn(),
}));
jest.mock('./denyRequest', () => jest.fn());

const checkBan = require('./checkBan');

describe('checkBan social user authority wiring', () => {
  const originalBanViolations = process.env.BAN_VIOLATIONS;
  const originalUseRedis = process.env.USE_REDIS;

  beforeEach(async () => {
    await mockBanCache.clear();
    await mockBanLogs.clear();
    mockLogger.warn.mockClear();
    mockBanLogsError = undefined;
    process.env.BAN_VIOLATIONS = 'true';
    delete process.env.USE_REDIS;
  });

  afterAll(() => {
    if (originalBanViolations === undefined) {
      delete process.env.BAN_VIOLATIONS;
    } else {
      process.env.BAN_VIOLATIONS = originalBanViolations;
    }
    if (originalUseRedis === undefined) {
      delete process.env.USE_REDIS;
    } else {
      process.env.USE_REDIS = originalUseRedis;
    }
  });

  it('exports the ban lookup used by the social-session route', () => {
    expect(checkBan.isUserBanned).toEqual(expect.any(Function));
  });

  it('returns false when ban enforcement is disabled', async () => {
    process.env.BAN_VIOLATIONS = 'false';

    await expect(checkBan.isUserBanned('user-1')).resolves.toBe(false);
  });

  it('returns false for an unbanned user', async () => {
    await expect(checkBan.isUserBanned('user-1')).resolves.toBe(false);
  });

  it('returns true for a cached user ban', async () => {
    await mockBanCache.set('user-1', { type: 'login' });

    await expect(checkBan.isUserBanned('user-1')).resolves.toBe(true);
  });

  it('returns true and caches an active user ban', async () => {
    const ban = { type: 'login', expiresAt: Date.now() + 30000 };
    await mockBanLogs.set('user-1', ban);

    await expect(checkBan.isUserBanned('user-1')).resolves.toBe(true);
    await expect(mockBanCache.get('user-1')).resolves.toEqual(ban);
  });

  it('deletes an expired user ban and returns false', async () => {
    await mockBanLogs.set('user-1', { type: 'login', expiresAt: Date.now() - 1000 });

    await expect(checkBan.isUserBanned('user-1')).resolves.toBe(false);
    await expect(mockBanLogs.get('user-1')).resolves.toBeUndefined();
  });

  it('rejects when the authenticated user identity is missing', async () => {
    await expect(checkBan.isUserBanned('')).rejects.toThrow('SOCIAL_BAN_AUTHORITY_UNAVAILABLE');
  });

  it('propagates ban-store failures so the session handler fails closed', async () => {
    mockBanLogsError = new Error('store unavailable');

    await expect(checkBan.isUserBanned('user-1')).rejects.toThrow('store unavailable');
  });
});
