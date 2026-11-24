import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import type { Request } from 'express';

export type NativeBindingFailureCode =
  | 'NATIVE_REFRESH_COOKIE_MISSING'
  | 'NATIVE_REFRESH_TOKEN_INVALID'
  | 'NATIVE_REFRESH_TOKEN_OWNER_MISMATCH'
  | 'NATIVE_REFRESH_SESSION_ID_INVALID'
  | 'NATIVE_REFRESH_SESSION_NOT_FOUND'
  | 'NATIVE_LEAF_SESSION_BINDING_MISSING'
  | 'NATIVE_LEAF_SESSION_HASH_MISMATCH';

export type NativeBindingAssessment =
  { valid: true } | { valid: false; reason: NativeBindingFailureCode };

/** Verify the exact refresh credential presented by this browser, without logging it. */
export function createNativeBindingAssessor(options: {
  getSecret: () => string | undefined;
  findSession: (input: {
    userId: string;
    sessionId: string;
    refreshToken: string;
  }) => Promise<{ leafSessionHash?: string } | null>;
}) {
  return async (
    request: Pick<Request, 'cookies'>,
    userId: string,
    leafSessionId: string,
  ): Promise<NativeBindingAssessment> => {
    const token: unknown = request.cookies?.refreshToken;
    if (typeof token !== 'string' || !token)
      return { valid: false, reason: 'NATIVE_REFRESH_COOKIE_MISSING' };
    const secret = options.getSecret();
    if (!secret) throw new Error('NATIVE_REFRESH_SECRET_UNAVAILABLE');
    let payload: jwt.JwtPayload | string;
    try {
      payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError)
        return { valid: false, reason: 'NATIVE_REFRESH_TOKEN_INVALID' };
      throw error;
    }
    if (
      !payload ||
      typeof payload !== 'object' ||
      typeof payload.sessionId !== 'string' ||
      !/^[a-f\d]{24}$/i.test(payload.sessionId)
    )
      return { valid: false, reason: 'NATIVE_REFRESH_SESSION_ID_INVALID' };
    if (payload.id !== userId)
      return { valid: false, reason: 'NATIVE_REFRESH_TOKEN_OWNER_MISMATCH' };
    const session = await options.findSession({
      userId,
      sessionId: payload.sessionId,
      refreshToken: token,
    });
    if (!session) return { valid: false, reason: 'NATIVE_REFRESH_SESSION_NOT_FOUND' };
    if (session.leafSessionHash == null) {
      return { valid: false, reason: 'NATIVE_LEAF_SESSION_BINDING_MISSING' };
    }
    if (
      session.leafSessionHash !== createHash('sha256').update(leafSessionId, 'utf8').digest('hex')
    ) {
      return { valid: false, reason: 'NATIVE_LEAF_SESSION_HASH_MISMATCH' };
    }
    return { valid: true };
  };
}

export function createNativeBindingVerifier(
  options: Parameters<typeof createNativeBindingAssessor>[0],
) {
  const assess = createNativeBindingAssessor(options);
  return async (
    request: Pick<Request, 'cookies'>,
    userId: string,
    leafSessionId: string,
  ): Promise<boolean> => (await assess(request, userId, leafSessionId)).valid;
}
