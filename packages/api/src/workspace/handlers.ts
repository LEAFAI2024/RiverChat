import { createHash } from 'node:crypto';
import { workspaceConfigSchema } from 'librechat-data-provider';
import { logger, workspaceMasterConversationId } from '@librechat/data-schemas';
import type { TodoAgentExecution } from '@librechat/data-schemas';
import type { Request, RequestHandler, Response } from 'express';
import type { WorkspaceDependencies, WorkspaceScope, WorkspaceStore } from './service';
import type { AgentQueuedTurnHttpDeps } from '../agents/queuedTurnHttp';
import { createWorkspaceService, WorkspaceError } from './service';
import { getLeafRequestSessionId } from '../leaf/login/session';
import { createWorkspaceQueue } from './queue';
import { createWorkspacePort } from './tools';

export interface WorkspaceHandlerDependencies {
  isTodoWakeReady?: () => boolean;
  store: WorkspaceStore;
  getConfig: (req: Request) => unknown;
  getScope: (req: Request) => WorkspaceScope;
  readableIds?: (req: Request) => Promise<string[] | undefined>;
  canUseAgent: (req: Request, agentId: string) => Promise<boolean>;
  queueDependencies: (req: Request) => AgentQueuedTurnHttpDeps;
  runQueueStorage: <T>(operation: () => Promise<T>) => Promise<T>;
  captureConversation: (
    req: Request,
    res: Response,
    id: string,
    isNew: boolean,
    protocol: number,
  ) => Promise<boolean>;
}

function fail(res: Response, error: unknown) {
  if (error instanceof WorkspaceError) {
    res.status(error.status).json({ code: error.code });
    return;
  }
  logger.error('[workspace] operation failed', {
    kind: error instanceof Error ? error.name : typeof error,
  });
  res.status(503).json({ code: 'WORKSPACE_UNAVAILABLE' });
}

/** JWT middleware supplies these fields; avoid depending on global Passport augmentation. */
function requestUser(
  req: Request,
): { id?: string; provider?: string; createdAt?: unknown; tenantId?: unknown } | undefined {
  return req.user as
    | { id?: string; provider?: string; createdAt?: unknown; tenantId?: unknown }
    | undefined;
}

