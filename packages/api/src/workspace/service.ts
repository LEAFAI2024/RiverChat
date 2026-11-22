import { createHash } from 'node:crypto';
import { workspaceMasterConversationId } from '@librechat/data-schemas';
import {
  isEphemeralAgentId,
  workspaceConfigSchema,
  workspaceDescriptionSchema,
  workspaceDispatchSchema,
} from 'librechat-data-provider';
import type {
  WorkspaceConfig,
  WorkspaceConversation,
  WorkspaceDispatchResult,
  WorkspacePage,
} from 'librechat-data-provider';
import type {
  WorkspaceHandoff,
  WorkspaceMethods,
  WorkspaceScope as StoredWorkspaceScope,
} from '@librechat/data-schemas';
import { encodeWorkspaceInstruction } from './instruction';

export type WorkspaceScope = StoredWorkspaceScope;
export type WorkspaceWindow = WorkspaceConversation & { lastResponseMessageId?: string };
export interface WorkspaceWakeAssignment {
  conversationId: string;
  descriptionRevision: number;
  /** Server-bound fixed Special Agent identity. Arbitrary conversations cannot be wake targets. */
  agentId: string;
}
export type WorkspaceWakeRoute = {
  destination: 'assigned' | 'master';
  reason: 'assigned' | 'unassigned';
  window: WorkspaceWindow & { agentId: string; lastResponseMessageId: string };
};
export type WorkspaceStore = Pick<
  WorkspaceMethods,
  | 'getWorkspaceDispatchReceipt'
  | 'ensureMasterConversation'
  | 'getWorkspaceConversation'
  | 'listWorkspaceConversations'
  | 'updateWorkspaceDescription'
>;
export class WorkspaceError extends Error {
  constructor(
    readonly code: string,
    readonly status = 409,
  ) {
    super(code);
    this.name = 'WorkspaceError';
  }
}
export interface WorkspaceDependencies {
  store: WorkspaceStore;
  scope: WorkspaceScope;
  config: WorkspaceConfig;
  readableIds: () => Promise<string[] | undefined>;
  canUseAgent: (agentId: string) => Promise<boolean>;
  sessionReference?: () => string | undefined;
  replay?: (input: {
    conversationId: string;
    sourceConversationId: string;
    descriptionRevision: number;
    instruction: string;
    clientRequestId: string;
  }) => Promise<WorkspaceDispatchResult | undefined>;
  enqueue: (input: {
    conversationId: string;
    parentMessageId: string;
    text: string;
    clientRequestId: string;
    workspaceHandoff: WorkspaceHandoff;
  }) => Promise<WorkspaceDispatchResult>;
}

export interface WorkspaceService {
  visible: (id: string) => Promise<WorkspaceWindow>;
  master: (id: string) => Promise<WorkspaceWindow & { agentId: string }>;
  resolveWakeTarget: (assignment?: WorkspaceWakeAssignment) => Promise<WorkspaceWakeRoute>;
  ensureMaster: (requestedAgentId?: string) => Promise<WorkspaceConversation>;
  list: (input?: { search?: string; cursor?: string }) => Promise<WorkspacePage>;
  updateDescription: (
    id: string,
    raw: unknown,
  ) => Promise<{ status: 'updated'; conversation: WorkspaceConversation }>;
  dispatch: (raw: unknown) => Promise<WorkspaceDispatchResult>;
}

