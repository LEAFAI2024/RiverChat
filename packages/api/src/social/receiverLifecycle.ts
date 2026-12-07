export type AgentReceiver = {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  isReady: () => boolean;
};

type Agent = { id: string; tenantId: string };
type Selector = { agentId: string; tenantId: string };
export type AgentReceiverStatus = {
  inventoryValid: boolean;
  saved: number;
  started: number;
  ready: number;
};

export type AgentReceiverFailureStage =
  | 'CONFIG_LOAD'
  | 'CONFIG_VALIDATION'
  | 'LIFECYCLE_START'
  | 'LIFECYCLE_REFRESH'
  | 'AGENT_START';

const safeReceiverFailureCodes = new Set([
  'SOCIAL_OPENIM_AGENT_RECEIVER_CONFIG_INVALID',
  'OPENIM_AGENT_RECEIVER_CONFIG_INVALID',
  'OPENIM_AGENT_LIFECYCLE_CONFIG_INVALID',
  'OPENIM_AGENT_LIFECYCLE_FAILED',
  'OPENIM_AGENT_RECEIVER_SESSION_UNCONFIRMED',
  'OPENIM_AGENT_RECEIVER_PROTOCOL_PIPE_MISSING',
  'OPENIM_AGENT_RECEIVER_START_TIMEOUT',
  'OPENIM_AGENT_RECEIVER_SPAWN_FAILED',
  'OPENIM_AGENT_RECEIVER_START_FAILED',
  'OPENIM_AGENT_RECEIVER_EXITED_DURING_SDK_INIT',
  'OPENIM_AGENT_RECEIVER_EXITED_DURING_LOGIN',
  'OPENIM_AGENT_RECEIVER_EXITED_DURING_WEBSOCKET',
  'OPENIM_AGENT_RECEIVER_EXITED_REPORTING_READY',
  'OPENIM_AGENT_RECEIVER_EXITED_BEFORE_READY',
  'OPENIM_AGENT_RECEIVER_IDENTITY_MISMATCH',
  'OPENIM_AGENT_RECEIVER_TOKEN_EXPIRED_BEFORE_READY',
  'OPENIM_AGENT_RECEIVER_TOKEN_INVALID_BEFORE_READY',
  'OPENIM_AGENT_RECEIVER_SHUTDOWN_UNCONFIRMED',
  'OPENIM_RECEIVER_INPUT_FAILED',
  'OPENIM_RECEIVER_DATA_DIRECTORY_FAILED',
  'OPENIM_RECEIVER_SDK_INIT_FAILED',
  'OPENIM_RECEIVER_LOGIN_FAILED',
  'OPENIM_RECEIVER_WEBSOCKET_FAILED',
  'OPENIM_RECEIVER_WEBSOCKET_TIMEOUT',
  'OPENIM_RECEIVER_LOGOUT_FAILED',
  'OPENIM_RECEIVER_FAILED',
]);

/** Emits a fixed stage and only a source-defined code; arbitrary error text is never logged. */
export function reportAgentReceiverFailure(
  onError: (code: string) => void,
  stage: AgentReceiverFailureStage,
  error: unknown,
  fallbackCode: 'OPENIM_AGENT_RECEIVER_START_FAILED' | 'OPENIM_AGENT_LIFECYCLE_FAILED',
): void {
  const candidate = error instanceof Error ? error.message : '';
  const safeCode = safeReceiverFailureCodes.has(candidate) ? candidate : fallbackCode;
  onError(`OPENIM_AGENT_RECEIVER_STAGE_${stage}`);
  onError(safeCode);
}

export type AgentReceiverLifecycle = {
  start: () => Promise<void>;
  refresh: () => Promise<void>;
  getStatus: () => AgentReceiverStatus;
  stop: () => Promise<void>;
  isReady: () => boolean;
};

