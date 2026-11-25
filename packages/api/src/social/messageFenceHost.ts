import {
  createAgentMessageFenceSigner,
  getAgentMessageFenceKeyFingerprint,
} from './messageFenceSigner';

type Key = {
  tenantId: string;
  ownerUserId: string;
  conversationId: string;
  turnId: string;
  senderAgentId: string;
  recipientAgentId: string;
  payloadHmac: string;
};
type Store = {
  reserve: (
    key: Key,
    keyFingerprint: string,
    clientMsgID: string,
  ) => Promise<{ status: 'reserved'; reservationId: string } | { status: 'unconfirmed' }>;
  release: (key: Key, reservationId: string) => Promise<boolean>;
};
type AgentMessageFenceRequest = {
  turnId: string;
  senderAgentId: string;
  recipientAgentId: string;
  text: string;
  clientMsgID: string;
};
type AgentMessageFenceReservation = { release: () => Promise<boolean> };
type AgentMessageFenceHost = (
  message: AgentMessageFenceRequest,
) => Promise<AgentMessageFenceReservation | null>;

/** Request-scoped authorization. Only a held reservation can be released by the caller. */
export function createAgentMessageFenceHost(input: {
  tenantId: string;
  ownerUserId: string;
  conversationId: string;
  senderAgentId: string;
  signingKey: string;
  authorize: () => Promise<boolean>;
  inOwnerScope: <T>(userId: string, tenantId: string, fn: () => Promise<T>) => Promise<T>;
  createStore: (
    authorize: (key: Readonly<Key>) => Promise<boolean>,
    authorizeRelease: (key: Readonly<Key>, reservationId: string) => Promise<boolean>,
  ) => Store;
}): AgentMessageFenceHost {
  const sign = createAgentMessageFenceSigner(input.signingKey);
  const keyFingerprint = getAgentMessageFenceKeyFingerprint(input.signingKey);
  const allowedReleases = new Set<string>();
  const store = input.createStore(
    async (key) =>
      key.tenantId === input.tenantId &&
      key.ownerUserId === input.ownerUserId &&
      key.conversationId === input.conversationId &&
      key.senderAgentId === input.senderAgentId &&
      (await input.authorize()),
    async (_key, reservationId) => allowedReleases.has(reservationId),
  );
  return async (
    message: AgentMessageFenceRequest,
  ): Promise<AgentMessageFenceReservation | null> => {
    if (message.senderAgentId !== input.senderAgentId)
      throw new Error('AGENT_MESSAGE_FENCE_FORBIDDEN');
    const scope = {
      tenantId: input.tenantId,
      ownerUserId: input.ownerUserId,
      conversationId: input.conversationId,
      turnId: message.turnId,
      senderAgentId: message.senderAgentId,
      recipientAgentId: message.recipientAgentId,
    };
    const key = { ...scope, payloadHmac: sign({ ...scope, body: message.text }) };
    const result = await input.inOwnerScope(input.ownerUserId, input.tenantId, () =>
      store.reserve(key, keyFingerprint, message.clientMsgID),
    );
    if (result.status !== 'reserved') return null;
    return {
      release: async () => {
        allowedReleases.add(result.reservationId);
        try {
          return await input.inOwnerScope(input.ownerUserId, input.tenantId, () =>
            store.release(key, result.reservationId),
          );
        } finally {
          allowedReleases.delete(result.reservationId);
        }
      },
    };
  };
}
