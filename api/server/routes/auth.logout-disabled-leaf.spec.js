const express = require('express');
const request = require('supertest');

const mockJwtAuthOriginalUrls = [];
const mockLogoutRequests = [];
const mockListPasskeys = jest.fn((_req, res) => res.status(204).end());
const mockLogoutController = jest.fn((req, res) => {
  mockLogoutRequests.push({ originalUrl: req.originalUrl, user: req.user });
  return res.status(204).end();
});
const mockRequireJwtAuth = jest.fn((req, res, next) => {
  mockJwtAuthOriginalUrls.push(req.originalUrl);
  const isOwnerCleanupPath = req.method === 'POST' && req.originalUrl === '/api/agents/chat/abort';
  if (req.user?.provider === 'leaf' && !isOwnerCleanupPath) {
    return res.status(401).json({ code: 'LEAF_LOGIN_DISABLED' });
  }
  return next();
});

jest.mock('@librechat/api', () => {
  const pass = (_req, _res, next) => next();
  return {
    limiterCache: jest.fn(() => ({})),
    createSetBalanceConfig: jest.fn(() => pass),
    requireTwoFactorSetupToken: pass,
    createTwoFactorManagementLimiter: jest.fn(() => pass),
    forceRefreshCloudFrontAuthCookies: jest.fn(() => ({ enabled: false })),
    blockTwoFactorDisableWhenRequired: pass,
    requireTwoFactorSetupAcknowledgementToken: pass,
    requireTwoFactorSetupFinalizationToken: pass,
  };
});

jest.mock(
  '~/server/middleware',
  () =>
    new Proxy(
      {},
      {
        get: (_target, key) =>
          key === 'requireJwtAuth'
            ? (...args) => mockRequireJwtAuth(...args)
            : (_req, _res, next) => next(),
      },
    ),
);

jest.mock('~/server/controllers/AuthController', () => {
  const respond = (_req, res) => res.status(204).end();
  return {
    resetPasswordRequestController: respond,
    resetPasswordController: respond,
    registrationController: respond,
    graphTokenController: respond,
    refreshController: respond,
  };
});

jest.mock('~/server/controllers/TwoFactorController', () => {
  const respond = (_req, res) => res.status(204).end();
  return {
    regenerateBackupCodes: respond,
    disable2FA: respond,
    confirm2FA: respond,
    enable2FA: respond,
    verify2FA: respond,
  };
});

jest.mock('~/server/controllers/auth/TwoFactorAuthController', () => {
  const respond = (_req, res) => res.status(204).end();
  return {
    verify2FAWithTempToken: respond,
    confirm2FASetupWithTempToken: respond,
    acknowledge2FASetup: respond,
    finalize2FASetup: respond,
  };
});

jest.mock('~/server/controllers/auth/PasskeyController', () => {
  const respond = (_req, res) => res.status(204).end();
  return {
    listPasskeys: (...args) => mockListPasskeys(...args),
    updatePasskey: respond,
    removePasskey: respond,
    authenticatePasskey: (_req, _res, next) => next(),
    loginPasskeyOptions: respond,
    registerPasskeyOptions: respond,
    registerPasskeyVerify: respond,
  };
});

jest.mock('~/server/controllers/auth/LogoutController', () => ({
  logoutController: (...args) => mockLogoutController(...args),
}));
jest.mock('~/server/controllers/auth/LoginController', () => ({
  loginController: (_req, res) => res.status(204).end(),
}));
jest.mock('~/models', () => ({
  findBalanceByUser: jest.fn(),
  upsertBalanceFields: jest.fn(),
}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));

const previousLeafLoginEnabled = process.env.LEAF_LOGIN_ENABLED;
process.env.LEAF_LOGIN_ENABLED = 'false';
const authRoutes = require('./auth');

describe('disabled LEAF logout route authentication', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use((req, _res, next) => {
      if (req.get('x-test-leaf') === '1') {
        req.user = { id: 'disabled-leaf-user', provider: 'leaf' };
      }
      next();
    });
    app.use('/api/auth', authRoutes);
  });

  afterAll(() => {
    if (previousLeafLoginEnabled === undefined) delete process.env.LEAF_LOGIN_ENABLED;
    else process.env.LEAF_LOGIN_ENABLED = previousLeafLoginEnabled;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockJwtAuthOriginalUrls.length = 0;
    mockLogoutRequests.length = 0;
  });

  it('allows a disabled LEAF principal to logout, restoring the real route before handling it', async () => {
    await request(app).post('/api/auth/logout').set('x-test-leaf', '1').expect(204);

    expect(mockJwtAuthOriginalUrls).toEqual(['/api/agents/chat/abort']);
    expect(mockLogoutRequests).toEqual([
      {
        originalUrl: '/api/auth/logout',
        user: { id: 'disabled-leaf-user', provider: 'leaf' },
      },
    ]);
  });

  it('does not extend the disabled LEAF exception to another authenticated endpoint', async () => {
    await request(app).get('/api/auth/passkey').set('x-test-leaf', '1').expect(401);

    expect(mockJwtAuthOriginalUrls).toEqual(['/api/auth/passkey']);
    expect(mockListPasskeys).not.toHaveBeenCalled();
    expect(mockLogoutController).not.toHaveBeenCalled();
  });
});