export function createWorkspaceHandlers(deps: WorkspaceHandlerDependencies): {
  settings: RequestHandler;
  ensureMaster: RequestHandler;
  list: RequestHandler;
  update: RequestHandler;
  dispatch: RequestHandler;
  installTools: RequestHandler;
  protectMaster: RequestHandler;
  bindTodoExecution: (
    req: Request,
    assignment?: { conversationId: string; descriptionRevision: number; agentId: string },
  ) => Promise<TodoAgentExecution>;
  bindTodoWakeExecution: (
    req: Request,
    res: Response,
    conversationId: string,
    agentId: string,
  ) => Promise<TodoAgentExecution>;
} {
  function service(req: Request) {
    const readableIds = deps.readableIds;
    if (!readableIds) throw new WorkspaceError('WORKSPACE_VISIBILITY_UNAVAILABLE', 503);
    const scope = deps.getScope(req);
    const config = workspaceConfigSchema.parse(deps.getConfig(req) ?? {});
    const queue = createWorkspaceQueue(
      { ...req.user, id: scope.userId, tenantId: scope.tenantId },
      deps.queueDependencies(req),
      (conversationId, clientRequestId) =>
        deps.store.getWorkspaceDispatchReceipt(scope, conversationId, clientRequestId),
      deps.runQueueStorage,
    );
    const dependencies: WorkspaceDependencies = {
      store: deps.store,
      scope,
      config,
      readableIds: () => readableIds(req),
      canUseAgent: (agentId) => deps.canUseAgent(req, agentId),
      sessionReference: () => {
        if (requestUser(req)?.provider !== 'leaf') return undefined;
        const sessionId = getLeafRequestSessionId(req);
        if (!sessionId) throw new WorkspaceError('LEAF_SESSION_REQUIRED', 401);
        return createHash('sha256').update(sessionId).digest('hex');
      },
      enqueue: queue.enqueue,
      replay: queue.replay,
    };
    return createWorkspaceService(dependencies);
  }
  async function bindTodoExecution(
    req: Request,
    assignment?: { conversationId: string; descriptionRevision: number; agentId: string },
  ): Promise<TodoAgentExecution> {
    const workspace = service(req);
    const config = workspaceConfigSchema.parse(deps.getConfig(req) ?? {});
    if (!config.todoWake.enabled) throw new WorkspaceError('TODO_WAKE_DISABLED', 503);
    if (!deps.isTodoWakeReady?.()) throw new WorkspaceError('TODO_WAKE_NOT_READY', 503);
    const master = await workspace.master(workspaceMasterConversationId(deps.getScope(req)));
    // Resolve during creation for actionable setup errors; due-time routing is renewed.
    await workspace.resolveWakeTarget(assignment);
    const created = requestUser(req)?.createdAt;
    let createdAt = NaN;
    if (created instanceof Date) createdAt = created.getTime();
    else if (typeof created === 'string') createdAt = Date.parse(created);
    if (!Number.isFinite(createdAt)) throw new WorkspaceError('TODO_PRINCIPAL_UNVERIFIED', 403);
    const identityTenantId = requestUser(req)?.tenantId;
    if (
      identityTenantId !== undefined &&
      (typeof identityTenantId !== 'string' || !identityTenantId.trim())
    )
      throw new WorkspaceError('TODO_PRINCIPAL_UNVERIFIED', 403);
    let leafSessionHash: string | undefined;
    if (requestUser(req)?.provider === 'leaf') {
      const sessionId = getLeafRequestSessionId(req);
      if (!sessionId) throw new WorkspaceError('LEAF_SESSION_REQUIRED', 401);
      leafSessionHash = createHash('sha256').update(sessionId).digest('hex');
    }
    return {
      channel: 'chat',
      masterAgentId: master.agentId,
      principalCreatedAt: new Date(createdAt).toISOString(),
      ...(identityTenantId !== undefined && { identityTenantId }),
      ...(assignment !== undefined && { assignment }),
      ...(leafSessionHash !== undefined && { leafSessionHash }),
    };
  }
  async function bindTodoWakeExecution(
    req: Request,
    res: Response,
    conversationId: string,
    agentId: string,
  ): Promise<TodoAgentExecution> {
    if (requestUser(req)?.provider !== 'leaf')
      throw new WorkspaceError('TODO_SPECIAL_AGENT_REQUIRED', 403);
    const specialAgentId = res.locals?.leafSpecialAgentId;
    if (typeof specialAgentId !== 'string' || specialAgentId.trim() === '')
      return bindTodoExecution(req);
    if (
      specialAgentId !== agentId ||
      req.body?.conversationId !== conversationId ||
      typeof agentId !== 'string' ||
      agentId.trim() === ''
    )
      throw new WorkspaceError('TODO_SPECIAL_AGENT_REQUIRED', 403);
    const workspace = service(req);
    const window = await workspace.visible(conversationId);
    if (window.agentId !== agentId) throw new WorkspaceError('WINDOW_AGENT_CHANGED');
    if (!window.lastResponseMessageId) throw new WorkspaceError('WINDOW_NOT_STARTED');
    return bindTodoExecution(req, {
      conversationId,
      descriptionRevision: window.descriptionRevision,
      agentId,
    });
  }
  const ensureMaster: RequestHandler = async (req, res) => {
    try {
      if (req.body?.agentId != null && typeof req.body.agentId !== 'string')
        throw new WorkspaceError('INVALID_MASTER_AGENT', 400);
      const conversation = await service(req).ensureMaster(req.body?.agentId);
      if (!(await deps.captureConversation(req, res, conversation.conversationId, true, 2))) return;
      res.json({ conversation });
    } catch (error) {
      fail(res, error);
    }
  };
  const list: RequestHandler = async (req, res) => {
    try {
      if (
        Object.keys(req.query).some((key) => !['search', 'cursor'].includes(key)) ||
        (req.query.search != null && typeof req.query.search !== 'string') ||
        (req.query.cursor != null && typeof req.query.cursor !== 'string')
      ) {
        throw new WorkspaceError('INVALID_WORKSPACE_QUERY', 400);
      }
      res.json(
        await service(req).list({
          search: req.query.search as string | undefined,
          cursor: req.query.cursor as string | undefined,
        }),
      );
    } catch (error) {
      fail(res, error);
    }
  };
  const update: RequestHandler = async (req, res) => {
    try {
      const result = await service(req).updateDescription(req.params.id, req.body);
      if (result.status !== 'updated') throw new WorkspaceError('WINDOW_DESCRIPTION_CHANGED');
      res.json({ conversation: result.conversation });
    } catch (error) {
      fail(res, error);
    }
  };
  const dispatch: RequestHandler = async (req, res) => {
    try {
      res.status(202).json(await service(req).dispatch(req.body));
    } catch (error) {
      fail(res, error);
    }
  };
  const installTools: RequestHandler = async (req, res, next) => {
    try {
      const config = workspaceConfigSchema.parse(deps.getConfig(req) ?? {});
      if (config.enabled && requestUser(req)?.id) {
        res.locals.leafTodoBindWakeExecution = (conversationId: string, agentId: string) =>
          bindTodoWakeExecution(req, res, conversationId, agentId);
      }
      if (
        !config.enabled ||
        !requestUser(req)?.id ||
        req.body?.conversationId !== workspaceMasterConversationId(deps.getScope(req))
      ) {
        next();
        return;
      }
      const coordinator = service(req);
      // Only the reserved identity reaches this read. LEAF authority is renewed
      // by captureConversation before execution and by the port on every call.
      const master = await deps.store.getWorkspaceConversation(
        deps.getScope(req),
        req.body.conversationId,
      );
      if (!master?.isMaster) throw new WorkspaceError('MASTER_REQUIRED', 403);
      if (req.body.agent_id !== master.agentId)
        throw new WorkspaceError('MASTER_AGENT_CHANGED', 403);
      res.locals.workspacePort = createWorkspacePort(coordinator, master.conversationId);
      next();
    } catch (error) {
      fail(res, error);
    }
  };
  const settings: RequestHandler = async (req, res) => {
    try {
      const config = workspaceConfigSchema.parse(deps.getConfig(req) ?? {});
      const scope = deps.getScope(req);
      const existing = config.enabled
        ? await deps.store.getWorkspaceConversation(scope, workspaceMasterConversationId(scope))
        : null;
      res.json({
        enabled: config.enabled,
        todoWakeEnabled:
          config.enabled && config.todoWake.enabled && deps.isTodoWakeReady?.() === true,
        masterAgentConfigured: Boolean(config.masterAgentId || existing?.agentId),
        maxDescriptionLength: config.maxDescriptionLength,
        maxDispatchLength: config.maxDispatchLength,
      });
    } catch (error) {
      fail(res, error);
    }
  };
  const protectMaster: RequestHandler = (req, res, next) => {
    try {
      const deleting = req.method === 'DELETE';
      const archiving =
        req.method === 'POST' && req.path === '/archive' && req.body?.arg?.isArchived === true;
      if (
        (deleting || archiving) &&
        req.body?.arg?.conversationId === workspaceMasterConversationId(deps.getScope(req))
      ) {
        throw new WorkspaceError('MASTER_CONVERSATION_PROTECTED');
      }
      next();
    } catch (error) {
      fail(res, error);
    }
  };
  return {
    settings,
    ensureMaster,
    list,
    update,
    dispatch,
    installTools,
    protectMaster,
    bindTodoExecution,
    bindTodoWakeExecution,
  };
}
