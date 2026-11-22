import { tenantStorage, runAsSystem } from '@librechat/data-schemas';
import { PermissionTypes, Permissions, workspaceConfigSchema } from 'librechat-data-provider';
import type { AppConfig, TodoWakePrincipal } from '@librechat/data-schemas';
import type { TodoExecutionDependencies, TodoExecutionRuntime, TodoWakeRole } from './runtime';
import type { TerminalHostActionHandler } from '../stream/GenerationJobManager';
import type { GetAppConfigOptions } from '../app/service';
import { createTodoExecutionRuntime } from './runtime';

export interface TodoWakeHostDependencies {
  store: TodoExecutionDependencies['store'];
  workspaceStore: TodoExecutionDependencies['workspaceStore'];
  namespaceAuthority: TodoExecutionDependencies['namespaceAuthority'];
  getRoleByName: (role: string) => Promise<TodoWakeRole | null | undefined>;
  getAgentResourceId: (id: string) => Promise<string | null>;
  isPrincipalActive: TodoExecutionDependencies['isPrincipalActive'];
  loadConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
  canViewAgent: (user: TodoWakePrincipal, resourceId: string) => Promise<boolean>;
  resolveLeafAuthority: TodoExecutionDependencies['resolveLeafAuthority'];
  queueDependencies: TodoExecutionDependencies['queueDependencies'];
  getQueuedTurn: TodoExecutionDependencies['getQueuedTurn'];
  getGeneration: TodoExecutionDependencies['getGeneration'];
  onGenerationSettled: (listener: () => void) => () => void;
  registerShutdown: (stop: () => Promise<void>) => void;
  reportFailure: (metadata: { todoId?: string; code: string }) => void;
}

/** Lifecycle policy stays in TS; the server injects its existing service adapters. */
export function createTodoWakeHost(deps: TodoWakeHostDependencies): {
  initializeTodoWake: () => Promise<void>;
  isTodoWakeReady: () => boolean;
  recordTodoWakeTerminal: TerminalHostActionHandler;
  withTodoWakeTerminal: (existing: TerminalHostActionHandler) => TerminalHostActionHandler;
} {
  let runtime: TodoExecutionRuntime | undefined;
  let unsubscribe: (() => void) | undefined;
  const identity = async <T>(user: TodoWakePrincipal, operation: () => Promise<T>): Promise<T> =>
    tenantStorage.run(
      { userId: user.id, ...(user.tenantId !== undefined && { tenantId: user.tenantId }) },
      operation,
    );

  async function initializeTodoWake(): Promise<void> {
    if (runtime) return;
    const candidate = createTodoExecutionRuntime({
      store: deps.store,
      workspaceStore: deps.workspaceStore,
      namespaceAuthority: deps.namespaceAuthority,
      getConfig: async (user) => {
        const load = async () =>
          workspaceConfigSchema.parse(
            (
              await deps.loadConfig(
                user && {
                  userId: user.id,
                  role: user.role,
                  tenantId: user.tenantId,
                  idOnTheSource: user.idOnTheSource,
                  failClosed: true,
                },
              )
            )?.config?.workspace ?? {},
          );
        return user ? identity(user, load) : load();
      },
      getRoleByName: (role, user) => identity(user, async () => await deps.getRoleByName(role)),
      isPrincipalActive: deps.isPrincipalActive,
      agentAccess: (id, user) =>
        identity(user, async () => {
          const role = await deps.getRoleByName(user.role);
          if (role?.permissions?.[PermissionTypes.AGENTS]?.[Permissions.USE] !== true)
            return 'forbidden';
          const resourceId = await deps.getAgentResourceId(id);
          if (resourceId === null) return 'missing';
          return (await deps.canViewAgent(user, resourceId)) ? 'ok' : 'forbidden';
        }),
      resolveLeafAuthority: deps.resolveLeafAuthority,
      runSystem: runAsSystem,
      runNative: (user, todo, operation) =>
        tenantStorage.run(
          {
            userId: user.id,
            ...(user.tenantId !== undefined && { tenantId: user.tenantId }),
            nativeDataScope:
              todo.scope.tenantId === undefined
                ? { kind: 'absent' }
                : { kind: 'tenant', tenantId: todo.scope.tenantId },
          },
          operation,
        ),
      queueDependencies: deps.queueDependencies,
      getQueuedTurn: deps.getQueuedTurn,
      getGeneration: deps.getGeneration,
      reportError: (error, todoId) =>
        deps.reportFailure({
          todoId,
          code:
            error != null &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string' &&
            /^[A-Z0-9_]{1,96}$/.test(error.code)
              ? error.code
              : 'TODO_WAKE_FAILED',
        }),
    });
    if (!(await candidate.initialize())) return;
    runtime = candidate;
    unsubscribe = deps.onGenerationSettled(() => runtime?.notify());
    deps.registerShutdown(async () => {
      unsubscribe?.();
      const stopping = runtime;
      runtime = undefined;
      await stopping?.stop();
    });
  }

  // The existing durable terminal-host outbox retries before generation cleanup.
  const recordTodoWakeTerminal: TerminalHostActionHandler = async (streamId, job) => {
    const deliveryKey = job.queuedTurnDeliveryKey ?? job.agentEventDeliveryKey;
    if (!deliveryKey) return;
    if (job.status !== 'complete' && job.status !== 'error' && job.status !== 'aborted')
      throw new Error('TODO_WAKE_TERMINAL_STATUS_INVALID');
    const status = job.status;
    await runAsSystem(
      async () =>
        await deps.store.recordTodoWakeTerminal({
          streamId,
          userId: job.userId,
          identityTenantId: job.tenantId,
          conversationId: job.conversationId ?? streamId,
          generationCreatedAt: job.createdAt,
          deliveryKey,
          status,
          now: new Date(),
        }),
    );
  };
  return {
    initializeTodoWake,
    isTodoWakeReady: () => runtime !== undefined,
    recordTodoWakeTerminal,
    withTodoWakeTerminal:
      (existing) =>
      async (...args) => {
        await existing(...args);
        await recordTodoWakeTerminal(...args);
      },
  };
}
