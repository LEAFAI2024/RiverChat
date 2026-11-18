import { Router as createRouter } from 'express';
import type { Request, Router } from 'express';
import type { Pool } from 'pg';
import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import type { LeafLoginBridge } from '../login/bridge';
import type { ContactProfileReader } from './profiles';
import type { LeafHttpOptions } from '../login/http';
import { LeafCommunityReadClient } from '../work/community-tools';
import { createResidentLookupRouter } from './resident-http';
import { createCommunityContactsRouter } from './directory';
import { FoundationError } from '../foundation/types';
import { LEAF_SESSION_COOKIE } from '../login/http';

type CommunityContactsNative = Pick<
  LeafHttpOptions,
  'requireAuth' | 'getNativeUserId' | 'reportFailure'
> & {
  env: NodeJS.ProcessEnv;
  isLeafUser: (request: Request) => boolean;
};

/** Uses the same identity and MODULE__PMS read permission as existing community tools. */
export function createCommunityContactsRuntime(options: {
  pool: Pool;
  ready: Promise<void>;
  bridge: LeafLoginBridge;
  foundation: LeafFoundation;
  native: CommunityContactsNative;
  publicOrigin: string;
  createProfileReader?: (req: Request, owner: AuthContext, groupId: string) => ContactProfileReader;
}): Router {
  const { bridge, foundation, native } = options;
  const endpoint = native.env.LEAF_WORK_MCP_URL;
  const source = endpoint ? new LeafCommunityReadClient(endpoint) : undefined;
  const router = createRouter();
  router.use(
    '/residents',
    createResidentLookupRouter({
      requireAuth: native.requireAuth,
      async context(req) {
        await options.ready;
        if (!native.isLeafUser(req)) throw new FoundationError('SESSION_INVALID');
        const sessionId = req.cookies?.[LEAF_SESSION_COOKIE];
        if (typeof sessionId !== 'string') throw new FoundationError('SESSION_INVALID');
        return bridge.context(native.getNativeUserId(req), sessionId);
      },
      async authorize(owner, groupId) {
        await foundation.createScope(owner, {
          type: 'single',
          groupIds: [groupId],
          permission: { moduleCode: 'MODULE__VISITOR', capability: 'read' },
        });
      },
      createReader() {
        if (!endpoint) throw new FoundationError('COMMUNITY_MCP_NOT_CONFIGURED');
        const client = new LeafCommunityReadClient(endpoint);
        return (name, input) => client.call(name, input);
      },
      reportFailure: native.reportFailure,
    }),
  );
  router.use(
    createCommunityContactsRouter({
      pool: options.pool,
      requireAuth: native.requireAuth,
      publicOrigin: options.publicOrigin,
      async context(req, client) {
        await options.ready;
        if (!native.isLeafUser(req)) throw new FoundationError('SESSION_INVALID');
        const sessionId = req.cookies?.[LEAF_SESSION_COOKIE];
        if (typeof sessionId !== 'string') throw new FoundationError('SESSION_INVALID');
        return bridge.context(native.getNativeUserId(req), sessionId, client);
      },
      async authorize(_req, owner, groupId, client) {
        await foundation.createScope(
          owner,
          {
            type: 'single',
            groupIds: [groupId],
            permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
          },
          client,
        );
      },
      async readSource(groupId) {
        if (!source) throw new FoundationError('COMMUNITY_MCP_NOT_CONFIGURED');
        return source.call('leaf_get_group_users', { groupId, limit: 200 });
      },
      createProfileReader: options.createProfileReader,
      reportFailure: native.reportFailure,
    }),
  );
  return router;
}
