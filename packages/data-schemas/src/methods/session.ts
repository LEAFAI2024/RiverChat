import { Schema } from 'mongoose';
import type * as t from '~/types/session';
import { createIndexesWithRetry } from '~/utils/retry';
import { signPayload, hashToken } from '~/crypto';
import logger from '~/config/winston';

type UpdateExpirationOptions = { expiresIn?: number };

const leafBindingIndexSchema = new Schema({}, { autoCreate: false, autoIndex: false });
leafBindingIndexSchema.index(
  { leafSessionHash: 1 },
  { unique: true, partialFilterExpression: { leafSessionHash: { $type: 'string' } } },
);

export class SessionError extends Error {
  public code: string;

  constructor(message: string, code: string = 'SESSION_ERROR') {
    super(message);
    this.name = 'SessionError';
    this.code = code;
  }
}

/** Default refresh token expiry: 7 days in milliseconds */
export const DEFAULT_REFRESH_TOKEN_EXPIRY: number = 1000 * 60 * 60 * 24 * 7;

// Factory function that takes mongoose instance and returns the methods
export function createSessionMethods(mongoose: typeof import('mongoose')): {
  findSession: (
    params: t.SessionSearchParams,
    options?: t.SessionQueryOptions,
  ) => Promise<t.ISession | null>;
  SessionError: typeof SessionError;
  deleteSession: (params: t.DeleteSessionParams) => Promise<{ deletedCount?: number }>;
  createSession: (userId: string, options?: t.CreateSessionOptions) => Promise<t.SessionResult>;
  bindLeafNativeSession: (input: {
    userId: string;
    sessionId: string;
    leafSessionHash: string;
  }) => Promise<boolean>;
  hasBoundLeafNativeSession: (input: {
    userId: string;
    leafSessionHash: string;
  }) => Promise<boolean>;
  upsertSession: (
    userId: string,
    refreshToken: string,
    options: t.UpsertSessionOptions,
  ) => Promise<t.ISession>;
  ensureSessionIndexes: () => Promise<void>;
  updateExpiration: (
    session: t.ISession | string,
    newExpiration?: Date,
    options?: UpdateExpirationOptions,
  ) => Promise<t.ISession>;
  countActiveSessions: (userId: string) => Promise<number>;
  generateRefreshToken: (session: t.ISession, refreshToken?: string) => Promise<string>;
  deleteAllUserSessions: (
    userId: string | { userId: string },
    options?: t.DeleteAllSessionsOptions,
  ) => Promise<{ deletedCount?: number }>;
} {
  let sessionIndexesPromise: Promise<void> | null = null;
  let leafBindingIndexPromise: Promise<void> | null = null;

  function ensureSessionIndexes(): Promise<void> {
    if (!sessionIndexesPromise) {
      sessionIndexesPromise = createIndexesWithRetry(mongoose.models.Session).catch((error) => {
        sessionIndexesPromise = null;
        throw error;
      });
    }
    return sessionIndexesPromise;
  }

  /** Build the unique LEAF binding index only when a verified binding is used. */
  function ensureLeafBindingIndex(): Promise<void> {
    if (!leafBindingIndexPromise) {
      const sessionCollection = mongoose.models.Session.collection;
      const indexModel =
        mongoose.models.SocialLeafSessionBindingIndex ||
        mongoose.model(
          'SocialLeafSessionBindingIndex',
          leafBindingIndexSchema,
          sessionCollection.name,
        );
      leafBindingIndexPromise = createIndexesWithRetry(indexModel).catch((error) => {
        leafBindingIndexPromise = null;
        throw error;
      });
    }
    return leafBindingIndexPromise;
  }

  /** Only call with the exact native session issued by the same trusted login. */
  async function bindLeafNativeSession(input: {
    userId: string;
    sessionId: string;
    leafSessionHash: string;
  }): Promise<boolean> {
    if (
      !/^[a-f\d]{24}$/i.test(input.userId) ||
      !/^[a-f\d]{24}$/i.test(input.sessionId) ||
      !/^[a-f\d]{64}$/.test(input.leafSessionHash)
    ) {
      throw new SessionError('Invalid binding identity', 'INVALID_SESSION_BINDING');
    }
    await ensureSessionIndexes();
    await ensureLeafBindingIndex();
    try {
      const result = await mongoose.models.Session.updateOne(
        {
          _id: input.sessionId,
          user: input.userId,
          expiration: { $gt: new Date() },
          $or: [
            { leafSessionHash: { $exists: false } },
            { leafSessionHash: input.leafSessionHash },
          ],
        },
        { $set: { leafSessionHash: input.leafSessionHash } },
        { writeConcern: { w: 'majority', j: true } },
      ).exec();
      return result.matchedCount === 1;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        return false;
      }
      throw error;
    }
  }

  /** Recheck the exact native session on each access; caller must separately check ban state. */
  async function hasBoundLeafNativeSession(input: {
    userId: string;
    leafSessionHash: string;
  }): Promise<boolean> {
    if (!/^[a-f\d]{24}$/i.test(input.userId) || !/^[a-f\d]{64}$/.test(input.leafSessionHash)) {
      throw new SessionError('Invalid binding identity', 'INVALID_SESSION_BINDING');
    }
    await ensureSessionIndexes();
    await ensureLeafBindingIndex();
    const found = await mongoose.models.Session.exists({
      user: input.userId,
      leafSessionHash: input.leafSessionHash,
      expiration: { $gt: new Date() },
    });
    return found !== null;
  }

  /**
   * Creates a new session for a user
   */
  async function createSession(
    userId: string,
    options: t.CreateSessionOptions = {},
  ): Promise<t.SessionResult> {
    if (!userId) {
      throw new SessionError('User ID is required', 'INVALID_USER_ID');
    }
    if (options.leafSessionHash !== undefined && !/^[a-f\d]{64}$/.test(options.leafSessionHash)) {
      throw new SessionError('Invalid LEAF session binding', 'INVALID_SESSION_BINDING');
    }

    const expiresIn = options.expiresIn ?? DEFAULT_REFRESH_TOKEN_EXPIRY;
    try {
      await ensureSessionIndexes();
      if (options.leafSessionHash) {
        await ensureLeafBindingIndex();
      }
      const Session = mongoose.models.Session;
      const currentSession = new Session({
        user: userId,
        expiration: options.expiration || new Date(Date.now() + expiresIn),
        ...(options.leafSessionHash ? { leafSessionHash: options.leafSessionHash } : {}),
      });
      const refreshToken = await generateRefreshToken(currentSession);

      return { session: currentSession, refreshToken };
    } catch (error) {
      if (error instanceof SessionError && error.code === 'LEAF_SESSION_BINDING_CONFLICT') {
        throw error;
      }
      if (
        options.leafSessionHash &&
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 11000
      ) {
        logger.warn('[createSession] LEAF native session binding conflict', {
          code: 'LEAF_SESSION_BINDING_CONFLICT',
        });
        throw new SessionError(
          'LEAF session is already bound to an active native session',
          'LEAF_SESSION_BINDING_CONFLICT',
        );
      }
      logger.error('[createSession] Error creating session:', error);
      throw new SessionError('Failed to create session', 'CREATE_SESSION_FAILED');
    }
  }

  /** Stores an externally issued refresh token so logout and administrative revocation apply. */
  async function upsertSession(
    userId: string,
    refreshToken: string,
    options: t.UpsertSessionOptions,
  ): Promise<t.ISession> {
    if (!userId || !refreshToken || !options.expiration) {
      throw new SessionError('User, refresh token, and expiration are required', 'INVALID_SESSION');
    }

    try {
      await ensureSessionIndexes();
      const Session = mongoose.models.Session;
      const refreshTokenHash = await hashToken(refreshToken);
      const update: Record<string, unknown> = {
        user: userId,
        refreshTokenHash,
        expiration: options.expiration,
      };
      if (options.tenantId) {
        update.tenantId = options.tenantId;
      }
      const session = await Session.findOneAndUpdate(
        { user: userId, refreshTokenHash },
        { $set: update },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).exec();
      if (!session) {
        throw new SessionError('Stored session was not returned', 'SESSION_NOT_FOUND');
      }
      return session as t.ISession;
    } catch (error) {
      logger.error('[upsertSession] Error storing session:', error);
      throw new SessionError('Failed to store session', 'UPSERT_SESSION_FAILED');
    }
  }

  /**
   * Finds a session by various parameters
   */
  async function findSession(
    params: t.SessionSearchParams,
    options: t.SessionQueryOptions = { lean: true },
  ): Promise<t.ISession | null> {
    try {
      const Session = mongoose.models.Session;
      const query: Record<string, unknown> = {};

      if (!params.refreshToken && !params.userId && !params.sessionId) {
        throw new SessionError(
          'At least one search parameter is required',
          'INVALID_SEARCH_PARAMS',
        );
      }

      if (params.refreshToken) {
        const tokenHash = await hashToken(params.refreshToken);
        query.refreshTokenHash = tokenHash;
      }

      if (params.userId) {
        query.user = params.userId;
      }

      if (params.sessionId) {
        const sessionId =
          typeof params.sessionId === 'object' &&
          params.sessionId !== null &&
          'sessionId' in params.sessionId
            ? (params.sessionId as { sessionId: string }).sessionId
            : (params.sessionId as string);
        if (!mongoose.Types.ObjectId.isValid(sessionId)) {
          throw new SessionError('Invalid session ID format', 'INVALID_SESSION_ID');
        }
        query._id = sessionId;
      }

      // Add expiration check to only return valid sessions
      query.expiration = { $gt: new Date() };

      const sessionQuery = Session.findOne(query);

      if (options.lean) {
        return (await sessionQuery.lean()) as t.ISession | null;
      }

      return await sessionQuery.exec();
    } catch (error) {
      logger.error('[findSession] Error finding session:', error);
      throw new SessionError('Failed to find session', 'FIND_SESSION_FAILED');
    }
  }

  /** Extends a session's expiry without changing its identity or refresh-token hash. */
  async function updateExpiration(
    session: t.ISession | string,
    newExpiration?: Date,
    options: UpdateExpirationOptions = {},
  ): Promise<t.ISession> {
    const expiresIn = options.expiresIn ?? DEFAULT_REFRESH_TOKEN_EXPIRY;

    try {
      const Session = mongoose.models.Session;
      const sessionDoc = typeof session === 'string' ? await Session.findById(session) : session;
      if (!sessionDoc) {
        throw new SessionError('Session not found', 'SESSION_NOT_FOUND');
      }
      sessionDoc.expiration = newExpiration || new Date(Date.now() + expiresIn);
      return await sessionDoc.save();
    } catch (error) {
      logger.error('[updateExpiration] Error updating session:', error);
      if (error instanceof SessionError && error.code === 'SESSION_NOT_FOUND') {
        throw error;
      }
      throw new SessionError('Failed to update session expiration', 'UPDATE_EXPIRATION_FAILED');
    }
  }

  /**
   * Deletes a session by refresh token or session ID
   */
  async function deleteSession(params: t.DeleteSessionParams): Promise<{ deletedCount?: number }> {
    try {
      const Session = mongoose.models.Session;
      if (!params.refreshToken && !params.sessionId) {
        throw new SessionError(
          'Either refreshToken or sessionId is required',
          'INVALID_DELETE_PARAMS',
        );
      }

      const query: Record<string, unknown> = {};

      if (params.refreshToken) {
        query.refreshTokenHash = await hashToken(params.refreshToken);
      }

      if (params.sessionId) {
        query._id = params.sessionId;
      }

      const result = await Session.deleteOne(query);

      if (result.deletedCount === 0) {
        logger.warn('[deleteSession] No session found to delete');
      }

      return result;
    } catch (error) {
      logger.error('[deleteSession] Error deleting session:', error);
      throw new SessionError('Failed to delete session', 'DELETE_SESSION_FAILED');
    }
  }

  /**
   * Deletes all sessions for a user
   */
  async function deleteAllUserSessions(
    userId: string | { userId: string },
    options: t.DeleteAllSessionsOptions = {},
  ): Promise<{ deletedCount?: number }> {
    try {
      const Session = mongoose.models.Session;
      if (!userId) {
        throw new SessionError('User ID is required', 'INVALID_USER_ID');
      }

      const userIdString =
        typeof userId === 'object' && userId !== null ? userId.userId : (userId as string);

      if (!mongoose.Types.ObjectId.isValid(userIdString)) {
        throw new SessionError('Invalid user ID format', 'INVALID_USER_ID_FORMAT');
      }

      const query: Record<string, unknown> = { user: userIdString };

      if (options.excludeCurrentSession && options.currentSessionId) {
        query._id = { $ne: options.currentSessionId };
      }

      const result = await Session.deleteMany(query);

      if (result.deletedCount && result.deletedCount > 0) {
        logger.debug(
          `[deleteAllUserSessions] Deleted ${result.deletedCount} sessions for user ${userIdString}.`,
        );
      }

      return result;
    } catch (error) {
      logger.error('[deleteAllUserSessions] Error deleting user sessions:', error);
      throw new SessionError('Failed to delete user sessions', 'DELETE_ALL_SESSIONS_FAILED');
    }
  }

  /**
   * Creates a token for a new session; existing sessions reuse only their current,
   * hash-matched token so overlapping responses cannot invalidate each other's cookie.
   */
  async function generateRefreshToken(
    session: t.ISession,
    currentRefreshToken?: string,
  ): Promise<string> {
    if (!session || !session.user) {
      throw new SessionError('Invalid session object', 'INVALID_SESSION');
    }

    try {
      if (!session.isNew) {
        if (!currentRefreshToken) {
          throw new SessionError('Current refresh token is required', 'INVALID_REFRESH_TOKEN');
        }
        const current = await findSession({
          sessionId: String(session._id),
          userId: String(session.user),
          refreshToken: currentRefreshToken,
        });
        if (!current) {
          throw new SessionError('Session is no longer valid', 'INVALID_SESSION');
        }
        return currentRefreshToken;
      }

      const expiresIn = session.expiration
        ? session.expiration.getTime()
        : Date.now() + DEFAULT_REFRESH_TOKEN_EXPIRY;

      if (!session.expiration) {
        session.expiration = new Date(expiresIn);
      }

      const refreshToken = await signPayload({
        payload: {
          id: session.user,
          sessionId: session._id,
          /** `iat` is whole seconds, too coarse to order this token against a password reset that
           * lands in the same second. `isTokenRetired` reads this claim to settle that exactly. */
          issuedAtMs: Date.now(),
        },
        secret: process.env.JWT_REFRESH_SECRET!,
        expirationTime: Math.floor((expiresIn - Date.now()) / 1000),
      });

      session.refreshTokenHash = await hashToken(refreshToken);
      await session.save();

      return refreshToken;
    } catch (error) {
      if (
        session.leafSessionHash &&
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 11000
      ) {
        logger.warn('[generateRefreshToken] LEAF native session binding conflict', {
          code: 'LEAF_SESSION_BINDING_CONFLICT',
        });
        throw new SessionError(
          'LEAF session is already bound to an active native session',
          'LEAF_SESSION_BINDING_CONFLICT',
        );
      }
      logger.error('[generateRefreshToken] Error generating refresh token:', error);
      throw new SessionError('Failed to generate refresh token', 'GENERATE_TOKEN_FAILED');
    }
  }

  /** Counts unexpired sessions for a user. */
  async function countActiveSessions(userId: string): Promise<number> {
    try {
      if (!userId) {
        throw new SessionError('User ID is required', 'INVALID_USER_ID');
      }
      return await mongoose.models.Session.countDocuments({
        user: userId,
        expiration: { $gt: new Date() },
      });
    } catch (error) {
      logger.error('[countActiveSessions] Error counting active sessions:', error);
      throw new SessionError('Failed to count active sessions', 'COUNT_SESSIONS_FAILED');
    }
  }

  return {
    findSession,
    bindLeafNativeSession,
    hasBoundLeafNativeSession,
    SessionError,
    deleteSession,
    createSession,
    upsertSession,
    ensureSessionIndexes,
    updateExpiration,
    countActiveSessions,
    generateRefreshToken,
    deleteAllUserSessions,
  };
}

export type SessionMethods = ReturnType<typeof createSessionMethods>;
