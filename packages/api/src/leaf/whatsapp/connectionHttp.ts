import { z } from 'zod';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import type { WhatsAppConnections } from './connection';
import type { WhatsAppOwner } from './types';
import { connectionCreateSchema } from './connectionRegistry';
import { FoundationError } from '../foundation/types';

export interface WhatsAppConnectionHttpOptions {
  connections: WhatsAppConnections;
  allowPersonalAccountCreation: boolean;
  publicOrigin: string;
  requireAuth: RequestHandler;
  context: (request: Request, client?: PoolClient) => Promise<WhatsAppOwner>;
  authorizeWrite: (request: Request, owner: WhatsAppOwner, client: PoolClient) => Promise<void>;
  isCompanyAccount?: (owner: WhatsAppOwner, accountId: string) => Promise<boolean>;
  isPrivateAccount?: (owner: WhatsAppOwner, accountId: string) => Promise<boolean>;
  canPairCompanyAccount?: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<boolean>;
  canPairPrivateAccount?: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<boolean>;
  reportFailure: (code: string) => void;
}

function statusFor(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (code === 'WHATSAPP_PERSONAL_ACCOUNT_CREATION_DISABLED') return 403;
  if (code === 'WHATSAPP_COMPANY_POLICY_ADMIN_ONLY') return 403;
  if (code === 'WHATSAPP_COMPANY_PAIRING_DENIED') return 403;
  if (code === 'WHATSAPP_ACCOUNT_NOT_FOUND') return 404;
  if (code === 'WHATSAPP_CONNECTION_RUNNING') return 409;
  if (code === 'WHATSAPP_CONNECTION_AUTH_REQUIRED') return 409;
  if (code === 'WHATSAPP_CONNECTION_PAIRING_NOT_CANCELLABLE') return 409;
  if (
    code === 'WHATSAPP_CONNECTION_INPUT_INVALID' ||
    code === 'WHATSAPP_CONNECTION_CONSENT_REQUIRED'
  )
    return 400;
  return 503;
}

export function createWhatsAppConnectionRouter(options: WhatsAppConnectionHttpOptions): Router {
  const router = Router();
  router.use(options.requireAuth);
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({ success: false, error_code: 'ORIGIN_REJECTED', write_allowed: false });
      return;
    }
    next();
  });
  const handle =
    (run: (req: Request, owner: WhatsAppOwner) => Promise<object>): RequestHandler =>
    async (req, res) => {
      try {
        const owner = await options.context(req);
        const result = await run(req, owner);
        const current = await options.context(req);
        if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
          throw new FoundationError('SESSION_INVALID');
        res.json(result);
      } catch (error) {
        const code = error instanceof FoundationError ? error.code : 'WHATSAPP_CONNECTION_FAILED';
        options.reportFailure(code);
        res
          .status(statusFor(code))
          .json({ success: false, error_code: code, write_allowed: false });
      }
    };
  const authorize = (req: Request, owner: WhatsAppOwner) => async (client: PoolClient) => {
    const current = await options.context(req, client);
    if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
      throw new FoundationError('SESSION_INVALID');
    await options.authorizeWrite(req, owner, client);
  };
  router.post(
    '/connections',
    handle(async (req, owner) => {
      if (!options.allowPersonalAccountCreation)
        throw new FoundationError('WHATSAPP_PERSONAL_ACCOUNT_CREATION_DISABLED');
      const input = connectionCreateSchema.safeParse(req.body);
      if (!input.success) throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      const row = await options.connections.create(owner, input.data, authorize(req, owner));
      return {
        account: {
          id: row.binding.accountId,
          label: row.binding.label,
          timeZone: row.binding.timeZone,
        },
        connection: row.state,
      };
    }),
  );
  router.get(
    '/accounts/:accountId/connection',
    handle(async (req, owner) => {
      const connection = await options.connections.state(owner, req.params.accountId);
      const includeQr = req.query.includeQr === 'true';
      const isCompany = await options.isCompanyAccount?.(owner, req.params.accountId);
      const isPrivate =
        !isCompany && (await options.isPrivateAccount?.(owner, req.params.accountId));
      if (
        connection.qrCode &&
        (!includeQr ||
          (isCompany && !(await options.canPairCompanyAccount?.(owner, req.params.accountId))) ||
          (isPrivate && !(await options.canPairPrivateAccount?.(owner, req.params.accountId))))
      ) {
        return { connection: { ...connection, qrCode: undefined, qrExpiresAt: undefined } };
      }
      return { connection };
    }),
  );
  router.post(
    '/accounts/:accountId/connect',
    handle(async (req, owner) => {
      if (
        !z
          .object({ consent: z.literal(true) })
          .strict()
          .safeParse(req.body).success
      )
        throw new FoundationError('WHATSAPP_CONNECTION_CONSENT_REQUIRED');
      return {
        connection: await options.connections.connect(
          owner,
          req.params.accountId,
          async (client) => {
            await authorize(req, owner)(client);
            if (
              (await options.isCompanyAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairCompanyAccount?.(owner, req.params.accountId, client))
            ) {
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
            }
            if (
              (await options.isPrivateAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairPrivateAccount?.(owner, req.params.accountId, client))
            ) {
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
            }
          },
        ),
      };
    }),
  );
  router.post(
    '/accounts/:accountId/disconnect',
    handle(async (req, owner) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      if (await options.isCompanyAccount?.(owner, req.params.accountId))
        throw new FoundationError('WHATSAPP_COMPANY_POLICY_ADMIN_ONLY');
      return {
        connection: await options.connections.disconnect(
          owner,
          req.params.accountId,
          authorize(req, owner),
        ),
      };
    }),
  );
  router.post(
    '/accounts/:accountId/resume',
    handle(async (req, owner) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      if (!(await options.isPrivateAccount?.(owner, req.params.accountId)))
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        connection: await options.connections.resumePrivateReceiving(
          owner,
          req.params.accountId,
          authorize(req, owner),
        ),
      };
    }),
  );
  router.post(
    '/accounts/:accountId/cancel-pairing',
    handle(async (req, owner) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      return {
        connection: await options.connections.cancelPairingAccount(
          owner,
          req.params.accountId,
          async (client) => {
            await authorize(req, owner)(client);
            if (
              (await options.isCompanyAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairCompanyAccount?.(owner, req.params.accountId, client))
            )
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
            if (
              (await options.isPrivateAccount?.(owner, req.params.accountId)) &&
              !(await options.canPairPrivateAccount?.(owner, req.params.accountId, client))
            )
              throw new FoundationError('WHATSAPP_COMPANY_PAIRING_DENIED');
          },
        ),
      };
    }),
  );
  return router;
}
