import type { RequestHandler } from 'express';

/** Preserve the signed request bytes for the route-local parser. */
export function excludeDraftReadBodyParser(parser: RequestHandler): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'POST' && req.path === '/api/auth/leaf/email/private/drafts/read/redeem') {
      next();
      return;
    }
    parser(req, res, next);
  };
}
