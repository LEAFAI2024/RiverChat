import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import type { Request } from 'express';

/** Verify the exact refresh credential presented by this browser, without logging it. */
export function createNativeBindingVerifier(options: {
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
  ): Promise<boolean> => {
    const token: unknown = request.cookies?.refreshToken;
    if (typeof token !== 'string' || !token) return false;
    const secret = options.getSecret();
    if (!secret) throw new Error('NATIVE_REFRESH_SECRET_UNAVAILABLE');
    let payload: jwt.JwtPayload | string;
    try {
      payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) return false;
      throw error;
    }
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.id !== userId ||
      typeof payload.sessionId !== 'string' ||
      !/^[a-f\d]{24}$/i.test(payload.sessionId)
    )
      return false;
    const session = await options.findSession({
      userId,
      sessionId: payload.sessionId,
      refreshToken: token,
    });
    return (
      session?.leafSessionHash === createHash('sha256').update(leafSessionId, 'utf8').digest('hex')
    );
  };
}
