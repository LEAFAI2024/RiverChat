import jwt, { JsonWebTokenError, NotBeforeError, TokenExpiredError } from 'jsonwebtoken';
import {
  AUTH_REFRESH_CREDENTIAL_INVALID_CODE,
  TWO_FACTOR_ENROLLMENT_REQUIRED_CODE,
} from 'librechat-data-provider';
import type { ISession, OIDCTokens } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type { TokenIssuance, TwoFactorAccount } from './twoFactor';
import {
  generateTwoFactorSetupToken,
  isTokenRetired,
  recheckMintedCredential,
  withdrawMintedSession,
  isTwoFactorEnrollmentRequired,
  TOKEN_RETIREMENT_FIELDS,
} from './twoFactor';
import { clearSessionHintCookie } from '~/oauth/csrf';

export { AUTH_REFRESH_CREDENTIAL_INVALID_CODE };

function clearInvalidRefreshCredentialCookies(res: Response): void {
  res.clearCookie('refreshToken');
  clearSessionHintCookie(res);
}

const invalidCredentialMessages = [
  'jwt malformed',
  'invalid token',
  'jwt must be a string',
  'jwt signature is required',
  'invalid signature',
  'invalid algorithm',
  'invalid nbf value',
  'invalid exp value',
];

function isDefinitivelyInvalidRefreshCredential(error: unknown): boolean {
  if (error instanceof TokenExpiredError || error instanceof NotBeforeError) {
    return true;
  }
  if (!(error instanceof JsonWebTokenError)) {
    return false;
  }
  return (
    invalidCredentialMessages.includes(error.message) ||
    /^jwt (?:audience|issuer|id|subject|nonce) invalid\b/.test(error.message)
  );
}

type UserIdentifier = string | { toString(): string };

type RefreshUser = Pick<
  TwoFactorAccount,
  | '_id'
  | 'provider'
  | 'tenantId'
  | 'orgId'
  | 'storageRegion'
  | 'twoFactorEnabled'
  | 'twoFactorEnrolledAt'
  | 'credentialsChangedAt'
>;

type RefreshSession = Pick<ISession, 'expiration'> & { _id: UserIdentifier };
type SessionDeletionResult = { deletedCount?: number };
type AuthResponseSource = TwoFactorAccount & {
  __v?: number;
  federatedTokens?: OIDCTokens;
  refreshToken?: { refreshToken?: string }[];
};

interface LocalRefreshDependencies {
  userProjection: string;
  getUserById: (userId: string, projection: string) => Promise<RefreshUser | null>;
  findSession: (
    query: { userId: string; refreshToken: string },
    options: { lean: false },
  ) => Promise<RefreshSession | null>;
  setAuthTokens: (
    userId: string,
    res: Response,
    session: RefreshSession | null,
    req: Request,
    currentRefreshToken?: string,
  ) => Promise<string>;
  deleteSession: (query: { sessionId: string }) => Promise<SessionDeletionResult>;
  deleteAllUserSessions: (query: { userId: string }) => Promise<SessionDeletionResult>;
  clearCloudFrontCookies: (
    res: Response,
    scope: { userId: string; tenantId?: string; storageRegion?: string },
  ) => void;
  generateTwoFactorSetupToken?: typeof generateTwoFactorSetupToken;
  isTwoFactorEnrollmentRequired?: typeof isTwoFactorEnrollmentRequired;
  warn: (message: string) => void;
}

/**
 * Preserve the refresh response contract. The shared allowlist excludes `openidId`, which existing
 * OpenID refresh clients receive and the controller tests assert, so switching sanitizers here
 * would silently change the response shape.
 */
export function sanitizeUserForAuthResponse<T extends object>(
  user: T | null | undefined,
): Partial<T> {
  const hydrated = user as (T & { toObject?: () => AuthResponseSource }) | null | undefined;
  const source = (typeof hydrated?.toObject === 'function' ? hydrated.toObject() : hydrated) ?? {};
  const {
    password: _password,
    __v: _version,
    totpSecret: _totpSecret,
    backupCodes: _backupCodes,
    pendingTotpSecret: _pendingTotpSecret,
    pendingBackupCodes: _pendingBackupCodes,
    twoFactorAcknowledgementNonceHash: _acknowledgementHash,
    twoFactorFinalizationNonceHash: _finalizationHash,
    federatedTokens: _federatedTokens,
    refreshToken: _refreshToken,
    ...safeUser
  } = source as AuthResponseSource;
  const id = safeUser._id?.toString().trim();
  return (id ? { ...safeUser, id } : safeUser) as Partial<T>;
}

