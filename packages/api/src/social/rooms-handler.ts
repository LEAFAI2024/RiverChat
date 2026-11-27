import { z } from 'zod';
import type { SocialMethods, SocialRoomScope } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type { ServerRequest } from '~/types';
import { createOpenIMClient, OpenIMError, type OpenIMClientConfig } from './openim';
import { createSocialRoom, SocialRoomError } from './rooms';

const safeRoomListErrorCodes = new Set([
  'SOCIAL_ROOM_SESSION_UNAVAILABLE',
  'SOCIAL_ROOM_PRINCIPAL_MISSING',
  'SOCIAL_ROOM_PRINCIPAL_INVALID',
  'SOCIAL_ROOM_TENANT_CONTEXT_MISSING',
  'SOCIAL_ROOM_TENANT_CONTEXT_INVALID',
  'SOCIAL_ROOM_USER_TENANT_MISSING',
  'SOCIAL_ROOM_TENANT_CONTEXT_MISMATCH',
  'SOCIAL_ROOM_BRIDGE_SESSION_MISSING',
  'SOCIAL_ROOM_BRIDGE_SESSION_INVALID',
  'SOCIAL_ROOM_REQUEST_CONTEXT_CHANGED',
  'NATIVE_REFRESH_COOKIE_MISSING',
  'NATIVE_REFRESH_TOKEN_INVALID',
  'NATIVE_REFRESH_TOKEN_OWNER_MISMATCH',
  'NATIVE_REFRESH_SESSION_ID_INVALID',
  'NATIVE_REFRESH_SESSION_NOT_FOUND',
  'NATIVE_LEAF_SESSION_BINDING_MISSING',
  'NATIVE_LEAF_SESSION_HASH_MISMATCH',
  'NATIVE_REFRESH_SECRET_UNAVAILABLE',
  'AUTHORITY_UNAVAILABLE',
  'SESSION_INVALID',
  'INVALID_CONTEXT',
  'INVALID_ID',
]);

function getSafeRoomListErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'UNEXPECTED';
  const code = (error as Error & { code?: unknown }).code;
  const candidate = typeof code === 'string' ? code : error.message;
  return safeRoomListErrorCodes.has(candidate) ? candidate : 'UNEXPECTED';
}

