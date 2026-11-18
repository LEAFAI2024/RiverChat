import { Router } from 'express';
import { LeafPersonalContactsStore } from '@librechat/data-schemas';
import type { LeafPersonalContactsAuthorize } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';
import { PersonalContactsService } from './personal';

export interface PersonalContactsHttpOptions {
  pool: Pool;
  publicOrigin: string;
  requireAuth: RequestHandler;
  context: (request: Request, client?: PoolClient) => Promise<AuthContext>;
  authorize: (
    request: Request,
    owner: AuthContext,
    client: PoolClient,
    permission: PersonalContactsPermission,
  ) => Promise<void>;
  reportFailure: (code: string) => void;
  service?: PersonalContactsService;
}

export type PersonalContactsPermission = 'read' | 'create' | 'update' | 'delete';

function status(code: string): number {
  if (code === 'SESSION_INVALID' || code === 'LEAF_AUTH_REQUIRED') return 401;
  if (code === 'ORIGIN_REJECTED' || code.startsWith('LEAF_FEATURE_')) return 403;
  if (code === 'CONTACTS_PERSONAL_IDEMPOTENCY_CONFLICT') return 409;
  if (code === 'CONTACTS_PERSONAL_NOT_FOUND') return 404;
  if (code === 'CONTACTS_PERSONAL_REQUEST_INVALID' || code === 'CONTACTS_PERSONAL_CURSOR_INVALID')
    return 400;
  return 503;
}

function sameContext(left: AuthContext, right: AuthContext): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.riverUserId === right.riverUserId &&
    left.leafUserId === right.leafUserId &&
    left.sessionId === right.sessionId
  );
}

/** Authenticated CRUD for owner-private personal contacts. */
export function createPersonalContactsRouter(options: PersonalContactsHttpOptions): Router {
  const router = Router();
  const service =
    options.service ?? new PersonalContactsService(new LeafPersonalContactsStore(options.pool));
  let initialization: Promise<void> | undefined;
  const initialize = () => {
    if (!initialization)
      initialization = service.bootstrap().catch((error) => {
        initialization = undefined;
        throw error;
      });
    return initialization;
  };

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(options.requireAuth);

  const handle =
    (
      mutation: boolean,
      permission: PersonalContactsPermission,
      run: (
        request: Request,
        owner: AuthContext,
        authorize: LeafPersonalContactsAuthorize,
      ) => Promise<object | void>,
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
        validateRequest(req, mutation, options.publicOrigin);
        assertActive();
        const owner = await options.context(req);
        assertActive();
        const authorize: LeafPersonalContactsAuthorize = async (client) => {
          assertActive();
          const current = await options.context(req, client as PoolClient);
          if (!sameContext(current, owner)) throw new FoundationError('SESSION_INVALID');
          await options.authorize(req, current, client as PoolClient, permission);
          assertActive();
        };
        await initialize();
        assertActive();
        const result = await run(req, owner, authorize);
        assertActive();
        if (result === undefined) res.json({ deleted: true });
        else res.json(result);
      } catch (error) {
        const code =
          error instanceof FoundationError ? error.code : 'CONTACTS_PERSONAL_DATABASE_FAILED';
        options.reportFailure(code);
        if (!res.destroyed && !res.headersSent)
          res.status(status(code)).json({ success: false, error_code: code, write_allowed: false });
      } finally {
        req.removeListener('aborted', retire);
        res.removeListener('close', retire);
      }
    };

  router.get('/personal/:contactId/source-image', async (req, res) => {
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
      validateRequest(req, false, options.publicOrigin);
      assertActive();
      const owner = await options.context(req);
      assertActive();
      const authorize: LeafPersonalContactsAuthorize = async (client) => {
        assertActive();
        const current = await options.context(req, client as PoolClient);
        if (!sameContext(current, owner)) throw new FoundationError('SESSION_INVALID');
        await options.authorize(req, current, client as PoolClient, 'read');
        assertActive();
      };
      await initialize();
      assertActive();
      const image = await service.getSourceImage(owner, req.params.contactId, authorize);
      assertActive();
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', image.mimeType);
      res.setHeader('Content-Disposition', 'inline; filename="business-card"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).end(Buffer.from(image.bytes));
    } catch (error) {
      const code =
        error instanceof FoundationError ? error.code : 'CONTACTS_PERSONAL_DATABASE_FAILED';
      options.reportFailure(code);
      if (!res.destroyed && !res.headersSent)
        res.status(status(code)).json({ success: false, error_code: code, write_allowed: false });
    } finally {
      req.removeListener('aborted', retire);
      res.removeListener('close', retire);
    }
  });

  router.get(
    '/personal',
    handle(false, 'read', async (req, owner, authorize) => {
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      return service.list(owner, search, limit, cursor, authorize);
    }),
  );
  router.post(
    '/personal/duplicate-check',
    handle(true, 'read', async (req, owner, authorize) => ({
      matches: await service.duplicateCheck(owner, req.body, authorize),
    })),
  );
  router.post(
    '/personal',
    handle(true, 'create', async (req, owner, authorize) =>
      service.create(owner, req.body, authorize),
    ),
  );
  router.get(
    '/personal/:contactId',
    handle(false, 'read', async (req, owner, authorize) =>
      service.get(owner, req.params.contactId, authorize),
    ),
  );
  router.patch(
    '/personal/:contactId',
    handle(true, 'update', async (req, owner, authorize) =>
      service.update(owner, req.params.contactId, req.body, authorize),
    ),
  );
  router.delete(
    '/personal/:contactId',
    handle(true, 'delete', async (req, owner, authorize) => {
      await service.delete(owner, req.params.contactId, authorize);
    }),
  );
  return router;
}

function validateRequest(req: Request, mutation: boolean, publicOrigin: string): void {
  if (mutation && req.get('origin') !== publicOrigin) throw new FoundationError('ORIGIN_REJECTED');
  const allowed = new Set(['search', 'limit', 'cursor']);
  const queryStart = req.originalUrl.indexOf('?');
  const params = new URLSearchParams(
    queryStart === -1 ? '' : req.originalUrl.slice(queryStart + 1),
  );
  if ([...params.keys()].some((key) => !allowed.has(key)))
    throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
  if (mutation && params.size > 0) throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
  if (
    req.query.search !== undefined &&
    (typeof req.query.search !== 'string' || req.query.search.length > 256)
  )
    throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
  if (
    req.query.limit !== undefined &&
    (typeof req.query.limit !== 'string' || !/^\d+$/.test(req.query.limit))
  )
    throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
  if (
    req.query.cursor !== undefined &&
    (typeof req.query.cursor !== 'string' || req.query.cursor.length > 4096)
  )
    throw new FoundationError('CONTACTS_PERSONAL_CURSOR_INVALID');
}
