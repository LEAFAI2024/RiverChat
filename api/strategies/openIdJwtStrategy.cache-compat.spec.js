const { SystemRoles } = require('librechat-data-provider');

let mockVerifyCallback;
const mockLogger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
const mockUser = {
  _id: { toString: () => 'user-1' },
  role: SystemRoles.USER,
  provider: 'openid',
  tenantId: 'tenant-1',
  email: 'user@example.com',
};
const mockFindOpenIDUser = jest.fn(async () => ({
  user: { ...mockUser },
  error: null,
  migration: false,
}));
const mockGetCachedAuthUserDoc = jest.fn();
const mockSetCachedAuthUserDoc = jest.fn();
const mockUpdateUser = jest.fn();
const mockStore = { get: jest.fn(), set: jest.fn(), delete: jest.fn() };
const mockApi = {
  isEnabled: jest.fn(() => false),
  findOpenIDUser: mockFindOpenIDUser,
  getOpenIdEmail: (payload) => payload.email,
  getOpenIdIssuer: () => 'https://issuer.example.com',
  normalizeOpenIdIssuer: (value) => value,
  buildAuthUserDocCacheKey: jest.fn(() => 'auth-user-key'),
  getAuthUserDocCacheMode: jest.fn(() => 'on'),
  getCachedAuthUserDoc: mockGetCachedAuthUserDoc,
  getValidOpenIdReuseUserId: jest.fn(() => null),
  invalidateCachedAuthUserDoc: jest.fn(),
  setCachedAuthUserDoc: mockSetCachedAuthUserDoc,
  getHttpsProxyAgent: jest.fn(),
  math: jest.fn((_value, fallback) => fallback),
  // Deliberately omit captureAuthUserDocCacheGeneration to model an older compiled API package.
};

jest.mock('passport-jwt', () => ({
  Strategy: jest.fn((_options, verifyCallback) => {
    mockVerifyCallback = verifyCallback;
    return { name: 'jwt' };
  }),
  ExtractJwt: { fromAuthHeaderAsBearerToken: jest.fn(() => 'mock-extractor') },
}));
jest.mock('jwks-rsa', () => ({ passportJwtSecret: jest.fn(() => 'mock-secret-provider') }));
jest.mock('https-proxy-agent', () => ({ HttpsProxyAgent: jest.fn() }));
jest.mock('@librechat/data-schemas', () => ({
  logger: mockLogger,
  getTenantId: jest.fn(() => 'tenant-1'),
  runAsSystem: jest.fn((callback) => callback()),
}));
jest.mock('@librechat/api', () => mockApi);
jest.mock('~/models', () => ({
  updateUser: mockUpdateUser,
  findUser: jest.fn(),
  isAgentTriggerPrincipalActive: jest.fn(async () => true),
}));
jest.mock('~/server/services/Files/strategies', () => ({
  getStrategyFunctions: jest.fn(() => ({ saveBuffer: jest.fn() })),
}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn(async () => ({})) }));
jest.mock('~/cache/getLogStores', () => jest.fn(() => mockStore));

const openIdJwtLogin = require('./openIdJwtStrategy');

test('bypasses the optional auth cache when the runtime lacks generation fencing', async () => {
  openIdJwtLogin({
    serverMetadata: () => ({
      issuer: 'https://issuer.example.com',
      jwks_uri: 'https://issuer.example.com/.well-known/jwks.json',
    }),
  });

  const result = await new Promise((resolve, reject) => {
    mockVerifyCallback(
      {
        headers: { authorization: 'Bearer access-token' },
        session: { openidTokens: { accessToken: 'access-token', idToken: 'id-token' } },
      },
      {
        iss: 'https://issuer.example.com',
        sub: 'subject-1',
        email: 'user@example.com',
        exp: 2_000_000_000,
      },
      (error, user, info) => (error ? reject(error) : resolve({ user, info })),
    );
  });

  expect(result.user).toMatchObject({ id: 'user-1', provider: 'openid' });
  expect(mockFindOpenIDUser).toHaveBeenCalledTimes(1);
  expect(mockGetCachedAuthUserDoc).not.toHaveBeenCalled();
  expect(mockSetCachedAuthUserDoc).not.toHaveBeenCalled();
  expect(mockLogger.warn).toHaveBeenCalledWith(
    '[openIdJwtLogin] Auth user document caching is disabled because generation fencing is unavailable.',
  );
});
