jest.mock('~/server/services/AuthService', () => ({ logoutUser: jest.fn() }));
jest.mock('~/server/services/RefreshTokenBridge', () => ({
  deleteAllRefreshTokenBridges: jest.fn(),
}));
jest.mock('~/server/services/OpenIDRefreshRecovery', () => ({
  revokeOpenIDRefreshTokenChain: jest.fn(),
}));
jest.mock('~/strategies', () => ({ getOpenIdConfig: jest.fn() }));
const mockPgClient = { query: jest.fn(), release: jest.fn() };
const mockPgPool = { connect: jest.fn(), end: jest.fn() };
jest.mock('pg', () => ({ Pool: jest.fn().mockImplementation(() => mockPgPool) }));
jest.mock('@librechat/api', () => ({
  revokeBrowserAccessAfterLogout: jest.fn(),
  isEnabled: (value) => value === 'true',
  math: (_value, fallback) => fallback,
  clearSessionHintCookie: (res) => res.clearCookie('session_hint'),
  clearCloudFrontCookies: jest.fn(),
}));

const { logoutUser } = require('~/server/services/AuthService');
const { logoutController } = require('./LogoutController');

describe('native logout with explicit LEAF revocation failure', () => {
  it('still clears native cookies and reports cloud revocation as failed', async () => {
    logoutUser.mockResolvedValue({ status: 200, message: 'Logout successful' });
    const req = { headers: {}, user: { id: 'native-test-id', provider: 'leaf' } };
    const res = {
      locals: {
        leafLogoutFailure: 'LEAF_DATABASE_POOL_FAILED',
        leafSessionRevocationCompleted: false,
      },
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };
    await logoutController(req, res);
    expect(logoutUser).toHaveBeenCalledWith(req, undefined);
    expect(res.clearCookie).toHaveBeenCalledWith('refreshToken');
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Logout successful',
      success: false,
      error_code: 'LEAF_DATABASE_POOL_FAILED',
      native_logout_completed: true,
      leaf_session_revocation_completed: false,
    });
  });

  it('revokes a stale bridge session on native logout while LEAF login is disabled', async () => {
    const originalEnv = {
      LEAF_LOGIN_ENABLED: process.env.LEAF_LOGIN_ENABLED,
      LEAF_DATABASE_URL: process.env.LEAF_DATABASE_URL,
      LEAF_TENANT_ID: process.env.LEAF_TENANT_ID,
      LEAF_PUBLIC_ORIGIN: process.env.LEAF_PUBLIC_ORIGIN,
    };
    const sessionId = 'a'.repeat(64);
    const sessionHash = require('node:crypto').createHash('sha256').update(sessionId).digest('hex');
    process.env.LEAF_LOGIN_ENABLED = 'false';
    process.env.LEAF_DATABASE_URL = 'postgres://leaf-db.example.test/leaf';
    process.env.LEAF_TENANT_ID = 'tenant-test';
    process.env.LEAF_PUBLIC_ORIGIN = 'https://leaf.example.test';
    mockPgPool.connect.mockResolvedValue(mockPgClient);
    mockPgPool.end.mockResolvedValue(undefined);
    mockPgClient.query.mockImplementation(async (query) =>
      String(query).includes('SELECT leaf_user_id')
        ? { rows: [{ leaf_user_id: '61' }] }
        : { rows: [] },
    );
    logoutUser.mockResolvedValue({ status: 200, message: 'Logout successful' });
    const req = {
      headers: { cookie: `leaf_bridge=${sessionId}` },
      secure: true,
      user: { id: 'native-test-id', provider: 'leaf' },
    };
    const res = {
      locals: {},
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };

    try {
      await logoutController(req, res);

      expect(mockPgPool.connect).toHaveBeenCalledTimes(1);
      expect(mockPgClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
      expect(mockPgClient.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE leaf_foundation.bridge_sessions'),
        ['tenant-test', 'native-test-id', sessionHash],
      );
      expect(mockPgClient.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE leaf_foundation.sessions'),
        ['tenant-test', 'native-test-id', sessionHash],
      );
      expect(mockPgClient.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO leaf_foundation.audits'),
        ['tenant-test', 'native-test-id', sessionHash],
      );
      expect(mockPgClient.query).toHaveBeenLastCalledWith('COMMIT');
      expect(mockPgClient.release).toHaveBeenCalledTimes(1);
      expect(mockPgPool.end).toHaveBeenCalledTimes(1);
      expect(res.clearCookie).toHaveBeenCalledWith(
        'leaf_bridge',
        expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/' }),
      );
      expect(res.send).toHaveBeenCalledWith({ message: 'Logout successful' });
    } finally {
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      mockPgPool.connect.mockReset();
      mockPgPool.end.mockReset();
      mockPgClient.query.mockReset();
      mockPgClient.release.mockReset();
    }
  });

  it('does not report committed revocation as failed when database cleanup fails', async () => {
    const originalEnv = {
      LEAF_LOGIN_ENABLED: process.env.LEAF_LOGIN_ENABLED,
      LEAF_DATABASE_URL: process.env.LEAF_DATABASE_URL,
      LEAF_TENANT_ID: process.env.LEAF_TENANT_ID,
    };
    const sessionId = 'c'.repeat(64);
    process.env.LEAF_LOGIN_ENABLED = 'false';
    process.env.LEAF_DATABASE_URL = 'postgres://leaf-db.example.test/leaf';
    process.env.LEAF_TENANT_ID = 'tenant-test';
    mockPgPool.connect.mockResolvedValue(mockPgClient);
    mockPgPool.end.mockRejectedValue(new Error('pool cleanup failed'));
    mockPgClient.query.mockImplementation(async (query) =>
      String(query).includes('SELECT leaf_user_id')
        ? { rows: [{ leaf_user_id: '61' }] }
        : { rows: [] },
    );
    mockPgClient.release.mockImplementation(() => {
      throw new Error('client cleanup failed');
    });
    logoutUser.mockResolvedValue({ status: 200, message: 'Logout successful' });
    const req = {
      headers: { cookie: `leaf_bridge=${sessionId}` },
      user: { id: 'native-test-id', provider: 'leaf' },
    };
    const res = {
      locals: {},
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };

    try {
      await logoutController(req, res);

      expect(mockPgClient.query).toHaveBeenLastCalledWith('COMMIT');
      expect(mockPgClient.release).toHaveBeenCalledTimes(1);
      expect(mockPgPool.end).toHaveBeenCalledTimes(1);
      expect(res.send).toHaveBeenCalledWith({ message: 'Logout successful' });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).not.toHaveBeenCalledWith(
        expect.objectContaining({ error_code: 'LEAF_SESSION_REVOCATION_FAILED' }),
      );
    } finally {
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      mockPgPool.connect.mockReset();
      mockPgPool.end.mockReset();
      mockPgClient.query.mockReset();
      mockPgClient.release.mockReset();
    }
  });

  it('reports disabled-path revocation failure while still completing native logout', async () => {
    const originalEnv = {
      LEAF_LOGIN_ENABLED: process.env.LEAF_LOGIN_ENABLED,
      LEAF_DATABASE_URL: process.env.LEAF_DATABASE_URL,
      LEAF_TENANT_ID: process.env.LEAF_TENANT_ID,
    };
    const sessionId = 'b'.repeat(64);
    process.env.LEAF_LOGIN_ENABLED = 'false';
    delete process.env.LEAF_DATABASE_URL;
    delete process.env.LEAF_TENANT_ID;
    logoutUser.mockResolvedValue({ status: 200, message: 'Logout successful' });
    const req = {
      headers: { cookie: `leaf_bridge=${sessionId}` },
      user: { id: 'native-test-id', provider: 'leaf' },
    };
    const res = {
      locals: {},
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };

    try {
      await logoutController(req, res);

      expect(logoutUser).toHaveBeenCalledWith(req, undefined);
      expect(res.clearCookie).not.toHaveBeenCalledWith(
        'leaf_bridge',
        expect.objectContaining({ path: '/' }),
      );
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Logout successful',
        success: false,
        error_code: 'LEAF_SESSION_REVOCATION_UNAVAILABLE',
        native_logout_completed: true,
        leaf_session_revocation_completed: false,
      });
    } finally {
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('reports revocation failure when configured database connection fails', async () => {
    const originalEnv = {
      LEAF_LOGIN_ENABLED: process.env.LEAF_LOGIN_ENABLED,
      LEAF_DATABASE_URL: process.env.LEAF_DATABASE_URL,
      LEAF_TENANT_ID: process.env.LEAF_TENANT_ID,
    };
    const sessionId = 'd'.repeat(64);
    process.env.LEAF_LOGIN_ENABLED = 'false';
    process.env.LEAF_DATABASE_URL = 'postgres://leaf-db.example.test/leaf';
    process.env.LEAF_TENANT_ID = 'tenant-test';
    mockPgPool.connect.mockRejectedValue(new Error('database unavailable'));
    mockPgPool.end.mockResolvedValue(undefined);
    logoutUser.mockResolvedValue({ status: 200, message: 'Logout successful' });
    const req = {
      headers: { cookie: `leaf_bridge=${sessionId}` },
      user: { id: 'native-test-id', provider: 'leaf' },
    };
    const res = {
      locals: {},
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };

    try {
      await logoutController(req, res);

      expect(mockPgPool.connect).toHaveBeenCalledTimes(1);
      expect(mockPgPool.end).toHaveBeenCalledTimes(1);
      expect(mockPgClient.query).not.toHaveBeenCalled();
      expect(res.clearCookie).not.toHaveBeenCalledWith(
        'leaf_bridge',
        expect.objectContaining({ path: '/' }),
      );
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Logout successful',
        success: false,
        error_code: 'LEAF_SESSION_REVOCATION_FAILED',
        native_logout_completed: true,
        leaf_session_revocation_completed: false,
      });
    } finally {
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      mockPgPool.connect.mockReset();
      mockPgPool.end.mockReset();
      mockPgClient.query.mockReset();
      mockPgClient.release.mockReset();
    }
  });

  it('reports successful bridge revocation when later pairing cleanup fails', async () => {
    const previous = process.env.LEAF_LOGIN_ENABLED;
    process.env.LEAF_LOGIN_ENABLED = 'true';
    logoutUser.mockResolvedValue({ status: 200, message: 'Logout successful' });
    const req = { headers: {}, user: { id: 'native-test-id', provider: 'leaf' } };
    const res = {
      locals: {
        leafLogoutHandled: true,
        leafLogoutFailure: 'LEAF_LOGOUT_FAILED',
        leafSessionRevocationCompleted: true,
      },
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };

    try {
      await logoutController(req, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Logout successful',
        success: false,
        error_code: 'LEAF_LOGOUT_FAILED',
        native_logout_completed: true,
        leaf_session_revocation_completed: true,
      });
    } finally {
      if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = previous;
    }
  });
});