export function createWorkspaceService(deps: WorkspaceDependencies): WorkspaceService {
  const config = workspaceConfigSchema.parse(deps.config);
  function enabled() {
    if (!config.enabled) throw new WorkspaceError('WORKSPACE_DISABLED', 503);
    if (!deps.scope.userId) throw new WorkspaceError('AUTH_REQUIRED', 401);
  }
  async function visible(id: string): Promise<WorkspaceWindow> {
    enabled();
    const ids = await deps.readableIds();
    if (ids != null && !ids.includes(id)) throw new WorkspaceError('WINDOW_NOT_FOUND', 404);
    const window = await deps.store.getWorkspaceConversation(deps.scope, id);
    if (!window) throw new WorkspaceError('WINDOW_NOT_FOUND', 404);
    return window;
  }
  async function master(id: string): Promise<WorkspaceWindow & { agentId: string }> {
    const window = await visible(id);
    if (!window.isMaster) throw new WorkspaceError('MASTER_REQUIRED', 403);
    if (config.masterAgentId != null && window.agentId !== config.masterAgentId)
      throw new WorkspaceError('MASTER_AGENT_CHANGED', 403);
    if (
      !window.agentId ||
      window.agentId.length > 256 ||
      isEphemeralAgentId(window.agentId) ||
      !(await deps.canUseAgent(window.agentId))
    ) {
      throw new WorkspaceError('MASTER_AGENT_FORBIDDEN', 403);
    }
    return { ...window, agentId: window.agentId };
  }
  async function masterWakeRoute(
    reason: Exclude<WorkspaceWakeRoute['reason'], 'assigned'>,
  ): Promise<WorkspaceWakeRoute> {
    const window = await master(workspaceMasterConversationId(deps.scope));
    if (!window.lastResponseMessageId) throw new WorkspaceError('MASTER_NOT_STARTED');
    const renewed = await visible(window.conversationId);
    if (
      !renewed.isMaster ||
      renewed.agentId !== window.agentId ||
      renewed.descriptionRevision !== window.descriptionRevision ||
      renewed.lastResponseMessageId !== window.lastResponseMessageId
    ) {
      throw new WorkspaceError('WINDOW_CHANGED');
    }
    return {
      destination: 'master',
      reason,
      window: { ...window, lastResponseMessageId: window.lastResponseMessageId },
    };
  }
  return {
    visible,
    master,
    /** Selects a current destination only. The worker must fence its source occurrence
     * and revalidate this window at durable queue admission; selection is not execution. */
    resolveWakeTarget: async (
      assignment?: WorkspaceWakeAssignment,
    ): Promise<WorkspaceWakeRoute> => {
      enabled();
      if (assignment === undefined) return masterWakeRoute('unassigned');
      const parsed = workspaceDispatchSchema
        .pick({ targetConversationId: true, descriptionRevision: true })
        .safeParse({
          targetConversationId: assignment.conversationId,
          descriptionRevision: assignment.descriptionRevision,
        });
      if (!parsed.success) throw new WorkspaceError('INVALID_WAKE_ASSIGNMENT', 400);
      const strictAgentId = assignment.agentId;
      if (
        typeof strictAgentId !== 'string' ||
        strictAgentId.trim() === '' ||
        strictAgentId.length > 256
      )
        throw new WorkspaceError('INVALID_WAKE_ASSIGNMENT', 400);
      // A visibility denial is not evidence of deletion and must not reroute work.
      const ids = await deps.readableIds();
      if (ids != null && !ids.includes(assignment.conversationId))
        throw new WorkspaceError('WINDOW_NOT_FOUND', 404);
      const window = await deps.store.getWorkspaceConversation(
        deps.scope,
        assignment.conversationId,
      );
      if (!window) {
        throw new WorkspaceError('WINDOW_NOT_FOUND', 404);
      }
      if (window.isMaster && window.conversationId !== workspaceMasterConversationId(deps.scope))
        throw new WorkspaceError('MASTER_IDENTITY_CONFLICT');
      if (window.isMaster || window.agentId !== strictAgentId)
        throw new WorkspaceError('WINDOW_AGENT_CHANGED');
      if (window.descriptionRevision !== assignment.descriptionRevision) {
        throw new WorkspaceError('WINDOW_CHANGED');
      }
      const agentWindow = window.isMaster ? await master(window.conversationId) : window;
      if (
        agentWindow.descriptionRevision !== window.descriptionRevision ||
        agentWindow.agentId !== window.agentId ||
        agentWindow.lastResponseMessageId !== window.lastResponseMessageId
      ) {
        throw new WorkspaceError('WINDOW_CHANGED');
      }
      if (!agentWindow.agentId || isEphemeralAgentId(agentWindow.agentId))
        throw new WorkspaceError('WINDOW_AGENT_UNSUPPORTED', 501);
      if (!(await deps.canUseAgent(agentWindow.agentId)))
        throw new WorkspaceError('WINDOW_AGENT_FORBIDDEN', 403);
      if (!agentWindow.lastResponseMessageId) throw new WorkspaceError('WINDOW_NOT_STARTED');
      const renewed = await visible(window.conversationId);
      if (
        renewed.descriptionRevision !== agentWindow.descriptionRevision ||
        renewed.agentId !== agentWindow.agentId ||
        renewed.isMaster !== agentWindow.isMaster ||
        renewed.lastResponseMessageId !== agentWindow.lastResponseMessageId
      ) {
        throw new WorkspaceError('WINDOW_CHANGED');
      }
      return {
        destination: window.isMaster ? 'master' : 'assigned',
        reason: 'assigned',
        window: {
          ...agentWindow,
          agentId: agentWindow.agentId,
          lastResponseMessageId: agentWindow.lastResponseMessageId,
        },
      };
    },
    ensureMaster: async (requestedAgentId?: string) => {
      enabled();
      if (
        requestedAgentId != null &&
        (typeof requestedAgentId !== 'string' ||
          !requestedAgentId.trim() ||
          requestedAgentId.length > 256)
      )
        throw new WorkspaceError('INVALID_MASTER_AGENT', 400);
      const existing = await deps.store.getWorkspaceConversation(
        deps.scope,
        workspaceMasterConversationId(deps.scope),
      );
      if (existing != null && !existing.isMaster)
        throw new WorkspaceError('MASTER_IDENTITY_CONFLICT');
      if (config.masterAgentId && existing?.agentId && config.masterAgentId !== existing.agentId)
        throw new WorkspaceError('MASTER_AGENT_CHANGED');
      if (
        requestedAgentId &&
        ((config.masterAgentId && requestedAgentId !== config.masterAgentId) ||
          (existing?.agentId && requestedAgentId !== existing.agentId))
      )
        throw new WorkspaceError('MASTER_AGENT_CHANGED');
      const agentId = existing?.agentId ?? config.masterAgentId ?? requestedAgentId;
      if (!agentId || isEphemeralAgentId(agentId))
        throw new WorkspaceError('MASTER_AGENT_REQUIRED', 503);
      if (!(await deps.canUseAgent(agentId)))
        throw new WorkspaceError('MASTER_AGENT_FORBIDDEN', 403);
      const conversation = await deps.store.ensureMasterConversation(deps.scope, {
        agentId,
        title: 'LEAF Assistant',
      });
      if (conversation.agentId !== agentId) throw new WorkspaceError('MASTER_AGENT_CHANGED');
      return conversation;
    },
    list: async (input: { search?: string; cursor?: string } = {}): Promise<WorkspacePage> => {
      enabled();
      if ((input.search?.length ?? 0) > 200 || (input.cursor?.length ?? 0) > 256) {
        throw new WorkspaceError('INVALID_WORKSPACE_QUERY', 400);
      }
      const before = await deps.readableIds();
      const result = await deps.store.listWorkspaceConversations(deps.scope, {
        ...input,
        limit: config.pageSize,
        allowedConversationIds: before,
      });
      const after = await deps.readableIds();
      if (JSON.stringify(before) !== JSON.stringify(after))
        throw new WorkspaceError('WORKSPACE_ACCESS_CHANGED', 403);
      return result;
    },
    updateDescription: async (id: string, raw: unknown) => {
      const parsed = workspaceDescriptionSchema.safeParse(raw);
      if (!parsed.success || parsed.data.description.length > config.maxDescriptionLength)
        throw new WorkspaceError('INVALID_WINDOW_DESCRIPTION', 400);
      await visible(id);
      const result = await deps.store.updateWorkspaceDescription(
        deps.scope,
        id,
        parsed.data.description,
        parsed.data.revision,
      );
      if (result.status === 'not_found') throw new WorkspaceError('WINDOW_NOT_FOUND', 404);
      if (result.status === 'conflict') throw new WorkspaceError('WINDOW_DESCRIPTION_CHANGED');
      await visible(id);
      return result;
    },
    dispatch: async (raw: unknown): Promise<WorkspaceDispatchResult> => {
      const parsed = workspaceDispatchSchema.safeParse(raw);
      if (!parsed.success || parsed.data.instruction.length > config.maxDispatchLength)
        throw new WorkspaceError('INVALID_WORKSPACE_DISPATCH', 400);
      const input = parsed.data;
      enabled();
      if (input.sourceConversationId !== workspaceMasterConversationId(deps.scope))
        throw new WorkspaceError('MASTER_REQUIRED', 403);
      if (input.targetConversationId === input.sourceConversationId)
        throw new WorkspaceError('MASTER_SELF_DISPATCH', 400);
      // Receipt disclosure retains current LEAF visibility and exact native owner scope,
      // but does not require an archived target to remain executable.
      const ids = await deps.readableIds();
      if (
        ids != null &&
        (!ids.includes(input.sourceConversationId) || !ids.includes(input.targetConversationId))
      )
        throw new WorkspaceError('WINDOW_NOT_FOUND', 404);
      const requestId = `master:${createHash('sha256')
        .update(
          JSON.stringify([
            deps.scope,
            input.sourceConversationId,
            input.targetConversationId,
            input.clientRequestId,
          ]),
        )
        .digest('hex')}`;
      const replay = await deps.replay?.({
        conversationId: input.targetConversationId,
        sourceConversationId: input.sourceConversationId,
        descriptionRevision: input.descriptionRevision,
        instruction: input.instruction,
        clientRequestId: requestId,
      });
      if (replay != null) return replay;
      const admittedMaster = await master(input.sourceConversationId);
      const target = await visible(input.targetConversationId);
      if (target.descriptionRevision !== input.descriptionRevision)
        throw new WorkspaceError('WINDOW_DESCRIPTION_CHANGED');
      if (!target.agentId || isEphemeralAgentId(target.agentId))
        throw new WorkspaceError('WINDOW_AGENT_UNSUPPORTED', 501);
      if (!(await deps.canUseAgent(target.agentId)))
        throw new WorkspaceError('WINDOW_AGENT_FORBIDDEN', 403);
      if (!target.lastResponseMessageId) throw new WorkspaceError('WINDOW_NOT_STARTED');
      // The immutable dispatch identity remains stable across transport retries.
      const text = encodeWorkspaceInstruction(
        {
          sourceConversationId: admittedMaster.conversationId,
          sourceAgentId: admittedMaster.agentId,
          targetConversationId: target.conversationId,
          descriptionRevision: input.descriptionRevision,
        },
        input.instruction,
      );
      // Renew visibility immediately before entering the existing durable queue.
      await visible(target.conversationId);
      const leafSessionHash = deps.sessionReference?.();
      return deps.enqueue({
        conversationId: target.conversationId,
        parentMessageId: target.lastResponseMessageId,
        text,
        clientRequestId: requestId,
        workspaceHandoff: {
          sourceConversationId: admittedMaster.conversationId,
          sourceAgentId: admittedMaster.agentId,
          descriptionRevision: input.descriptionRevision,
          ...(leafSessionHash != null && { leafSessionHash }),
        },
      });
    },
  };
}
