import { z } from 'zod';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../foundation/types';
import type { ContactProfileReader } from './profiles';
import { FoundationError } from '../foundation/types';
import { parseCommunityContacts } from './community';
import { CommunityContactsArchive } from './archive';

export interface CommunityContactsHttpOptions {
  pool: Pool;
  requireAuth: RequestHandler;
  publicOrigin: string;
  context: (req: Request, client?: PoolClient) => Promise<AuthContext>;
  authorize: (
    req: Request,
    owner: AuthContext,
    groupId: string,
    client?: PoolClient,
  ) => Promise<void>;
  /** The reader's remote port must revalidate native identity and LEAF_WIKI READ per source call. */
  createProfileReader?: (req: Request, owner: AuthContext, groupId: string) => ContactProfileReader;
  readSource: (groupId: string) => Promise<unknown>;
  reportFailure: (code: string) => void;
}

const group = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const empty = z.object({}).strict();

function failureStatus(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (
    [
      'GROUP_NOT_AUTHORIZED',
      'ORIGIN_REJECTED',
      'ACCESS_DENIED',
      'PERMISSION_DENIED',
      'LEAF_FEATURE_DENIED',
    ].includes(code)
  )
    return 403;
  if (code === 'CONTACTS_COMMUNITY_NOT_FOUND' || code === 'WIKI_PROFILE_NOT_FOUND') return 404;
  if (
    [
      'CONTACTS_REQUEST_INVALID',
      'CONTACTS_GROUP_INVALID',
      'WIKI_PROFILE_IDENTITY_INVALID',
    ].includes(code)
  )
    return 400;
  return 503;
}

/** Local snapshots never refresh remote sources merely because the page opens. */
export function createCommunityContactsRouter(options: CommunityContactsHttpOptions): Router {
  const router = Router();
  const archive = new CommunityContactsArchive(options.pool);
  let ready: Promise<void> | undefined;
  const initialize = () => {
    if (!ready)
      ready = archive.bootstrap().catch((error) => {
        ready = undefined;
        throw error;
      });
    return ready;
  };
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(options.requireAuth);
  const handle =
    (sync: boolean): RequestHandler =>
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
        if (Object.keys(req.query).length || (sync && !empty.safeParse(req.body).success))
          throw new FoundationError('CONTACTS_REQUEST_INVALID');
        if (sync && req.get('origin') !== options.publicOrigin)
          throw new FoundationError('ORIGIN_REJECTED');
        const parsed = group.safeParse(req.params.groupId);
        if (!parsed.success) throw new FoundationError('CONTACTS_GROUP_INVALID');
        const groupId = parsed.data;
        assertActive();
        const owner = await options.context(req);
        const authorize = async (client?: PoolClient) => {
          assertActive();
          const current = await options.context(req, client);
          if (
            current.tenantId !== owner.tenantId ||
            current.riverUserId !== owner.riverUserId ||
            current.leafUserId !== owner.leafUserId ||
            current.sessionId !== owner.sessionId
          )
            throw new FoundationError('SESSION_INVALID');
          await options.authorize(req, current, groupId, client);
          assertActive();
        };
        await authorize();
        await initialize();
        assertActive();
        if (!sync) {
          const snapshot = await archive.read(owner, groupId, authorize);
          assertActive();
          res.json(snapshot);
          return;
        }
        const snapshot = parseCommunityContacts(await options.readSource(groupId), groupId);
        assertActive();
        await authorize();
        await archive.save(owner, snapshot, authorize);
        assertActive();
        res.json(snapshot);
      } catch (error) {
        const code = error instanceof FoundationError ? error.code : 'CONTACTS_DIRECTORY_FAILED';
        options.reportFailure(code);
        if (!res.destroyed && !res.headersSent)
          res
            .status(failureStatus(code))
            .json({ success: false, error_code: code, write_allowed: false });
      } finally {
        req.removeListener('aborted', retire);
        res.removeListener('close', retire);
      }
    };
  router.get('/groups/:groupId', handle(false));
  router.post('/groups/:groupId/sync', handle(true));
  router.get('/groups/:groupId/profiles/:leafUserId', async (req, res) => {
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
      if (Object.keys(req.query).length > 0) throw new FoundationError('CONTACTS_REQUEST_INVALID');
      const parsedGroup = group.safeParse(req.params.groupId);
      const parsedUser = group.safeParse(req.params.leafUserId);
      if (!parsedGroup.success) throw new FoundationError('CONTACTS_GROUP_INVALID');
      if (!parsedUser.success) throw new FoundationError('WIKI_PROFILE_IDENTITY_INVALID');
      if (!options.createProfileReader) throw new FoundationError('WIKI_PROFILE_UNAVAILABLE');
      assertActive();
      const owner = await options.context(req);
      assertActive();
      const reader = options.createProfileReader(req, owner, parsedGroup.data);
      const discoveredPaths = await reader.discover();
      assertActive();
      const expectedPath = `User_Profile/user-${parsedUser.data}.md`;
      if (!discoveredPaths.includes(expectedPath))
        throw new FoundationError('WIKI_PROFILE_NOT_FOUND');
      const profile = await reader.read(expectedPath, parsedUser.data);
      assertActive();
      const current = await options.context(req);
      if (
        current.tenantId !== owner.tenantId ||
        current.riverUserId !== owner.riverUserId ||
        current.leafUserId !== owner.leafUserId ||
        current.sessionId !== owner.sessionId
      )
        throw new FoundationError('SESSION_INVALID');
      res.json(profile);
    } catch (error) {
      const code = error instanceof FoundationError ? error.code : 'WIKI_PROFILE_READ_FAILED';
      options.reportFailure(code);
      if (!res.destroyed && !res.headersSent)
        res
          .status(failureStatus(code))
          .json({ success: false, error_code: code, write_allowed: false });
    } finally {
      req.removeListener('aborted', retire);
      res.removeListener('close', retire);
    }
  });
  return router;
}
