import { z } from 'zod';
import { Router } from 'express';
import { readWhatsAppReviewMode, writeWhatsAppReviewMode } from '@librechat/data-schemas';
import type { PoolClient } from 'pg';
import type { WhatsAppSendHttpOptions } from './sendHttp';
import { FoundationError } from '../foundation/types';

export function createWhatsAppReviewRouter(
  options: Pick<
    WhatsAppSendHttpOptions,
    | 'pool'
    | 'publicOrigin'
    | 'requireAuth'
    | 'context'
    | 'authorizeWrite'
    | 'resolveOperation'
    | 'resolveBinding'
    | 'reportFailure'
  >,
): Router {
  const router = Router();
  const path = '/accounts/:accountId/ai-review-mode';
  router.all(path, options.requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'PATCH') {
      res.sendStatus(405);
      return;
    }
    if (req.method === 'PATCH' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({ error_code: 'ORIGIN_REJECTED' });
      return;
    }
    const account = z.string().uuid().safeParse(req.params.accountId);
    const body = z
      .object({ mode: z.enum(['risk_policy', 'manual_review']) })
      .strict()
      .safeParse(req.body);
    if (
      !account.success ||
      (req.method === 'PATCH' && !body.success) ||
      Object.keys(req.query).length
    ) {
      res.status(400).json({ error_code: 'WHATSAPP_REVIEW_INPUT_INVALID' });
      return;
    }
    let client: PoolClient | undefined;
    let began = false;
    let discard = false;
    try {
      client = await options.pool.connect();
      await client.query('BEGIN');
      began = true;
      const owner = await options.context(req, client);
      const operation = options.resolveOperation
        ? await options.resolveOperation(owner, account.data, true, client)
        : { binding: await options.resolveBinding(owner, account.data, client) };
      const access = 'access' in operation ? operation.access : undefined;
      if (
        operation.binding.tenantId !== owner.tenantId ||
        operation.binding.accountId !== account.data ||
        (access
          ? access.actor.tenantId !== owner.tenantId ||
            access.actor.riverUserId !== owner.riverUserId
          : operation.binding.riverUserId !== owner.riverUserId)
      ) {
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      }
      if (access) await access.assertAccount(client);
      const scope = {
        tenantId: owner.tenantId,
        userId: owner.riverUserId,
        accountId: account.data,
      };
      if (req.method === 'PATCH' && body.success) {
        await options.authorizeWrite(req, owner, client);
        await writeWhatsAppReviewMode(client, scope, body.data.mode);
      }
      const mode = await readWhatsAppReviewMode(client, scope);
      await client.query('COMMIT');
      began = false;
      res.json({ mode });
    } catch (error) {
      if (client && began) {
        try {
          await client.query('ROLLBACK');
        } catch {
          discard = true;
          options.reportFailure('WHATSAPP_REVIEW_ROLLBACK_FAILED');
        }
      }
      const code = error instanceof FoundationError ? error.code : 'WHATSAPP_REVIEW_UNAVAILABLE';
      options.reportFailure(code);
      res
        .status(
          code === 'SESSION_INVALID' ? 401 : code === 'WHATSAPP_ACCOUNT_NOT_FOUND' ? 404 : 503,
        )
        .json({ error_code: code });
    } finally {
      client?.release(discard);
    }
  });
  return router;
}
