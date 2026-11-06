import { z } from 'zod';
import express from 'express';
import { createCipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Router } from 'express';
import type { PrivateEmailActor } from './private';
import { FoundationError } from '../foundation/types';

const mailboxRequest = z.object({ mailboxId: z.string().regex(/^[a-f0-9]{24}$/) }).strict();
const redeemRequest = z
  .object({ ticket: z.string().regex(/^[a-f0-9]{24}\.[A-Za-z0-9_-]{43}$/) })
  .strict();
const redeemPath = '/api/auth/leaf/email/private/session-tickets/redeem';
const bridgeStatusPath = `${redeemPath}/bridge-status`;

function deriveBridgeKey(bridgeKey: Buffer, purpose: 'hmac' | 'encryption'): Buffer {
  return Buffer.from(
    hkdfSync('sha256', bridgeKey, '', `leaf-email-roundcube-bridge-v1/${purpose}`, 32),
  );
}

function signature(key: Buffer, message: string): Buffer {
  return createHmac('sha256', key).update(message).digest();
}

function hasValidSignature(supplied: unknown, expected: Buffer): supplied is string {
  return (
    typeof supplied === 'string' &&
    /^[a-f0-9]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(supplied, 'hex'), expected)
  );
}

type SignInCredential = {
  emailAddress: string;
  username: string;
  password: string;
  storageHost: string;
  storagePort: number;
  storageSecurity: 'ssl' | 'imaps' | 'tls';
};

type Dependencies = {
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
  resolveActor: (request: Request) => Promise<PrivateEmailActor>;
  isSessionValid: (actor: PrivateEmailActor) => Promise<boolean>;
  canReadEmail: (actor: PrivateEmailActor) => Promise<boolean>;
  issueTicket: (actor: PrivateEmailActor, mailboxId: string) => Promise<{ ticket: string }>;
  redeemTicket: (ticket: string) => Promise<SignInCredential | null>;
  maxBodyBytes: number;
};

function noStore(_req: Request, res: express.Response, next: express.NextFunction) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
}

/** Authenticated RiverChat path that mints short-lived tickets for a user's own mailbox. */
export function createPrivateEmailSignInRouter(deps: Dependencies): Router {
  if (!Number.isSafeInteger(deps.maxBodyBytes) || deps.maxBodyBytes < 1) {
    throw new Error('EMAIL_SIGN_IN_CONFIGURATION_INVALID');
  }
  const router = express.Router();
  router.use(noStore);
  router.post(
    '/',
    deps.requireAuth,
    deps.requireCsrf,
    express.json({ limit: deps.maxBodyBytes }),
    async (req, res) => {
      const body = mailboxRequest.safeParse(req.body);
      if (!body.success) {
        res.status(400).json({ code: 'EMAIL_SIGN_IN_REQUEST_INVALID' });
        return;
      }
      try {
        const actor = await deps.resolveActor(req);
        if (
          actor.surface !== 'human' ||
          actor.projectId !== null ||
          !(await deps.isSessionValid(actor)) ||
          !(await deps.canReadEmail(actor))
        ) {
          res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
          return;
        }
        const issued = await deps.issueTicket(actor, body.data.mailboxId);
        if (!issued || !/^[a-f0-9]{24}\.[A-Za-z0-9_-]{43}$/.test(issued.ticket)) {
          res.status(503).json({ code: 'EMAIL_SIGN_IN_UNAVAILABLE' });
          return;
        }
        res.status(201).json({ ticket: issued.ticket, expiresInSeconds: 60 });
      } catch (error) {
        if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
          res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
          return;
        }
        res.status(503).json({ code: 'EMAIL_SIGN_IN_UNAVAILABLE' });
      }
    },
  );
  return router;
}

/** Ticket-only Roundcube server-to-server exchange; the password never returns to the browser. */
export function createPrivateEmailSignInRedeemRouter(
  deps: Pick<Dependencies, 'redeemTicket' | 'maxBodyBytes'> & { bridgeKey: Buffer },
): Router {
  if (!Number.isSafeInteger(deps.maxBodyBytes) || deps.maxBodyBytes < 1) {
    throw new Error('EMAIL_SIGN_IN_CONFIGURATION_INVALID');
  }
  const router = express.Router();
  router.use(noStore);
  router.get('/bridge-status', (req, res) => {
    const challenge = req.query.challenge;
    const timestamp = req.get('X-Roundcube-Bridge-Timestamp');
    if (
      typeof challenge !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
      typeof timestamp !== 'string' ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 30
    ) {
      res.status(403).json({ code: 'EMAIL_SIGN_IN_BRIDGE_UNAUTHORIZED' });
      return;
    }
    const hmacKey = deriveBridgeKey(deps.bridgeKey, 'hmac');
    const requestSignature = signature(
      hmacKey,
      `GET\n${bridgeStatusPath}\n${timestamp}\n${challenge}`,
    );
    if (!hasValidSignature(req.get('X-Roundcube-Bridge-Signature'), requestSignature)) {
      res.status(403).json({ code: 'EMAIL_SIGN_IN_BRIDGE_UNAUTHORIZED' });
      return;
    }
    res.status(200).json({
      ready: true,
      version: 1,
      challenge,
      signature: signature(hmacKey, `GET\n${bridgeStatusPath}\n${challenge}\nready`).toString(
        'hex',
      ),
    });
  });
  router.post('/', express.json({ limit: deps.maxBodyBytes }), async (req, res) => {
    const body = redeemRequest.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ code: 'EMAIL_SIGN_IN_TICKET_INVALID' });
      return;
    }
    const timestamp = req.get('X-Roundcube-Bridge-Timestamp');
    if (
      typeof timestamp !== 'string' ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 30
    ) {
      res.status(403).json({ code: 'EMAIL_SIGN_IN_BRIDGE_UNAUTHORIZED' });
      return;
    }
    const suppliedSignature = req.get('X-Roundcube-Bridge-Signature');
    const message = `POST\n${redeemPath}\n${timestamp}\n${body.data.ticket}`;
    if (
      !hasValidSignature(
        suppliedSignature,
        signature(deriveBridgeKey(deps.bridgeKey, 'hmac'), message),
      )
    ) {
      res.status(403).json({ code: 'EMAIL_SIGN_IN_BRIDGE_UNAUTHORIZED' });
      return;
    }
    try {
      const credential = await deps.redeemTicket(body.data.ticket);
      if (!credential) {
        res.status(401).json({ code: 'EMAIL_SIGN_IN_TICKET_INVALID' });
        return;
      }
      const iv = randomBytes(12);
      const cipher = createCipheriv(
        'aes-256-gcm',
        deriveBridgeKey(deps.bridgeKey, 'encryption'),
        iv,
      );
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(credential), 'utf8'),
        cipher.final(),
      ]);
      res.status(200).json({
        version: 1,
        iv: iv.toString('base64url'),
        tag: cipher.getAuthTag().toString('base64url'),
        ciphertext: ciphertext.toString('base64url'),
      });
    } catch {
      res.status(503).json({ code: 'EMAIL_SIGN_IN_UNAVAILABLE' });
    }
  });
  return router;
}
