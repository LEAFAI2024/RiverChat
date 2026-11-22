import { AsyncLocalStorage } from 'node:async_hooks';
import { workspaceMasterConversationId } from '@librechat/data-schemas';
import {
  workspaceConfigSchema,
  leafFeaturePermissionsSchema,
  PermissionTypes,
} from 'librechat-data-provider';
import type {
  TodoWakeMethods,
  TodoWakeRecord,
  TodoWakePrincipal,
  WorkspaceMethods,
} from '@librechat/data-schemas';
import type { AgentQueuedTurnRecord } from '@librechat/data-schemas';
import type { WorkspaceConfig } from 'librechat-data-provider';
import type { LeafNativeNamespaceAuthority } from '../leaf/login/namespace';
import type { AgentQueuedTurnHttpDeps } from '../agents/queuedTurnHttp';
import type { WorkspaceService } from '../workspace/service';
import type { GenerationJob } from '../types/stream';
import type { TodoWakeProducer } from './producer';
import { createWorkspaceService, WorkspaceError } from '../workspace/service';
import { encodeWorkspaceInstruction } from '../workspace/instruction';
import { createWorkspaceQueue } from '../workspace/queue';
import { createTodoWakeProducer } from './producer';

export interface TodoWakeRole {
  permissions?: {
    [PermissionTypes.LEAF_TODOS]?: unknown;
    [PermissionTypes.AGENTS]?: { [key: string]: boolean | undefined };
  };
}

export type TodoWakeQueuedReceipt = Pick<
  AgentQueuedTurnRecord,
  'queuedTurnId' | 'conversationId' | 'agentId' | 'workspaceHandoff' | 'terminalReceipt'
>;

export interface TodoExecutionDependencies {
  store: TodoWakeMethods;
  workspaceStore: WorkspaceMethods;
  getConfig: (user?: TodoWakePrincipal) => Promise<WorkspaceConfig>;
  getRoleByName: (
    role: string,
    user: TodoWakePrincipal,
  ) => Promise<TodoWakeRole | null | undefined>;
  getQueuedTurn: (todo: TodoWakeRecord) => Promise<TodoWakeQueuedReceipt | null>;
  getGeneration: (id: string) => Promise<GenerationJob | undefined>;
  namespaceAuthority: LeafNativeNamespaceAuthority;
  isPrincipalActive: (id: string) => Promise<boolean>;
  agentAccess: (id: string, user: TodoWakePrincipal) => Promise<'ok' | 'missing' | 'forbidden'>;
  resolveLeafAuthority: (
    userId: string,
    sessionHash: string,
  ) => Promise<{
    leafUserId: string;
    readableConversationIds: string[];
  }>;
  runSystem: <T>(operation: () => Promise<T>) => Promise<T>;
  runNative: <T>(
    user: TodoWakePrincipal,
    todo: TodoWakeRecord,
    operation: () => Promise<T>,
  ) => Promise<T>;
  queueDependencies: (
    user: TodoWakePrincipal,
    checkAccess: NonNullable<AgentQueuedTurnHttpDeps['checkAgentAccess']>,
  ) => AgentQueuedTurnHttpDeps;
  reportError: (error: unknown, todoId?: string) => void;
}

interface ExecutionContext {
  user: TodoWakePrincipal;
  workspace: WorkspaceService;
  queue: ReturnType<typeof createWorkspaceQueue>;
}

export interface TodoExecutionRuntime {
  initialize: () => Promise<boolean>;
  stop: () => Promise<void>;
  notify: (dueAt?: Date) => void;
}

