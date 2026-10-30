import { z } from 'zod';
import { workspaceMasterConversationId } from '@librechat/data-schemas';
import {
  isAgentsEndpoint,
  isEphemeralAgentId,
  workspaceConfigSchema,
} from 'librechat-data-provider';
import type { WorkspaceMethods } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { LeafConversationStore } from '../leaf/login/conversations';
import type { LeafLoginBridge } from '../leaf/login/bridge';
import { nativePrincipalGuard, resolveNativeRequestTenantId } from '../middleware/tenant';
import { FoundationError } from '../leaf/foundation/types';

const requestSchema = z.object({
  conversationId: z.string().uuid(),
  agent_id: z.string().min(1),
  clientRequestId: z.string().min(1).max(128),
  agentContinuationAdmission: z.object({
    source: z.literal('agent-queued-turn'),
    sourceId: z.string().min(1).max(128),
    claimId: z.string().min(1).max(128),
    claimBy: z.string().min(1).max(256),
  }),
});
const handoffSchema = z.object({
  sourceConversationId: z.string().uuid(),
  sourceAgentId: z.string().min(1),
  descriptionRevision: z.number().int().nonnegative(),
  leafSessionHash: z.string().regex(/^[a-f0-9]{64}$/),
  todo: z
    .object({ id: z.string().min(1).max(256), occurrenceId: z.string().regex(/^[a-f0-9]{64}$/) })
    .optional(),
});

export interface WorkspaceSessionConversation {
  conversationId: string;
  user?: string;
  tenantId?: string | null;
  endpoint?: string;
  agent_id?: string;
  workspaceRole?: 'master';
  workspaceDescriptionRevision?: number;
  isArchived?: boolean;
}
export interface WorkspaceSessionDependencies {
  store: Pick<WorkspaceMethods, 'getWorkspaceHandoff'>;
  getConversation: (userId: string, id: string) => Promise<WorkspaceSessionConversation | null>;
  canUseAgent: (req: Request, agentId: string) => Promise<boolean>;
  getWorkspaceConfig: (req: Request) => unknown;
  canRunTodo?: (req: Request) => Promise<boolean>;
}
export type VerifiedRoleSessionRunner = (
  req: Request,
  sessionId: string,
  operation: () => Promise<void>,
) => Promise<void>;
export type WorkspaceSessionResolver = (
  req: Request,
  bridge: Pick<LeafLoginBridge, 'resolveSessionReference' | 'context'>,
  conversations: Pick<LeafConversationStore, 'readableIds'>,
  withVerifiedRoleSession: VerifiedRoleSessionRunner,
) => Promise<string | undefined>;

/** No request body or model-supplied hash can substitute for an exact durable admission fence. */
export function createWorkspaceSessionResolver(
  deps: WorkspaceSessionDependencies,
): WorkspaceSessionResolver {
  return async (req, bridge, conversations, withVerifiedRoleSession) => {
    const user = req.user as { id?: string; provider?: string; idOnTheSource?: string } | undefined;
    if (!('_isAgentTrigger' in req) || req._isAgentTrigger !== true || user?.provider !== 'leaf') {
      return undefined;
    }
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success || !user?.id) return undefined;
    const input = parsed.data;
    const userId = user.id;
    const tenantId = resolveNativeRequestTenantId(req);
    const scope = { userId, ...(tenantId !== undefined && { tenantId }) };
    const unchanged = nativePrincipalGuard(req);
    const stored = await deps.store.getWorkspaceHandoff(scope, {
      queuedTurnId: input.agentContinuationAdmission.sourceId,
      conversationId: input.conversationId,
      claimId: input.agentContinuationAdmission.claimId,
      claimBy: input.agentContinuationAdmission.claimBy,
      admissionId: input.clientRequestId,
    });
    // Ordinary queued turns do not acquire a session from any other turn or login.
    if (stored === null) return undefined;
    const proof = handoffSchema.safeParse(stored);
    if (!proof.success) throw new FoundationError('SESSION_INVALID');
    const handoff = proof.data;
    const config = workspaceConfigSchema.parse(deps.getWorkspaceConfig(req) ?? {});
    if (
      !config.enabled ||
      isEphemeralAgentId(handoff.sourceAgentId) ||
      (config.masterAgentId !== undefined && config.masterAgentId !== handoff.sourceAgentId) ||
      handoff.sourceConversationId !== workspaceMasterConversationId(scope) ||
      (handoff.sourceConversationId === input.conversationId && handoff.todo === undefined)
    ) {
      throw new FoundationError('WORKSPACE_TARGET_CHANGED');
    }
    const sessionId = await bridge.resolveSessionReference(userId, handoff.leafSessionHash);
    const context = await bridge.context(userId, sessionId);
    if (context.riverUserId !== userId || context.leafUserId !== user.idOnTheSource) {
      throw new FoundationError('SESSION_INVALID');
    }
    const [ids, source, target] = await Promise.all([
      conversations.readableIds(context),
      deps.getConversation(userId, handoff.sourceConversationId),
      deps.getConversation(userId, input.conversationId),
    ]);
    // The DB proof fences workspaceAdmission at the purpose CAS. Later description edits do not cancel it.
    if (
      !source ||
      !target ||
      source.user !== userId ||
      target.user !== userId ||
      source.conversationId !== handoff.sourceConversationId ||
      target.conversationId !== input.conversationId ||
      (source.tenantId ?? undefined) !== tenantId ||
      (target.tenantId ?? undefined) !== tenantId ||
      !ids.includes(source.conversationId) ||
      !ids.includes(target.conversationId) ||
      source.workspaceRole !== 'master' ||
      source.agent_id !== handoff.sourceAgentId ||
      !isAgentsEndpoint(source.endpoint) ||
      !isAgentsEndpoint(target.endpoint) ||
      target.agent_id !== input.agent_id ||
      isEphemeralAgentId(input.agent_id) ||
      source.isArchived ||
      target.isArchived
    ) {
      throw new FoundationError('WORKSPACE_TARGET_CHANGED');
    }
    const verifyPermissions = async () => {
      if (
        handoff.todo !== undefined &&
        (!config.todoWake.enabled || !deps.canRunTodo || !(await deps.canRunTodo(req)))
      )
        throw new FoundationError('TODO_WAKE_PERMISSION_REVOKED');
      const allowed = await Promise.all([
        deps.canUseAgent(req, handoff.sourceAgentId),
        deps.canUseAgent(req, input.agent_id),
      ]);
      if (allowed.some((value) => value !== true)) {
        throw new FoundationError('WORKSPACE_AGENT_FORBIDDEN');
      }
    };
    if (!withVerifiedRoleSession) throw new FoundationError('LEAF_ROLE_SCOPE_UNAVAILABLE');
    await withVerifiedRoleSession(req, sessionId, verifyPermissions);
    if (!unchanged() || resolveNativeRequestTenantId(req) !== tenantId) {
      throw new FoundationError('SESSION_INVALID');
    }
    return sessionId;
  };
}