export function createSocialRoomsListHandler(deps: {
  db: Pick<SocialMethods, 'listActiveSocialRooms'>;
  authorizeRooms?: (
    req: Request,
    roomIds: string[],
    rooms: Awaited<ReturnType<SocialMethods['listActiveSocialRooms']>>,
  ) => Promise<readonly string[] | { allowedIds: readonly string[]; unavailableCount: number }>;
  logError: (message: string) => void;
}) {
  return async (req: SocialRequest, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    if (typeof req.user?.id !== 'string') {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    if (typeof deps.authorizeRooms !== 'function') {
      res.status(503).json({ code: 'SOCIAL_SCOPE_NOT_CONFIGURED' });
      return;
    }
    let stage: 'load-memberships' | 'authorize-memberships' = 'load-memberships';
    try {
      const rooms = await deps.db.listActiveSocialRooms(req.user.id);
      stage = 'authorize-memberships';
      const result = await deps.authorizeRooms(
        req as unknown as Request,
        rooms.map((room) => room.roomId),
        rooms,
      );
      let ids: readonly string[];
      let unavailableCount = 0;
      if (Array.isArray(result)) {
        ids = result;
      } else {
        const decision = result as { allowedIds: readonly string[]; unavailableCount: number };
        ids = decision.allowedIds;
        unavailableCount = decision.unavailableCount;
      }
      if (
        !Array.isArray(ids) ||
        ids.some((id) => typeof id !== 'string') ||
        !Number.isSafeInteger(unavailableCount) ||
        unavailableCount < 0 ||
        unavailableCount > rooms.length
      ) {
        throw new Error('INVALID_SOCIAL_ROOM_AUTHORITY_RESULT');
      }
      const allowed = new Set(ids);
      res.status(200).json({
        ...(unavailableCount ? { unavailableRoomCount: unavailableCount } : {}),
        rooms: rooms
          .filter((room) => allowed.has(room.roomId))
          .map(({ roomId, openIMGroupId, createdBy, state, title, scope }) => ({
            roomId,
            openIMGroupId,
            createdBy,
            state,
            title,
            ...(scope?.kind === 'leaf_group' ? { groupId: scope.groupId } : {}),
          })),
      });
    } catch (error) {
      const code = getSafeRoomListErrorCode(error);
      deps.logError(`[Social] Room listing failed stage=${stage} reason=${code}`);
      res.status(500).json({ code: 'SOCIAL_ROOMS_UNAVAILABLE' });
    }
  };
}

const pendingRoomsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

export function createSocialRoomProvisioningListHandler(deps: {
  db: Pick<SocialMethods, 'listPendingSocialRooms'>;
  getTenantId: (req: Request) => string;
  resolveLeafGroupScope?: (
    req: SocialRequest,
    groupId: string,
  ) => Promise<{ scope: SocialRoomScope; userId: string; sessionId: string } | null>;
  logError: (message: string) => void;
}) {
  return async (req: SocialRequest, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    if (typeof req.user?.id !== 'string') {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    if (typeof deps.resolveLeafGroupScope !== 'function') {
      res.status(503).json({ code: 'SOCIAL_SCOPE_NOT_CONFIGURED' });
      return;
    }
    const parsedQuery = pendingRoomsQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({ code: 'SOCIAL_ROOM_REQUEST_INVALID' });
      return;
    }
    try {
      const tenantId = deps.getTenantId(req as unknown as Request);
      const page = await deps.db.listPendingSocialRooms({
        target: { kind: 'tenant', tenantId },
        limit: parsedQuery.data.limit,
        ...(parsedQuery.data.cursor ? { cursor: parsedQuery.data.cursor } : {}),
      });
      const candidates = page.rooms.filter(
        (room) =>
          room.scopeStatus === 'valid' &&
          room.createdBy === req.user.id &&
          room.scope?.kind === 'leaf_group' &&
          room.scope.tenantId === tenantId &&
          typeof room.idempotencyKey === 'string' &&
          typeof room.title === 'string',
      );
      const groupIds = [
        ...new Set(
          candidates.flatMap((room) =>
            room.scope?.kind === 'leaf_group' ? [room.scope.groupId] : [],
          ),
        ),
      ];
      const allowedGroups = new Set<string>();
      await Promise.all(
        groupIds.map(async (groupId) => {
          const current = await deps.resolveLeafGroupScope!(req, groupId);
          if (
            current?.userId === req.user.id &&
            current.scope.kind === 'leaf_group' &&
            current.scope.tenantId === tenantId &&
            current.scope.groupId === groupId &&
            scopeId.safeParse(current.sessionId).success
          ) {
            allowedGroups.add(groupId);
          }
        }),
      );
      res.status(200).json({
        rooms: candidates.flatMap((room) => {
          if (room.scope?.kind !== 'leaf_group' || !allowedGroups.has(room.scope.groupId))
            return [];
          return [
            {
              roomId: room.roomId,
              idempotencyKey: room.idempotencyKey,
              title: room.title,
              groupId: room.scope.groupId,
            },
          ];
        }),
        nextCursor: page.nextCursor,
      });
    } catch {
      deps.logError('[Social] Pending room listing failed');
      res.status(500).json({ code: 'SOCIAL_ROOM_PROVISIONING_UNAVAILABLE' });
    }
  };
}

type SocialRequest = ServerRequest & {
  user: ServerRequest['user'] & { id: string; name?: string; avatar?: string };
};

const createRoomBodySchema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(128),
    title: z.string().trim().min(1).max(100).optional(),
    sourceConversationId: z.string().trim().min(1).max(255).optional(),
    scopeKind: z.enum(['standalone', 'project', 'leaf_group']),
    projectId: z.string().trim().min(1).max(255).optional(),
    groupId: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

const scopeId = z
  .string()
  .min(1)
  .max(255)
  .refine((id) => id === id.trim());
const scopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('standalone'), tenantId: scopeId }).strict(),
  z.object({ kind: z.literal('project'), tenantId: scopeId, projectId: scopeId }).strict(),
  z.object({ kind: z.literal('leaf_group'), tenantId: scopeId, groupId: scopeId }).strict(),
]);