export function createTodoExecutionRuntime(deps: TodoExecutionDependencies): TodoExecutionRuntime {
  const context = new AsyncLocalStorage<ExecutionContext>();
  let producer: TodoWakeProducer | undefined;

  async function authorize(todo: TodoWakeRecord): Promise<TodoWakePrincipal> {
    // Structured work continuation needs its official resource authority. The
    // instruction-only MVP cannot treat a role grant as Task/Group permission.
    if (todo.requiresWorkAuthority)
      throw new WorkspaceError('TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE', 503);
    const user = await deps.runSystem(() => deps.store.getTodoWakePrincipal(todo.scope.userId));
    if (!user || !(await deps.isPrincipalActive(user.id)))
      throw new WorkspaceError('TODO_WAKE_PRINCIPAL_INACTIVE', 403);
    if (
      user.createdAt !== todo.execution.principalCreatedAt ||
      user.tenantId !== todo.execution.identityTenantId
    )
      throw new WorkspaceError('TODO_WAKE_PRINCIPAL_CHANGED', 403);
    const override = await deps.namespaceAuthority.resolve({
      nativeUserId: user.id,
      provider: user.provider,
      createdAt: user.createdAt,
      ...(user.idOnTheSource !== undefined && { idOnTheSource: user.idOnTheSource }),
      ...(user.tenantId !== undefined && { tenantId: user.tenantId }),
    });
    let tenantId = user.tenantId;
    if (override?.kind === 'absent') tenantId = undefined;
    else if (override?.kind === 'tenant') tenantId = override.tenantId;
    if (tenantId !== todo.scope.tenantId)
      throw new WorkspaceError('TODO_WAKE_NAMESPACE_CHANGED', 403);
    const [config, role] = await Promise.all([
      deps.getConfig(user),
      deps.getRoleByName(user.role, user),
    ]);
    const permissions = leafFeaturePermissionsSchema.safeParse(
      role?.permissions?.[PermissionTypes.LEAF_TODOS],
    );
    if (!config.enabled || !config.todoWake.enabled)
      throw new WorkspaceError('TODO_WAKE_DISABLED', 503);
    if (!permissions.success || !permissions.data.USE || !permissions.data.CREATE)
      throw new WorkspaceError('TODO_WAKE_PERMISSION_REVOKED', 403);
    if (user.provider === 'leaf') {
      if (!todo.execution.leafSessionHash) throw new WorkspaceError('LEAF_SESSION_REQUIRED', 401);
      const authority = await deps.resolveLeafAuthority(user.id, todo.execution.leafSessionHash);
      if (!user.idOnTheSource || authority.leafUserId !== user.idOnTheSource)
        throw new WorkspaceError('TODO_WAKE_PRINCIPAL_CHANGED', 403);
    }
    return user;
  }

  function current(): ExecutionContext {
    const value = context.getStore();
    if (!value) throw new WorkspaceError('TODO_WAKE_CONTEXT_MISSING', 503);
    return value;
  }

  return {
    initialize: async () => {
      if (producer) return true;
      const config = workspaceConfigSchema.parse(await deps.getConfig());
      if (!config.enabled || !config.todoWake.enabled) return false;
      producer = createTodoWakeProducer({
        store: deps.store,
        now: () => new Date(),
        config: config.todoWake,
        enumerate: deps.runSystem,
        runScoped: async (todo, operation) => {
          const user = await authorize(todo);
          return deps.runNative(user, todo, async () => {
            const canUseAgent = async (agentId: string) =>
              (await deps.agentAccess(agentId, user)) === 'ok';
            const queue = createWorkspaceQueue(
              {
                id: user.id,
                ...(todo.scope.tenantId !== undefined && { tenantId: todo.scope.tenantId }),
              },
              deps.queueDependencies(
                user,
                async (run) => typeof run.agentId === 'string' && (await canUseAgent(run.agentId)),
              ),
              (conversationId, clientRequestId) =>
                deps.workspaceStore.getWorkspaceDispatchReceipt(
                  todo.scope,
                  conversationId,
                  clientRequestId,
                ),
              deps.runSystem,
            );
            const workspace = createWorkspaceService({
              store: deps.workspaceStore,
              scope: todo.scope,
              config: await deps.getConfig(user),
              readableIds: async () => {
                if (user.provider !== 'leaf') return undefined;
                if (!todo.execution.leafSessionHash)
                  throw new WorkspaceError('LEAF_SESSION_REQUIRED', 401);
                return (await deps.resolveLeafAuthority(user.id, todo.execution.leafSessionHash))
                  .readableConversationIds;
              },
              canUseAgent,
              enqueue: queue.enqueue,
              replay: queue.replay,
            });
            return context.run({ user, workspace, queue }, operation);
          });
        },
        isPrincipalActive: (todo) => deps.isPrincipalActive(todo.scope.userId),
        resolveDestination: (todo) => {
          const assignment = todo.execution.assignment;
          if (assignment === undefined) return current().workspace.resolveWakeTarget();
          if (!assignment.agentId)
            throw new WorkspaceError('TODO_SPECIAL_AGENT_BINDING_REQUIRED', 409);
          return current().workspace.resolveWakeTarget({
            conversationId: assignment.conversationId,
            descriptionRevision: assignment.descriptionRevision,
            agentId: assignment.agentId,
          });
        },
        publish: async (todo, signal) => {
          if (signal.aborted) throw new WorkspaceError('TODO_WAKE_STOPPING', 503);
          const { workspace, queue } = current();
          const masterId = workspaceMasterConversationId(todo.scope);
          const master = await workspace.master(masterId);
          if (!todo.execution.masterAgentId || master.agentId !== todo.execution.masterAgentId)
            throw new WorkspaceError('TODO_WAKE_MASTER_CHANGED', 409);
          // A durable retry keeps the reserved branch, identity and instruction. The
          // existing queue owns current Agent, purpose and exact-session admission checks.
          const text = encodeWorkspaceInstruction(
            {
              sourceConversationId: masterId,
              sourceAgentId: master.agentId,
              targetConversationId: todo.occurrence.conversationId,
              descriptionRevision: todo.occurrence.descriptionRevision,
            },
            `Scheduled To-Do ${todo.id}; occurrence ${todo.occurrence.id}.\n${todo.instruction}`,
          );
          const result = await queue.enqueue({
            conversationId: todo.occurrence.conversationId,
            parentMessageId: todo.occurrence.parentMessageId,
            text,
            clientRequestId: todo.occurrence.clientRequestId,
            workspaceHandoff: {
              sourceConversationId: masterId,
              sourceAgentId: master.agentId,
              descriptionRevision: todo.occurrence.descriptionRevision,
              ...(todo.execution.leafSessionHash !== undefined && {
                leafSessionHash: todo.execution.leafSessionHash,
              }),
              todo: { id: todo.id, occurrenceId: todo.occurrence.id },
            },
          });
          return { queuedTurnId: result.receipt.queuedTurnId };
        },
        inspect: async (todo) => {
          const turn = await deps.runSystem(() => deps.getQueuedTurn(todo));
          const occurrence = todo.occurrence;
          if (
            !turn ||
            turn.queuedTurnId !== occurrence.queuedTurnId ||
            turn.conversationId !== occurrence.conversationId ||
            turn.agentId !== occurrence.agentId ||
            turn.workspaceHandoff?.todo?.id !== todo.id ||
            turn.workspaceHandoff.todo.occurrenceId !== occurrence.id
          )
            throw new WorkspaceError('TODO_WAKE_RECEIPT_INVALID', 503);
          const receipt = turn.terminalReceipt;
          if (!receipt) return; // Still in the durable queue; never republish it.
          let phase: 'admitted' | 'waiting' | 'completed' | 'failed';
          let failureCode: string | undefined;
          if (receipt.outcome !== 'admitted') {
            phase = 'failed';
            failureCode =
              receipt.outcome === 'cancelled' ? 'TODO_WAKE_CANCELLED' : 'TODO_WAKE_QUEUE_FAILED';
          } else {
            if (!receipt.generationId || !Number.isSafeInteger(receipt.generationCreatedAt))
              throw new WorkspaceError('TODO_WAKE_GENERATION_RECEIPT_INVALID', 503);
            const job = await deps.getGeneration(receipt.generationId);
            if (
              !job ||
              job.createdAt !== receipt.generationCreatedAt ||
              job.metadata.userId !== todo.scope.userId ||
              job.metadata.tenantId !== current().user.tenantId ||
              job.metadata.conversationId !== occurrence.conversationId
            ) {
              phase = 'failed';
              failureCode = 'TODO_WAKE_GENERATION_EVIDENCE_UNAVAILABLE';
            } else if (job.status === 'complete') phase = 'completed';
            else if (job.status === 'requires_action') phase = 'waiting';
            else if (job.status === 'running') phase = 'admitted';
            else {
              phase = 'failed';
              failureCode =
                job.status === 'aborted' ? 'TODO_WAKE_ABORTED' : 'TODO_WAKE_EXECUTION_FAILED';
            }
          }
          if (phase === occurrence.phase && failureCode === occurrence.failureCode) return;
          const recorded = await deps.runSystem(() =>
            deps.store.recordTodoWakeProgress({
              scope: todo.scope,
              id: todo.id,
              occurrenceId: occurrence.id,
              queuedTurnId: turn.queuedTurnId,
              phase,
              failureCode,
              now: new Date(),
            }),
          );
          if (!recorded) throw new WorkspaceError('TODO_WAKE_PROGRESS_FENCED', 409);
        },
        reportError: deps.reportError,
      });
      await producer.start();
      return true;
    },
    notify: (dueAt) => producer?.notify(dueAt),
    stop: async () => {
      await producer?.stop();
      producer = undefined;
    },
  };
}
