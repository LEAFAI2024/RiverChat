import { z } from 'zod';
import express from 'express';
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { ErrorRequestHandler, Router } from 'express';

const path = '/api/auth/leaf/email/private/drafts/redeem';
const bodySchema = z
  .strictObject({
    grant: z.string().regex(/^[A-Za-z0-9_-]{44,2048}$/),
    mimeHash: z.string().regex(/^[a-f0-9]{64}$/),
    sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
    operation: z.enum(['create', 'update']),
    previous: z
      .strictObject({
        uid: z.number().int().min(1).max(0xffffffff),
        uidValidity: z.number().int().min(1).max(0xffffffff),
      })
      .optional(),
  })
  .refine(({ operation, previous }) => (operation === 'create' ? !previous : !!previous));

/** Mount at the exact path above; this router accepts only authenticated server-to-server calls. */
export function createPrivateDraftBridge(deps: {
  bridgeKey: Buffer;
  maxBodyBytes: number;
  consume: (
    grant: string,
    hashes: {
      mimeHash: string;
      sessionHash: string;
      operation: 'create' | 'update';
      previous?: { uid: number; uidValidity: number };
    },
  ) => Promise<boolean>;
}): Router {
  if (
    !Buffer.isBuffer(deps.bridgeKey) ||
    deps.bridgeKey.length !== 32 ||
    !Number.isSafeInteger(deps.maxBodyBytes) ||
    deps.maxBodyBytes < 1
  ) {
    throw new Error('EMAIL_DRAFT_BRIDGE_CONFIGURATION_INVALID');
  }
  const key = Buffer.from(
    hkdfSync('sha256', deps.bridgeKey, '', 'leaf-email-draft-bridge-v1/hmac', 32),
  );
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  router.post('/', express.json({ limit: deps.maxBodyBytes }), async (req, res) => {
    const body = bodySchema.safeParse(req.body);
    const timestamp = req.get('X-Roundcube-Bridge-Timestamp');
    const supplied = req.get('X-Roundcube-Bridge-Signature');
    if (
      !body.success ||
      typeof timestamp !== 'string' ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 30 ||
      typeof supplied !== 'string' ||
      !/^[a-f0-9]{64}$/.test(supplied)
    ) {
      res.status(403).json({ code: 'EMAIL_DRAFT_BRIDGE_DENIED' });
      return;
    }
    const { grant, mimeHash, sessionHash, operation, previous } = body.data;
    const previousBinding = previous ? `${previous.uid}:${previous.uidValidity}` : '-';
    const expected = createHmac('sha256', key)
      .update(
        `POST\n${path}\n${timestamp}\n${grant}\n${mimeHash}\n${sessionHash}\n${operation}\n${previousBinding}`,
      )
      .digest();
    if (!timingSafeEqual(Buffer.from(supplied, 'hex'), expected)) {
      res.status(403).json({ code: 'EMAIL_DRAFT_BRIDGE_DENIED' });
      return;
    }
    try {
      if (
        !(await deps.consume(grant, {
          mimeHash,
          sessionHash,
          operation,
          ...(previous && { previous }),
        }))
      ) {
        res.status(403).json({ code: 'EMAIL_DRAFT_BRIDGE_DENIED' });
        return;
      }
      res.status(204).end();
    } catch {
      res.status(503).json({ code: 'EMAIL_DRAFT_BRIDGE_UNAVAILABLE' });
    }
  });
  const parserError: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.status(400).json({ code: 'EMAIL_DRAFT_BRIDGE_DENIED' });
  };
  router.use(parserError);
  return router;
}
