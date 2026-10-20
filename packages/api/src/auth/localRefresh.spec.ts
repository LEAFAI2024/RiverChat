import jwt, { JsonWebTokenError, TokenExpiredError } from 'jsonwebtoken';
import type { Request, Response } from 'express';
import {
  AUTH_REFRESH_CREDENTIAL_INVALID_CODE,
  createLocalRefreshHandler,
  sanitizeUserForAuthResponse,
} from './localRefresh';

type ApiRootRefreshInvalidCode = typeof import('../index').AUTH_REFRESH_CREDENTIAL_INVALID_CODE;
const apiRootRefreshInvalidCode: ApiRootRefreshInvalidCode = AUTH_REFRESH_CREDENTIAL_INVALID_CODE;

describe('local refresh session validation', () => {
  it('publishes the authoritative account id for a lean LEAF refresh user', () => {
    const user = {
      _id: { toString: () => 'native-account-42' },
      id: 'stale-virtual-id',
      provider: 'leaf',
      password: 'never-return',
      refreshToken: [{ refreshToken: 'never-return' }],
    };

    expect(sanitizeUserForAuthResponse(user)).toEqual({
      _id: user._id,
      id: 'native-account-42',
      provider: 'leaf',
    });
    expect(sanitizeUserForAuthResponse({ _id: 'lean-account-43', provider: 'leaf' })).toEqual({
      _id: 'lean-account-43',
      id: 'lean-account-43',
      provider: 'leaf',
    });
  });

  it('keeps the invalid-refresh code exported from the API root barrel', () => {
    expect(apiRootRefreshInvalidCode).toBe(AUTH_REFRESH_CREDENTIAL_INVALID_CODE);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passes the exact verified refresh credential when reusing its existing session', async () => {
    const refreshToken = 'presented-refresh-token';
    const session = {
      _id: { toString: () => 'session-1' },
      expiration: new Date(Date.now() + 60_000),
    };
    const user = {
      _id: 'user-1',
      provider: 'local',
      twoFactorEnabled: false,
      twoFactorEnrolledAt: undefined,
      credentialsChangedAt: undefined,
    };
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn().mockResolvedValue(user),
      findSession: jest.fn().mockResolvedValue(session),
      setAuthTokens: jest.fn().mockResolvedValue('access-token'),
      deleteSession: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      deleteAllUserSessions: jest.fn().mockResolvedValue({ deletedCount: 0 }),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn().mockReturnValue(false),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    const request = { query: {} } as Request;
    jest.spyOn(jwt, 'verify').mockImplementation(() => ({ id: 'user-1', iat: 1 }) as never);

    await createLocalRefreshHandler(deps)(request, response, refreshToken);

    expect(deps.setAuthTokens).toHaveBeenCalledWith(
      'user-1',
      response,
      session,
      request,
      refreshToken,
    );
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('propagates a user lookup failure without treating it as an invalid token', async () => {
    const refreshToken = 'presented-refresh-token';
    const databaseError = new Error('database unavailable');
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn().mockRejectedValue(databaseError),
      findSession: jest.fn(),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    const request = { query: {} } as Request;
    jest.spyOn(jwt, 'verify').mockImplementation(() => ({ id: 'user-1', iat: 1 }) as never);

    await expect(createLocalRefreshHandler(deps)(request, response, refreshToken)).rejects.toBe(
      databaseError,
    );

    expect(response.status).not.toHaveBeenCalled();
    expect(response.clearCookie).not.toHaveBeenCalled();
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('rejects only a JWT verification error as an invalid refresh token', async () => {
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn(),
      findSession: jest.fn(),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    jest.spyOn(jwt, 'verify').mockImplementation(() => {
      throw new JsonWebTokenError('invalid signature');
    });

    await createLocalRefreshHandler(deps)({ query: {} } as Request, response, 'invalid-token');

    expect(deps.getUserById).not.toHaveBeenCalled();
    expect(deps.warn).toHaveBeenCalledWith('[refreshController] Invalid refresh token');
    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
    expect(response.clearCookie).toHaveBeenCalledWith('refreshToken');
  });

  it('returns the same invalid-credential contract for an expired refresh token', async () => {
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn(),
      findSession: jest.fn(),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    jest.spyOn(jwt, 'verify').mockImplementation(() => {
      throw new TokenExpiredError('jwt expired', new Date(0));
    });

    await createLocalRefreshHandler(deps)({ query: {} } as Request, response, 'expired-token');

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
    expect(deps.getUserById).not.toHaveBeenCalled();
    expect(response.clearCookie).toHaveBeenCalledWith('refreshToken');
  });

  it('clears the refresh cookie when the verified token payload is malformed', async () => {
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn(),
      findSession: jest.fn(),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    jest.spyOn(jwt, 'verify').mockReturnValue('not-an-object' as never);

    await createLocalRefreshHandler(deps)({ query: {} } as Request, response, 'signed-token');

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
    expect(response.clearCookie).toHaveBeenCalledWith('refreshToken');
    expect(deps.getUserById).not.toHaveBeenCalled();
  });

  it('propagates JWT verifier configuration errors instead of classifying them as credentials', async () => {
    const configurationError = new JsonWebTokenError('secretOrPublicKey must have a value');
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn(),
      findSession: jest.fn(),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    jest.spyOn(jwt, 'verify').mockImplementation(() => {
      throw configurationError;
    });

    await expect(
      createLocalRefreshHandler(deps)({ query: {} } as Request, response, 'candidate-token'),
    ).rejects.toBe(configurationError);

    expect(response.status).not.toHaveBeenCalled();
    expect(response.clearCookie).not.toHaveBeenCalled();
  });

  it('treats a refresh credential without a matching session as invalid', async () => {
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn().mockResolvedValue({ _id: 'user-1' }),
      findSession: jest.fn().mockResolvedValue(null),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    jest.spyOn(jwt, 'verify').mockImplementation(() => ({ id: 'user-1', iat: 1 }) as never);

    await createLocalRefreshHandler(deps)({ query: {} } as Request, response, 'signed-token');

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
    expect(response.clearCookie).toHaveBeenCalledWith('refreshToken');
  });

  it('propagates a session lookup failure without clearing the refresh cookie', async () => {
    const databaseError = new Error('session store unavailable');
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn().mockResolvedValue({ _id: 'user-1' }),
      findSession: jest.fn().mockRejectedValue(databaseError),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    jest.spyOn(jwt, 'verify').mockImplementation(() => ({ id: 'user-1', iat: 1 }) as never);

    await expect(
      createLocalRefreshHandler(deps)({ query: {} } as Request, response, 'signed-token'),
    ).rejects.toBe(databaseError);

    expect(response.clearCookie).not.toHaveBeenCalled();
    expect(response.status).not.toHaveBeenCalled();
  });

  it('keeps a missing account distinct from an invalid refresh credential', async () => {
    const deps = {
      userProjection: '_id provider',
      getUserById: jest.fn().mockResolvedValue(null),
      findSession: jest.fn(),
      setAuthTokens: jest.fn(),
      deleteSession: jest.fn(),
      deleteAllUserSessions: jest.fn(),
      clearCloudFrontCookies: jest.fn(),
      isTwoFactorEnrollmentRequired: jest.fn(),
      warn: jest.fn(),
    };
    const response = {
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
    } as unknown as Response;
    jest.spyOn(jwt, 'verify').mockImplementation(() => ({ id: 'user-1', iat: 1 }) as never);

    await createLocalRefreshHandler(deps)({ query: {} } as Request, response, 'signed-token');

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ code: 'AUTH_REFRESH_ACCOUNT_UNAVAILABLE' });
    expect(response.json).not.toHaveBeenCalledWith({ code: 'AUTH_REFRESH_CREDENTIAL_INVALID' });
    expect(response.clearCookie).toHaveBeenCalledWith('refreshToken');
  });
});