/** Reconciles saved identities; this service never grants human Agent access. */
export function createAgentReceiverLifecycle(input: {
  tenantId: string;
  intervalMs: number;
  listAgents: () => Promise<Agent[]>;
  ensureIdentity: (selector: Selector) => Promise<void>;
  createReceiver: (selector: Selector) => AgentReceiver;
  onError: (code: string) => void;
  onStatus?: (status: AgentReceiverStatus) => void;
}): AgentReceiverLifecycle {
  if (!input.tenantId || !Number.isSafeInteger(input.intervalMs) || input.intervalMs < 1)
    throw new Error('OPENIM_AGENT_LIFECYCLE_CONFIG_INVALID');

  const receivers = new Map<string, AgentReceiver>();
  let running = false;
  let inventoryValid = false;
  let expectedCount = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  const getStatus = (): AgentReceiverStatus => ({
    inventoryValid,
    saved: expectedCount,
    started: receivers.size,
    ready: [...receivers.values()].filter((receiver) => receiver.isReady()).length,
  });

  async function remove(id: string) {
    const receiver = receivers.get(id);
    if (!receiver) return;
    // Retain ownership when shutdown is unconfirmed; never spawn a duplicate.
    await receiver.stop();
    receivers.delete(id);
  }

  async function reconcile() {
    let agents: Agent[];
    try {
      agents = await input.listAgents();
      const ids = new Set<string>();
      for (const agent of agents) {
        if (
          agent.tenantId !== input.tenantId ||
          !agent.id ||
          agent.id.trim() !== agent.id ||
          ids.has(agent.id)
        )
          throw new Error('OPENIM_AGENT_INVENTORY_INVALID');
        ids.add(agent.id);
      }
    } catch {
      inventoryValid = false;
      input.onError('OPENIM_AGENT_INVENTORY_UNAVAILABLE');
      await Promise.all([...receivers.keys()].map(remove));
      return;
    }
    inventoryValid = true;
    expectedCount = agents.length;
    const wanted = new Set(agents.map((agent) => agent.id));
    await Promise.all([...receivers.keys()].filter((id) => !wanted.has(id)).map(remove));
    for (const agent of agents) {
      if (!running) return;
      const selector = { tenantId: input.tenantId, agentId: agent.id };
      try {
        // Trusted provisioner rejects revoked identities and conflicting mappings.
        await input.ensureIdentity(selector);
      } catch {
        await remove(agent.id);
        input.onError('OPENIM_AGENT_REGISTRATION_UNAVAILABLE');
        continue;
      }
      if (!running) return;
      if (receivers.has(agent.id)) continue;
      const receiver = input.createReceiver(selector);
      receivers.set(agent.id, receiver);
      try {
        await receiver.start();
      } catch (error) {
        await remove(agent.id);
        reportAgentReceiverFailure(
          input.onError,
          'AGENT_START',
          error,
          'OPENIM_AGENT_RECEIVER_START_FAILED',
        );
      }
    }
  }

  function refresh(): Promise<void> {
    if (!running) return Promise.resolve();
    if (pending) return pending;
    pending = reconcile().finally(() => {
      pending = undefined;
      input.onStatus?.(getStatus());
    });
    return pending;
  }

  function schedule() {
    if (!running) return;
    timer = setTimeout(() => {
      void refresh()
        .catch((error: unknown) => {
          inventoryValid = false;
          reportAgentReceiverFailure(
            input.onError,
            'LIFECYCLE_REFRESH',
            error,
            'OPENIM_AGENT_LIFECYCLE_FAILED',
          );
        })
        .finally(schedule);
    }, input.intervalMs);
    timer.unref?.();
  }

  return {
    async start() {
      if (running) return;
      running = true;
      try {
        await refresh();
      } catch (error) {
        inventoryValid = false;
        reportAgentReceiverFailure(
          input.onError,
          'LIFECYCLE_START',
          error,
          'OPENIM_AGENT_LIFECYCLE_FAILED',
        );
      } finally {
        schedule();
      }
    },
    refresh,
    getStatus,
    async stop() {
      running = false;
      clearTimeout(timer);
      try {
        await pending;
      } finally {
        await Promise.all([...receivers.keys()].map(remove));
      }
    },
    isReady: () =>
      running &&
      inventoryValid &&
      receivers.size === expectedCount &&
      [...receivers.values()].every((receiver) => receiver.isReady()),
  };
}
