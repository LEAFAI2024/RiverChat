import { z } from 'zod';
import { Router } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { Request, RequestHandler } from 'express';
import type { WhatsAppBinding, WhatsAppOwner } from '../whatsapp/types';
import type { ContactsReferenceContext } from './service';
import { canonicalWhatsAppSource, ownedWhatsAppBinding } from '../whatsapp/bindings';
import { WhatsAppStore } from '../whatsapp/store';
import { FoundationError } from '../foundation/types';
import { ContactsReferenceService } from './service';
import { ContactsRegistry } from './registry';

export interface ContactsHttpOptions {
  pool: Pool;
  publicOrigin: string;
  requireAuth: RequestHandler;
  context: (request: Request, client?: PoolClient) => Promise<WhatsAppOwner>;
  resolveBindings: (client?: PoolClient) => Promise<readonly WhatsAppBinding[]>;
  authorizeWrite: (request: Request, owner: WhatsAppOwner, client: PoolClient) => Promise<void>;
  reportFailure: (code: string) => void;
}

const emptyBody = z.object({}).strict();
const interactionBody = z
  .object({
    messageId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value === value.trim() && !value.includes('\0')),
  })
  .strict();

function status(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (code === 'ORIGIN_REJECTED') return 403;
  if (
    [
      'WHATSAPP_ACCOUNT_NOT_FOUND',
      'WHATSAPP_CONTACT_NOT_FOUND',
      'CONTACTS_SOURCE_LINK_NOT_FOUND',
      'CONTACTS_MESSAGE_SOURCE_MISSING',
    ].includes(code)
  )
    return 404;
  if (['WHATSAPP_BINDING_CONFLICT', 'CONTACTS_INTERACTION_SOURCE_CONFLICT'].includes(code))
    return 409;
  if (
    [
      'CONTACTS_REQUEST_INVALID',
      'CONTACTS_CURSOR_INVALID',
      'CONTACTS_INVALID_JID',
      'CONTACTS_INTERACTION_INVALID',
    ].includes(code)
  )
    return 400;
  if (code.startsWith('WHATSAPP_SOURCE_') || code === 'WHATSAPP_CONTACT_SOURCE_INVALID') return 503;
  return 500;
}

/** Exact-source personal references, admitted by the existing native/LEAF session callbacks. */
export function createContactsRouter(options: ContactsHttpOptions): Router {
  const router = Router();
  const store = new WhatsAppStore(options.pool);
  const registry = new ContactsRegistry(options.pool);
  const service = new ContactsReferenceService(store, registry);
  let initialization: Promise<void> | undefined;
  const initialize = () => {
    if (!initialization)
      initialization = store
        .bootstrap()
        .then(() => registry.bootstrap())
        .catch((error) => {
          initialization = undefined;
          throw error;
        });
    return initialization;
  };
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(options.requireAuth);
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({ success: false, error_code: 'ORIGIN_REJECTED', write_allowed: false });
      return;
    }
    next();
  });

  const handle =
    (
      write: boolean,
      run: (request: Request, context: ContactsReferenceContext, jid: string) => Promise<object>,
    ): RequestHandler =>
    async (req, res) => {
      let active = true;
      const retire = () => {
        active = false;
      };
      req.once('aborted', retire);
      res.once('close', retire);
      const assertActive = () => {
        if (!active || req.aborted || res.destroyed) throw new FoundationError('SESSION_INVALID');
      };
      try {
        validateQuery(req, write);
        assertActive();
        const owner = await options.context(req);
        assertActive();
        const accountId = z.string().uuid().safeParse(req.params.accountId);
        if (!accountId.success) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        const binding = ownedWhatsAppBinding(
          await options.resolveBindings(),
          owner,
          accountId.data,
        );
        assertActive();
        const sourcePath = canonicalWhatsAppSource(binding);
        await initialize();
        assertActive();
        const context: ContactsReferenceContext = {
          owner,
          binding,
          assertActive,
          authorize: async (client) => {
            assertActive();
            const current = await options.context(req, client);
            if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
              throw new FoundationError('SESSION_INVALID');
            if (write) await options.authorizeWrite(req, owner, client);
            const latest = ownedWhatsAppBinding(
              await options.resolveBindings(client),
              owner,
              accountId.data,
            );
            assertActive();
            if (canonicalWhatsAppSource(latest) !== sourcePath)
              throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
          },
        };
        const result = await run(req, context, req.params.jid);
        assertActive();
        res.json(result);
      } catch (error) {
        const code = error instanceof FoundationError ? error.code : 'CONTACTS_REQUEST_FAILED';
        options.reportFailure(code);
        if (!res.destroyed && !res.headersSent)
          res.status(status(code)).json({ success: false, error_code: code, write_allowed: false });
      } finally {
        req.removeListener('aborted', retire);
        res.removeListener('close', retire);
      }
    };

  router.post(
    '/accounts/:accountId/contacts/:jid/resolve',
    handle(true, async (req, context, jid) => {
      if (!emptyBody.safeParse(req.body).success)
        throw new FoundationError('CONTACTS_REQUEST_INVALID');
      return service.register(context, jid);
    }),
  );
  router.get(
    '/accounts/:accountId/contacts/:jid/interactions',
    handle(false, async (req, context, jid) => {
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      return service.listInteractions(context, jid, cursor);
    }),
  );
  router.post(
    '/accounts/:accountId/contacts/:jid/interactions',
    handle(true, async (req, context, jid) => {
      const body = interactionBody.safeParse(req.body);
      if (!body.success) throw new FoundationError('CONTACTS_REQUEST_INVALID');
      return service.recordInteraction(context, jid, body.data.messageId);
    }),
  );
  return router;
}

function validateQuery(req: Request, write: boolean): void {
  const queryStart = req.originalUrl.indexOf('?');
  const params = new URLSearchParams(
    queryStart === -1 ? '' : req.originalUrl.slice(queryStart + 1),
  );
  const entries = [...params];
  if (
    (write && entries.length > 0) ||
    entries.some(([key]) => key !== 'cursor') ||
    entries.length > 1
  )
    throw new FoundationError('CONTACTS_REQUEST_INVALID');
  if (
    req.query.cursor !== undefined &&
    (typeof req.query.cursor !== 'string' || req.query.cursor.length > 4096)
  )
    throw new FoundationError('CONTACTS_CURSOR_INVALID');
}