export function createSocialRoomHandler(deps: {
  db: Parameters<typeof createSocialRoom>[0]['db'];
  getConversation: (userId: string, conversationId: string) => Promise<{ title?: string } | null>;
  /** Must verify current ownership, tenant and group binding; a one-time owner lookup is insufficient. */
  verifySourceConversation?: (
    req: SocialRequest,
    conversationId: string,
    scope: SocialRoomScope,
  ) => Promise<boolean>;
  getOpenIMConfig: () => OpenIMClientConfig | undefined;
  /** Must authenticate the session and authorize the selected project server-side. */
  resolveRoomScope?: (
    req: SocialRequest,
    projectId?: string,
  ) => Promise<{ scope: SocialRoomScope; userId: string; sessionId: string } | null>;
  /** Must authenticate the session and verify current LEAF group access independently. */
  resolveLeafGroupScope?: (
    req: SocialRequest,
    groupId: string,
  ) => Promise<{ scope: SocialRoomScope; userId: string; sessionId: string } | null>;
  withProjectMembershipLock?: <T>(
    membership: { tenantId: string; riverUserId: string; groupId: string },
    operation: (active: boolean) => Promise<T>,
  ) => Promise<T>;
  logError: (message: string) => void;
}) {
  return async (req: SocialRequest, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const parsedBody = createRoomBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ code: 'SOCIAL_ROOM_REQUEST_INVALID' });
      return;
    }
    if (
      (parsedBody.data.scopeKind === 'project') !== !!parsedBody.data.projectId ||
      (parsedBody.data.scopeKind === 'leaf_group') !== !!parsedBody.data.groupId
    ) {
      res.status(400).json({ code: 'SOCIAL_ROOM_REQUEST_INVALID' });
      return;
    }
    if (typeof req.user?.id !== 'string') {
      res.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    const { projectId, groupId, scopeKind } = parsedBody.data;
    const resolveCurrentScope = async () => {
      if (scopeKind === 'leaf_group' && groupId && deps.resolveLeafGroupScope)
        return deps.resolveLeafGroupScope(req, groupId);
      if (scopeKind !== 'leaf_group' && deps.resolveRoomScope)
        return deps.resolveRoomScope(req, projectId);
      return null;
    };
    if (
      (scopeKind === 'leaf_group' && typeof deps.resolveLeafGroupScope !== 'function') ||
      (scopeKind !== 'leaf_group' && typeof deps.resolveRoomScope !== 'function')
    ) {
      res.status(503).json({ code: 'SOCIAL_SCOPE_NOT_CONFIGURED' });
      return;
    }
    const config = deps.getOpenIMConfig();
    if (!config) {
      res.status(503).json({ code: 'SOCIAL_NOT_CONFIGURED' });
      return;
    }

    try {
      const ownerId = req.user.id;
      const context = await resolveCurrentScope();
      const resolved = scopeSchema.safeParse(context?.scope);
      let denialReason:
        | 'scope_unresolved'
        | 'authenticated_user_mismatch'
        | 'session_id_invalid'
        | 'scope_shape_invalid'
        | 'scope_selector_mismatch'
        | undefined;
      if (!context) denialReason = 'scope_unresolved';
      else if (context.userId !== ownerId || req.user.id !== ownerId)
        denialReason = 'authenticated_user_mismatch';
      else if (!scopeId.safeParse(context.sessionId).success) denialReason = 'session_id_invalid';
      else if (!resolved.success) denialReason = 'scope_shape_invalid';
      else if (
        (scopeKind === 'leaf_group' &&
          (resolved.data.kind !== 'leaf_group' || resolved.data.groupId !== groupId)) ||
        (scopeKind === 'project' &&
          (resolved.data.kind !== 'project' || resolved.data.projectId !== projectId)) ||
        (scopeKind === 'standalone' && resolved.data.kind !== 'standalone')
      )
        denialReason = 'scope_selector_mismatch';
      if (denialReason) {
        deps.logError(`[Social] Room scope denied: ${denialReason}`);
        res.status(403).json({ code: 'SOCIAL_ROOM_SCOPE_DENIED' });
        return;
      }
      const scope = resolved.data;
      const sourceConversationId = parsedBody.data.sourceConversationId;
      const sourceConversation = sourceConversationId
        ? await deps.getConversation(req.user.id, sourceConversationId)
        : null;
      if (sourceConversationId && !sourceConversation) {
        res.status(404).json({ code: 'SOCIAL_SOURCE_CONVERSATION_NOT_FOUND' });
        return;
      }
      if (sourceConversationId && scope.kind !== 'standalone') {
        if (typeof deps.verifySourceConversation !== 'function') {
          res.status(503).json({ code: 'SOCIAL_SOURCE_SCOPE_NOT_CONFIGURED' });
          return;
        }
        if ((await deps.verifySourceConversation(req, sourceConversationId, scope)) !== true) {
          res.status(403).json({ code: 'SOCIAL_SOURCE_SCOPE_DENIED' });
          return;
        }
      }
      const title = parsedBody.data.title;
      const parsedTitle = z.string().trim().min(1).max(100).safeParse(title);
      if (!parsedTitle.success) {
        res.status(422).json({ code: 'SOCIAL_ROOM_TITLE_REQUIRED' });
        return;
      }
      const room = await createSocialRoom({
        userId: req.user.id,
        title: parsedTitle.data,
        idempotencyKey: parsedBody.data.idempotencyKey,
        scope,
        authorizeScope: async () => {
          const latest = await resolveCurrentScope();
          const current = scopeSchema.safeParse(latest?.scope);
          return (
            req.user.id === ownerId &&
            latest?.userId === ownerId &&
            latest.sessionId === context.sessionId &&
            current.success &&
            current.data.tenantId === scope.tenantId &&
            current.data.kind === scope.kind &&
            (!sourceConversationId ||
              scope.kind === 'standalone' ||
              (typeof deps.verifySourceConversation === 'function' &&
                (await deps.verifySourceConversation(req, sourceConversationId, scope)) ===
                  true)) &&
            (scope.kind !== 'project' ||
              (current.data.kind === 'project' && current.data.projectId === scope.projectId)) &&
            (scope.kind !== 'leaf_group' ||
              (current.data.kind === 'leaf_group' && current.data.groupId === scope.groupId))
          );
        },
        ...(deps.withProjectMembershipLock
          ? { withProjectMembershipLock: deps.withProjectMembershipLock }
          : {}),
        ...(sourceConversationId ? { sourceConversationId } : {}),
        db: deps.db,
        openIM: createOpenIMClient(config),
      });
      res.status(room.status === 'created' ? 201 : 200).json(room);
    } catch (error) {
      if (error instanceof SocialRoomError) {
        let status = 503;
        if (error.code === 'SOCIAL_ROOM_CONFLICT') status = 409;
        if (error.code === 'SOCIAL_ROOM_RECONCILIATION_REQUIRED') status = 409;
        if (error.code === 'SOCIAL_SCOPE_REVOKED') status = 403;
        res.status(status).json({ code: error.code });
        return;
      }
      if (error instanceof OpenIMError) {
        deps.logError(`[Social] OpenIM room request failed: ${error.code}`);
        res
          .status(error.code === 'OPENIM_CONFIGURATION_INVALID' ? 503 : 502)
          .json({ code: 'SOCIAL_ROOM_UNAVAILABLE' });
        return;
      }
      deps.logError('[Social] Room persistence failed');
      res.status(500).json({ code: 'SOCIAL_ROOM_UNAVAILABLE' });
    }
  };
}
