import type { Request, RequestHandler, Response } from 'express';

/** Admission to owner checks only: cleanup never authorizes generation or capture. */
export function isLeafOwnerCleanupRequest(req: Pick<Request, 'method' | 'originalUrl'>): boolean {
  if (req.method !== 'POST' || typeof req.originalUrl !== 'string') return false;
  const pathname = req.originalUrl.split('?')[0];
  return pathname === '/api/agents/chat/abort' || pathname === '/api/agents/chat/steer/cancel';
}

export const isDisabledLeafPrincipal = (
  user: object | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean =>
  env.LEAF_LOGIN_ENABLED !== 'true' &&
  user != null &&
  'provider' in user &&
  user.provider === 'leaf';

export function allowLeafGeneration(
  req: Request,
  res: Response,
  protocol?: number,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isDisabledLeafPrincipal(req.user, env)) return true;
  if (protocol != null) res.setHeader('X-LibreChat-Generation-Protocol', String(protocol));
  res.status(403).json({
    success: false,
    code: 'LEAF_LOGIN_DISABLED',
    error_code: 'LEAF_LOGIN_DISABLED',
    write_allowed: false,
    ...(protocol != null && { generationProtocolVersion: protocol }),
  });
  return false;
}

export const rejectDisabledLeafGeneration: RequestHandler = (req, res, next) => {
  if (isLeafOwnerCleanupRequest(req)) {
    next();
    return;
  }
  if (allowLeafGeneration(req, res)) next();
};

/** Only the authenticated principal decides whether a transport is outside LEAF support. */
export const rejectUnsupportedLeafGeneration: RequestHandler = (req, res, next) => {
  if (!req.user || !('provider' in req.user) || req.user.provider !== 'leaf') {
    next();
    return;
  }
  res.status(403).json({
    success: false,
    error_code: 'LEAF_GENERATION_UNSUPPORTED',
    write_allowed: false,
  });
};