/** Handles only the local refresh branch after OpenID ownership has been resolved. */
export function createLocalRefreshHandler(deps: LocalRefreshDependencies) {
  const requiresEnrollment = deps.isTwoFactorEnrollmentRequired ?? isTwoFactorEnrollmentRequired;
  const mintSetupToken = deps.generateTwoFactorSetupToken ?? generateTwoFactorSetupToken;

  /**
   * The session lookup resolves before the response credential is minted. Recovery may land in
   * between, deleting the old session while the newly minted token postdates credentialsChangedAt.
   * Read the cutoff after minting so that race withdraws the resurrected session.
   */
  const isCredentialRetired = async (userId: string, credential: TokenIssuance) => {
    const current = await deps.getUserById(userId, TOKEN_RETIREMENT_FIELDS);
    return isTokenRetired(credential, current);
  };

  const revokeSession = (res: Response, user: RefreshUser, userId: string) =>
    withdrawMintedSession(res, user, userId, deps);

  const withdrawSession = async (res: Response, user: RefreshUser, userId: string) => {
    deps.warn(
      `[refreshController] Password was reset while the refresh was in flight: userId=${userId}`,
    );
    await revokeSession(res, user, userId);
    return res.status(401).json({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
  };

  return async (
    req: Request,
    res: Response,
    refreshToken: string | undefined,
  ): Promise<Response | void> => {
    if (!refreshToken) {
      clearSessionHintCookie(res);
      return res.status(200).send('Refresh token not provided');
    }

    let payload: jwt.JwtPayload | string;
    try {
      payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET ?? '');
    } catch (error) {
      if (!isDefinitivelyInvalidRefreshCredential(error)) {
        throw error;
      }
      deps.warn('[refreshController] Invalid refresh token');
      clearInvalidRefreshCredentialCookies(res);
      return res.status(401).json({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
    }
    if (typeof payload === 'string' || typeof payload.id !== 'string') {
      deps.warn('[refreshController] Invalid refresh token payload');
      clearInvalidRefreshCredentialCookies(res);
      return res.status(401).json({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
    }

    const userId = payload.id;
    const user = await deps.getUserById(userId, deps.userProjection);
    if (!user) {
      clearInvalidRefreshCredentialCookies(res);
      return res.status(403).json({ code: 'AUTH_REFRESH_ACCOUNT_UNAVAILABLE' });
    }

    const credential: TokenIssuance = {
      issuedAt: payload.iat,
      issuedAtMs: typeof payload.issuedAtMs === 'number' ? payload.issuedAtMs : undefined,
    };
    /**
     * Enrollment stamps its cutoff before session revocation. Dating the incoming credential
     * closes that gap even if revocation fails, and also covers password recovery.
     */
    if (isTokenRetired(credential, user)) {
      deps.warn(
        `[refreshController] Refresh token predates enrollment or password reset: userId=${userId}`,
      );
      clearInvalidRefreshCredentialCookies(res);
      return res.status(401).json({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
    }

    if (process.env.NODE_ENV === 'CI') {
      const token = await deps.setAuthTokens(userId, res, null, req);
      return res.status(200).send({ token, user: sanitizeUserForAuthResponse(user) });
    }

    const session = await deps.findSession({ userId, refreshToken }, { lean: false });
    if (session && session.expiration > new Date()) {
      if (requiresEnrollment(user)) {
        await deps.deleteSession({ sessionId: session._id.toString() });
        res.clearCookie('refreshToken');
        clearSessionHintCookie(res);
        deps.clearCloudFrontCookies(res, {
          userId,
          tenantId: user.tenantId ?? user.orgId,
          storageRegion: user.storageRegion,
        });
        /** The setup token outranks the refresh credential that bought it. */
        const tempToken = mintSetupToken(userId, process.env.JWT_SECRET ?? '');
        if (await isCredentialRetired(userId, credential)) {
          return withdrawSession(res, user, userId);
        }
        return res.status(200).send({
          code: TWO_FACTOR_ENROLLMENT_REQUIRED_CODE,
          twoFAPending: true,
          twoFASetupRequired: true,
          tempToken,
        });
      }

      const token = await deps.setAuthTokens(userId, res, session, req, refreshToken);
      const retired = await recheckMintedCredential(
        () => isCredentialRetired(userId, credential),
        () => revokeSession(res, user, userId),
      );
      if (retired) {
        return withdrawSession(res, user, userId);
      }
      return res.status(200).send({ token, user: sanitizeUserForAuthResponse(user) });
    }
    clearInvalidRefreshCredentialCookies(res);
    return res.status(401).json({ code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE });
  };
}
