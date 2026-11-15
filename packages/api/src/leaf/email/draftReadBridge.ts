import { z } from 'zod';
import express from 'express';
import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { ErrorRequestHandler, Router } from 'express';

const path = '/api/auth/leaf/email/private/drafts/read/redeem';
const bodySchema = z.strictObject({
  grant: z.string().regex(/^[A-Za-z0-9_-]{43,6144}$/),
  sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
  identity: z.strictObject({
    mailboxId: z
      .string()
      .min(1)
      .max(256)
      .refine((v) => Buffer.byteLength(v, 'utf8') <= 256),
    mailboxRevision: z.number().int().positive().safe(),
    folder: z
      .string()
      .min(1)
      .max(1024)
      .refine((v) => Buffer.byteLength(v, 'utf8') <= 1024),
    uid: z.number().int().min(1).max(0xffffffff),
    uidValidity: z.number().int().min(1).max(0xffffffff),
  }),
});
type Body = {
  grant: string;
  sessionHash: string;
  identity: {
    mailboxId: string;
    mailboxRevision: number;
    folder: string;
    uid: number;
    uidValidity: number;
  };
};

/** Mount only on the server-to-server route, not on a browser-facing endpoint. */
export function createPrivateDraftReadBridge(deps: {
  bridgeKey: Buffer;
  maxBodyBytes: number;
  consume: (body: Body) => Promise<boolean>;
}): Router {
  if (
    !Buffer.isBuffer(deps.bridgeKey) ||
    deps.bridgeKey.length !== 32 ||
    !Number.isSafeInteger(deps.maxBodyBytes) ||
    deps.maxBodyBytes < 16384
  ) {
    throw new Error('EMAIL_DRAFT_READ_BRIDGE_CONFIGURATION_INVALID');
  }
  const key = Buffer.from(
    hkdfSync('sha256', deps.bridgeKey, '', 'leaf-email-draft-read-bridge-v1/hmac', 32),
  );
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  router.post(
    '/',
    express.raw({ type: 'application/json', limit: deps.maxBodyBytes }),
    async (req, res) => {
      const timestamp = req.get('X-Roundcube-Bridge-Timestamp');
      const supplied = req.get('X-Roundcube-Bridge-Signature');
      if (
        !Buffer.isBuffer(req.body) ||
        typeof timestamp !== 'string' ||
        !/^\d{10}$/.test(timestamp) ||
        Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 30 ||
        typeof supplied !== 'string' ||
        !/^[a-f0-9]{64}$/.test(supplied)
      ) {
        res.status(403).json({ code: 'EMAIL_DRAFT_READ_BRIDGE_DENIED' });
        return;
      }
      const bodyHash = createHash('sha256').update(req.body).digest('hex');
      const expected = createHmac('sha256', key)
        .update(`POST\n${path}\n${timestamp}\n${bodyHash}`)
        .digest();
      if (!timingSafeEqual(Buffer.from(supplied, 'hex'), expected)) {
        res.status(403).json({ code: 'EMAIL_DRAFT_READ_BRIDGE_DENIED' });
        return;
      }
      let parsed: ReturnType<typeof bodySchema.safeParse>;
      try {
        parsed = bodySchema.safeParse(JSON.parse(req.body.toString('utf8')));
      } catch {
        res.status(400).json({ code: 'EMAIL_DRAFT_READ_BRIDGE_DENIED' });
        return;
      }
      if (!parsed.success) {
        res.status(403).json({ code: 'EMAIL_DRAFT_READ_BRIDGE_DENIED' });
        return;
      }
      try {
        if ((await deps.consume(parsed.data)) !== true) {
          res.status(403).json({ code: 'EMAIL_DRAFT_READ_BRIDGE_DENIED' });
          return;
        }
        res.status(204).end();
      } catch {
        res.status(503).json({ code: 'EMAIL_DRAFT_READ_BRIDGE_UNAVAILABLE' });
      }
    },
  );
  const parserError: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.status(400).json({ code: 'EMAIL_DRAFT_READ_BRIDGE_DENIED' });
  };
  router.use(parserError);
  return router;
}
