import { z } from 'zod';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import type { SummaryModel } from './summaryModel';
import type { WhatsAppHttpOptions } from './http';
import { WhatsAppSummaryStore, summaryDateSchema } from './summary';
import { FoundationError } from '../foundation/types';
import { WhatsAppStore } from './store';

export interface WhatsAppSummaryHttpOptions extends Omit<WhatsAppHttpOptions, 'bindings'> {
  resolveBinding: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<WhatsAppBinding>;
  model: () => SummaryModel;
  companySummaries?: {
    list: (
      owner: WhatsAppOwner,
      id: string,
      client: PoolClient,
      cursor?: string,
    ) => Promise<object>;
    settings: (owner: WhatsAppOwner, id: string, client: PoolClient) => Promise<object>;
  };
}

function errorStatus(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (code === 'WHATSAPP_ACCOUNT_NOT_FOUND') return 404;
  if (code === 'WHATSAPP_COMPANY_POLICY_REQUIRED') return 409;
  if (code === 'WHATSAPP_COMPANY_POLICY_ADMIN_ONLY') return 403;
  if (/RUNNING|CONFLICT|CONSENT_CHANGED|SOURCES_CHANGED/.test(code)) return 409;
  if (/MODEL|CREDENTIALS|TIMEOUT/.test(code)) return 503;
  if (/REQUEST_FAILED|UNLOCK_FAILED/.test(code)) return 500;
  return 400;
}

export function createWhatsAppSummaryRouter(options: WhatsAppSummaryHttpOptions): Router {
  const router = Router();
  const store = new WhatsAppSummaryStore(options.pool);
  let bootstrap: Promise<void> | undefined;
  const initialize = () => {
    if (!bootstrap)
      bootstrap = new WhatsAppStore(options.pool)
        .bootstrap()
        .then(() => store.bootstrap())
        .catch((error) => {
          bootstrap = undefined;
          throw error;
        });
    return bootstrap;
  };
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
    (run: (req: Request, owner: WhatsAppOwner, id: string) => Promise<object>): RequestHandler =>
    async (req, res) => {
      try {
        const owner = await options.context(req);
        const parsed = z.string().uuid().safeParse(req.params.accountId);
        if (!parsed.success) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        const binding = await options.resolveBinding(owner, parsed.data);
        if (
          binding.tenantId !== owner.tenantId ||
          binding.riverUserId !== owner.riverUserId ||
          binding.accountId !== parsed.data
        )
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        if (binding.companyLine === true && req.method !== 'GET')
          throw new FoundationError('WHATSAPP_COMPANY_POLICY_ADMIN_ONLY');
        if (binding.companyLine !== true) await initialize();
        const result = await run(req, owner, parsed.data);
        const current = await options.context(req);
        if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
          throw new FoundationError('SESSION_INVALID');
        res.json(result);
      } catch (error) {
        const code =
          error instanceof FoundationError ? error.code : 'WHATSAPP_SUMMARY_REQUEST_FAILED';
        options.reportFailure(code);
        res
          .status(errorStatus(code))
          .json({ success: false, error_code: code, write_allowed: false });
      }
    };
  const fence =
    (req: Request, owner: WhatsAppOwner, id: string, write: boolean) =>
    async (client: PoolClient) => {
      const current = await options.context(req, client);
      if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
        throw new FoundationError('SESSION_INVALID');
      const binding = await options.resolveBinding(owner, id, client);
      if (
        binding.tenantId !== owner.tenantId ||
        binding.riverUserId !== owner.riverUserId ||
        binding.accountId !== id
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      if (write && binding.companyLine === true)
        throw new FoundationError('WHATSAPP_COMPANY_POLICY_ADMIN_ONLY');
      if (write) await options.authorizeWrite(req, owner, client);
    };
  const companyRead = async (
    req: Request,
    owner: WhatsAppOwner,
    id: string,
    read: (client: PoolClient) => Promise<object>,
  ) => {
    if (!options.companySummaries) throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
    const client = await options.pool.connect();
    try {
      await fence(req, owner, id, false)(client);
      const result = await read(client);
      await fence(req, owner, id, false)(client);
      return result;
    } finally {
      client.release();
    }
  };
  router.get(
    '/accounts/:accountId/summaries',
    handle(async (req, owner, id) => {
      const query = z
        .object({ cursor: z.string().min(1).max(4096).optional() })
        .strict()
        .safeParse(req.query);
      if (!query.success) throw new FoundationError('WHATSAPP_CURSOR_INVALID');
      if ((await options.resolveBinding(owner, id)).companyLine === true)
        return companyRead(req, owner, id, (client) =>
          options.companySummaries!.list(owner, id, client, query.data.cursor),
        );
      return store.list(owner, id, fence(req, owner, id, false), query.data.cursor);
    }),
  );
  router.post(
    '/accounts/:accountId/summaries',
    handle(async (req, owner, id) => {
      const input = z.object({ date: summaryDateSchema }).strict().safeParse(req.body);
      if (!input.success) throw new FoundationError('WHATSAPP_SUMMARY_DATE_INVALID');
      return store.generate(owner, id, input.data.date, options.model, fence(req, owner, id, true));
    }),
  );
  router.get(
    '/accounts/:accountId/summary-settings',
    handle(async (req, owner, id) => {
      if (Object.keys(req.query).length)
        throw new FoundationError('WHATSAPP_SUMMARY_SETTINGS_INVALID');
      if ((await options.resolveBinding(owner, id)).companyLine === true)
        return companyRead(req, owner, id, (client) =>
          options.companySummaries!.settings(owner, id, client),
        );
      return store.settings(owner, id, fence(req, owner, id, false));
    }),
  );
  router.patch(
    '/accounts/:accountId/summary-settings',
    handle(async (req, owner, id) => {
      const input = z
        .object({ enabled: z.boolean(), expectedRevision: z.number().int().nonnegative().safe() })
        .strict()
        .safeParse(req.body);
      if (!input.success) throw new FoundationError('WHATSAPP_SUMMARY_SETTINGS_INVALID');
      return store.setSettings(
        owner,
        id,
        input.data.enabled,
        input.data.expectedRevision,
        fence(req, owner, id, true),
      );
    }),
  );
  return router;
}
