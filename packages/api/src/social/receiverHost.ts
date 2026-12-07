import path from 'node:path';
import type {
  AgentReceiverFailureStage,
  AgentReceiverLifecycle,
  AgentReceiverStatus,
  AgentReceiver,
} from './receiverLifecycle';
import type { createOpenIMAgentReceiverSupervisor as ReceiverFactory } from './openIMAgentReceiver';
import type { createOpenIMRecoveryHost as RecoveryFactory } from './openIMRecoveryHost';
import { createAgentReceiverLifecycle, reportAgentReceiverFailure } from './receiverLifecycle';
import { createOpenIMAgentReceiverSupervisor } from './openIMAgentReceiver';
import { createOpenIMRecoveryHost } from './openIMRecoveryHost';

type ReceiverOptions = Parameters<typeof ReceiverFactory>[0];
type RecoveryOptions = Parameters<typeof RecoveryFactory>[0];

export type AgentReceiverHost = {
  startSocialOpenIMAgentReceivers: () => Promise<AgentReceiverLifecycle | null>;
  startSocialOpenIMAgentReceiversAfterReadiness: () => void;
};

/** App wiring supplies storage, authority, configuration and process ownership. */
export function createAgentReceiverHost(input: {
  env: NodeJS.ProcessEnv;
  getConfig: () => Promise<{ config?: { leafAgentMessaging?: { reconcileIntervalMs: number } } }>;
  listAgents: (tenantId: string) => Promise<Array<{ id: string; tenantId: string }>>;
  ensureIdentity: (selector: { tenantId: string; agentId: string }) => Promise<void>;
  getAddress: (selector: { tenantId: string; hubAddress: string }) => Promise<{
    status: string;
    record?: { status: string; hubAddress: string; openIMUserId: string };
  }>;
  getSession: ReceiverOptions['getSession'];
  processPointer: ReceiverOptions['processPointer'];
  processDirectMessage: NonNullable<ReceiverOptions['processDirectMessage']>;
  inTenantScope: RecoveryOptions['inTenantScope'];
  getPeer: RecoveryOptions['getPeer'];
  createStore: RecoveryOptions['createStore'];
  spawn: ReceiverOptions['spawn'];
  createReceiver?: (selector: { tenantId: string; agentId: string }) => AgentReceiver;
  registerCleanup: (name: string, cleanup: () => Promise<void>, priority: number) => void;
  onError: (code: string) => void;
  onStatus: (status: AgentReceiverStatus) => void;
}): AgentReceiverHost {
  const env = input.env;
  async function startSocialOpenIMAgentReceivers() {
    if (env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED !== 'true') return null;
    const tenantId = env.SOCIAL_TENANT_ID || env.LEAF_TENANT_ID;
    if (!tenantId || tenantId.trim() !== tenantId) {
      const error = new Error('SOCIAL_OPENIM_AGENT_RECEIVER_CONFIG_INVALID');
      reportAgentReceiverFailure(
        input.onError,
        'CONFIG_VALIDATION',
        error,
        'OPENIM_AGENT_RECEIVER_START_FAILED',
      );
      throw error;
    }

    let config: Awaited<ReturnType<typeof input.getConfig>>;
    try {
      config = await input.getConfig();
    } catch (error) {
      reportAgentReceiverFailure(
        input.onError,
        'CONFIG_LOAD',
        error,
        'OPENIM_AGENT_RECEIVER_START_FAILED',
      );
      throw error;
    }

    const settings = config.config?.leafAgentMessaging;
    if (
      !settings ||
      !Number.isSafeInteger(settings.reconcileIntervalMs) ||
      settings.reconcileIntervalMs < 1000 ||
      settings.reconcileIntervalMs > 300000
    ) {
      const error = new Error('OPENIM_AGENT_RECEIVER_CONFIG_INVALID');
      reportAgentReceiverFailure(
        input.onError,
        'CONFIG_VALIDATION',
        error,
        'OPENIM_AGENT_RECEIVER_START_FAILED',
      );
      throw error;
    }

    const lifecycle = createAgentReceiverLifecycle({
      tenantId,
      intervalMs: settings.reconcileIntervalMs,
      listAgents: () => input.listAgents(tenantId),
      ensureIdentity: async (selector) => {
        const hubAddress = `agent:${selector.agentId}`;
        const [peer, address] = await Promise.all([
          input.getPeer(selector.tenantId, selector.agentId),
          input.getAddress({ tenantId: selector.tenantId, hubAddress }),
        ]);
        if (
          peer?.agentId === selector.agentId &&
          address.status === 'found' &&
          address.record?.status === 'active' &&
          address.record.hubAddress === hubAddress &&
          address.record.openIMUserId === peer.openIMUserId
        )
          return;
        await input.ensureIdentity(selector);
      },
      onError: input.onError,
      onStatus: input.onStatus,
      createReceiver:
        input.createReceiver ??
        (({ agentId }) => {
          const agentIds = [agentId];
          return createOpenIMAgentReceiverSupervisor({
            tenantId,
            agentIds,
            binaryPath:
              env.SOCIAL_OPENIM_AGENT_RECEIVER_BINARY || '/usr/local/bin/openim-agent-receiver',
            dataDirectory:
              env.SOCIAL_OPENIM_AGENT_RECEIVER_DATA_DIR ||
              path.join(env.DATA_DIR || '/app/data', 'openim-agent-receivers'),
            getSession: input.getSession,
            processPointer: input.processPointer,
            processDirectMessage: input.processDirectMessage,
            recovery: createOpenIMRecoveryHost({
              tenantId,
              agentIds,
              inTenantScope: input.inTenantScope,
              getPeer: input.getPeer,
              createStore: input.createStore,
            }),
            spawn: input.spawn,
            onError: input.onError,
          });
        }),
    });
    try {
      input.registerCleanup('Social OpenIM Agent lifecycle', () => lifecycle.stop(), 30);
      await lifecycle.start();
    } catch (error) {
      reportAgentReceiverFailure(
        input.onError,
        'LIFECYCLE_START',
        error,
        'OPENIM_AGENT_RECEIVER_START_FAILED',
      );
      throw error;
    }
    return lifecycle;
  }

  function startSocialOpenIMAgentReceiversAfterReadiness() {
    if (env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED !== 'true') return;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let starting: ReturnType<typeof startSocialOpenIMAgentReceivers> | undefined;
    input.registerCleanup(
      'Social OpenIM Agent startup',
      async () => {
        stopped = true;
        clearTimeout(retry);
        const lifecycle = await starting;
        await lifecycle?.stop();
      },
      29,
    );
    function start() {
      starting = startSocialOpenIMAgentReceivers().catch(() => {
        if (!stopped) {
          // Preserve the existing startup retry cadence; reconciliation is configured separately.
          retry = setTimeout(start, 5000);
          retry.unref();
        }
        return null;
      });
    }
    start();
  }
  return {
    startSocialOpenIMAgentReceivers,
    startSocialOpenIMAgentReceiversAfterReadiness,
  };
}
