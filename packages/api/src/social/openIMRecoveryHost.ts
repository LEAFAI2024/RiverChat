import type { OpenIMRecoveryRecord } from './openIMRecovery';

/** Binds recovery lookup to configured receiver identities; actual receive rechecks owner authority. */
export function createOpenIMRecoveryHost(input: {
  tenantId: string;
  agentIds: string[];
  inTenantScope: <T>(tenantId: string, run: () => Promise<T>) => Promise<T>;
  getPeer: (
    tenantId: string,
    agentId: string,
  ) => Promise<{ agentId: string; openIMUserId: string } | null>;
  createStore: (
    authorize: (
      selector: Readonly<{ tenantId: string; recipientAgentId: string }>,
    ) => Promise<boolean>,
  ) => {
    listPending: (
      selector: { tenantId: string; recipientAgentId: string },
      after: string | undefined,
      limit: number,
    ) => Promise<OpenIMRecoveryRecord[]>;
    complete: (
      selector: { tenantId: string; recipientAgentId: string },
      reservationId: string,
      clientMsgID: string,
    ) => Promise<boolean>;
  };
}): {
  list: (
    agentId: string,
    after: string | undefined,
    limit: number,
  ) => Promise<OpenIMRecoveryRecord[]>;
  resolveSender: (record: Readonly<OpenIMRecoveryRecord>) => Promise<string | null>;
  complete: (record: Readonly<OpenIMRecoveryRecord>) => Promise<boolean>;
} {
  const agentIds = new Set(input.agentIds);
  const store = input.createStore(
    async (selector) =>
      selector.tenantId === input.tenantId &&
      agentIds.has(selector.recipientAgentId) &&
      !!(await input.getPeer(selector.tenantId, selector.recipientAgentId)),
  );
  return {
    list: (agentId: string, after: string | undefined, limit: number) =>
      input.inTenantScope(input.tenantId, () =>
        store.listPending({ tenantId: input.tenantId, recipientAgentId: agentId }, after, limit),
      ),
    resolveSender: async (record: Readonly<OpenIMRecoveryRecord>) => {
      if (record.tenantId !== input.tenantId || !agentIds.has(record.recipientAgentId)) return null;
      const peer = await input.getPeer(record.tenantId, record.senderAgentId);
      return peer?.agentId === record.senderAgentId ? peer.openIMUserId : null;
    },
    complete: (record: Readonly<OpenIMRecoveryRecord>) =>
      input.inTenantScope(input.tenantId, () =>
        store.complete(
          { tenantId: record.tenantId, recipientAgentId: record.recipientAgentId },
          record.reservationId,
          record.clientMsgID,
        ),
      ),
  };
}
