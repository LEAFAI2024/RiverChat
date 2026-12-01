import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { resolveModelSpecEndpoint } from 'librechat-data-provider';
import type { Request, RequestHandler, Response } from 'express';
import type { PoolClient } from 'pg';
import type { TSpecsConfig } from 'librechat-data-provider';
import type { LeafConversationStore } from './conversations';
import type { AuthContext } from '../foundation/types';
import { leafModelSelectionError } from './models';

const input = z
  .object({
    agentId: z.string().trim().min(1).max(256),
    room: z
      .object({
        type: z.enum(['single', 'all-group']),
        groupIds: z.array(z.string().min(1)).min(1),
      })
      .strict(),
    existingOnly: z.boolean().optional().default(false),
  })
  .strict();

export interface SpecialConversationDependencies {
  publicOrigin: string;
  store: Pick<
    LeafConversationStore,
    | 'agentConversation'
    | 'pendingAgentConversation'
    | 'normalizeAgentConversation'
    | 'claimAgentConversation'
    | 'releaseNew'
  >;
  context: (req: Request) => Promise<AuthContext>;
  authorize: (req: Request, agentId: string) => Promise<boolean>;
  isMaster: (agentId: string) => Promise<boolean>;
  modelSpecs: (req: Request) => TSpecsConfig | undefined;
  resolvePresetAgentModel?: (req: Request, agentId: string) => Promise<string | null>;
  capture: (
    req: Request,
    res: Response,
    id: string,
    isNew: boolean,
    protocol: number,
  ) => Promise<boolean>;
  save: (req: Request, conversation: Record<string, unknown>) => Promise<unknown>;
  readNew: (
    req: Request,
    id: string,
  ) => Promise<{
    conversationId?: unknown;
    user?: unknown;
    agent_id?: unknown;
    endpoint?: unknown;
    model?: unknown;
    spec?: unknown;
    isArchived?: unknown;
  } | null>;
  owns: (userId: string, id: string) => Promise<boolean>;
  authorizeClaim: (
    req: Request,
    owner: AuthContext,
    agentId: string,
    connection: PoolClient,
  ) => Promise<void>;
  removeNew: (req: Request, id: string) => Promise<void>;
}

/** Create or reopen a server-authorized specialist's fixed conversation. */
export function createSpecialConversationHandler(
  deps: SpecialConversationDependencies,
): RequestHandler {
  return async (req, res) => {
    if (req.get('Origin') !== deps.publicOrigin) {
      res.status(403).json({ error_code: 'CSRF_REQUIRED' });
      return;
    }
    const parsed = input.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'INVALID_SCOPE' });
      return;
    }
    const { agentId, room, existingOnly } = parsed.data;
    let created: string | undefined;
    let owner: AuthContext | undefined;
    try {
      owner = await deps.context(req);
      if (!(await deps.authorize(req, agentId))) {
        res.status(403).json({ error_code: 'SPECIAL_AGENT_ACCESS_DENIED' });
        return;
      }
      if (await deps.isMaster(agentId)) {
        res.json({ kind: 'master' });
        return;
      }
      let id = await deps.store.agentConversation(owner, agentId, room);
      if (!id) {
        const pending = await deps.store.pendingAgentConversation(owner, agentId, room);
        if (pending) {
          const native = await deps.readNew(req, pending);
          if (
            !native ||
            native.conversationId !== pending ||
            native.user !== owner.riverUserId ||
            native.agent_id !== agentId ||
            native.isArchived === true ||
            !(await deps.owns(owner.riverUserId, pending)) ||
            !(await deps.authorize(req, agentId))
          )
            throw new Error('SPECIAL_AGENT_SCOPE_UNVERIFIED');
          await deps.store.normalizeAgentConversation(owner, agentId, pending, room, (connection) =>
            deps.authorizeClaim(req, owner!, agentId, connection),
          );
          id = pending;
        }
      }
      if (!id) {
        if (existingOnly) {
          res.json({ kind: 'missing' });
          return;
        }
        const specs = deps.modelSpecs(req);
        const spec = specs?.list?.[0];
        const endpoint = spec && resolveModelSpecEndpoint(spec);
        if (!spec || leafModelSelectionError('leaf', specs, { endpoint }))
          throw new Error('SPECIAL_AGENT_MODEL_UNAVAILABLE');
        const model =
          endpoint === 'agents'
            ? spec.preset.agent_id &&
              (await deps.resolvePresetAgentModel?.(req, spec.preset.agent_id))
            : spec.preset.model;
        if (!model) throw new Error('SPECIAL_AGENT_MODEL_UNAVAILABLE');
        created = randomUUID();
        req.body.leafRoom = room;
        if (!(await deps.capture(req, res, created, true, 2))) return;
        const saved = await deps.save(req, {
          conversationId: created,
          endpoint,
          model,
          spec: spec.name,
          agent_id: agentId,
          title: 'Special Agent',
        });
        const persisted = z.object({ conversationId: z.string().uuid() }).safeParse(saved);
        if (!persisted.success || persisted.data.conversationId !== created)
          throw new Error('SPECIAL_AGENT_SAVE_FAILED');
        const candidate = created;
        const reread = await deps.readNew(req, candidate);
        if (
          !reread ||
          reread.conversationId !== candidate ||
          reread.user !== owner.riverUserId ||
          reread.agent_id !== agentId ||
          reread.endpoint !== endpoint ||
          reread.model !== model ||
          reread.spec !== spec.name ||
          reread.isArchived === true
        )
          throw new Error('SPECIAL_AGENT_SAVE_FAILED');
        // Once publication starts, an ambiguous database failure must never delete a
        // conversation another request may already have reopened.
        created = undefined;
        id = await deps.store.claimAgentConversation(
          owner,
          agentId,
          candidate,
          room,
          (connection) => deps.authorizeClaim(req, owner!, agentId, connection),
        );
        if (id !== candidate) {
          await deps.removeNew(req, candidate);
          await deps.store.releaseNew(owner, candidate);
        }
        created = undefined;
      }
      if (
        !(await deps.owns(owner.riverUserId, id)) ||
        !(await deps.authorize(req, agentId)) ||
        (await deps.store.agentConversation(owner, agentId, room)) !== id
      ) {
        res.status(403).json({ error_code: 'CONVERSATION_SCOPE_NOT_USABLE' });
        return;
      }
      res.json({ conversationId: id });
    } catch {
      if (created && owner) {
        try {
          await deps.removeNew(req, created);
          await deps.store.releaseNew(owner, created);
        } catch {
          res.status(503).json({ error_code: 'SPECIAL_AGENT_COMPENSATION_FAILED' });
          return;
        }
      }
      res.status(503).json({ error_code: 'SPECIAL_AGENT_CONVERSATION_UNAVAILABLE' });
    }
  };
}
