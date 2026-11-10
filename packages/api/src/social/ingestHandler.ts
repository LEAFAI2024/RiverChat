import type { Request, Response } from 'express';

type SocialRequest = Request & { user?: { id: string } };

/** Mount only after the host's authentication, ban and tenant-context middleware. */
export function createSocialV2IngestHandler(input: {
  verifySession: (req: SocialRequest, authenticatedUserId: string) => Promise<boolean>;
  /** Bind the current native session from req before resolving authority or issuing a Hub token. */
  ingest: (
    req: SocialRequest,
    authenticatedUserId: string,
    pointer: unknown,
  ) => Promise<'created' | 'existing'>;
  logFailure: (code: string) => void;
}) {
  if (typeof input.verifySession !== 'function')
    throw new Error('SOCIAL_SESSION_VERIFIER_REQUIRED');
  return async (req: SocialRequest, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const userId = req.user?.id;
    if (typeof userId !== 'string' || !userId || userId.trim() !== userId) {
      res.status(401).json({ code: 'SOCIAL_AUTH_REQUIRED' });
      return;
    }
    const body: unknown = req.body;
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(body, 'pointer')
    ) {
      res.status(400).json({ code: 'SOCIAL_INVALID_REQUEST' });
      return;
    }
    try {
      if ((await input.verifySession(req, userId)) !== true) {
        res.status(401).json({ code: 'SOCIAL_SESSION_INVALID' });
        return;
      }
      const result = await input.ingest(req, userId, (body as { pointer: unknown }).pointer);
      if (result !== 'created' && result !== 'existing') throw new Error('INVALID_INGEST_RESULT');
      res.status(200).json({ status: result });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'INVALID_HUB_V2_POINTER') {
        res.status(400).json({ code: 'SOCIAL_INVALID_REQUEST' });
        return;
      }
      if (
        code === 'SOCIAL_RECIPIENT_UNAUTHORIZED' ||
        code === 'HUB_V2_RECIPIENT_SCOPE_MISMATCH' ||
        code === 'SOCIAL_INBOX_FORBIDDEN'
      ) {
        res.status(403).json({ code: 'SOCIAL_ACCESS_DENIED' });
        return;
      }
      if (code === 'SOCIAL_INBOX_CONFLICT') {
        res.status(409).json({ code: 'SOCIAL_INBOX_CONFLICT' });
        return;
      }
      input.logFailure('[Social] v2 ingest unavailable');
      res.status(503).json({ code: 'SOCIAL_INGEST_UNAVAILABLE' });
    }
  };
}
