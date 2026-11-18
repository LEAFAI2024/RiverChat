import type { Request, RequestHandler, Response } from 'express';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import type { HubV2Message } from './v2';

type Route = {
  tenantId: string;
  ownerUserId: string;
  state: 'sending' | 'accepted' | 'not_sent';
  messageId?: string;
  route?: {
    sourceConversationId: string;
    targetConversationId: string;
    responseMessageId: string;
    senderAgentId: string;
    recipientAgentId: string;
    leafSessionHash: string;
  };
};

export function allowsVerifiedChatRoute(
  candidate: {
    tenantId: string;
    senderAgentId: string;
    recipientAgentId: string;
    responseMessageId: string;
  },
  input: { tenantId: string; recipientAgentId: string; source: AgentReceiveSource },
): boolean {
  const sender = input.source.messageAuthorization.sender;
  const auth = sender.agentAuthorization;
  return !!(
    auth &&
    'mode' in auth &&
    auth.mode === 'direct' &&
    sender.tenantId === input.tenantId &&
    sender.principalId === auth.agentId &&
    input.source.recipientBinding.principalId === input.recipientAgentId &&
    candidate.tenantId === input.tenantId &&
    candidate.senderAgentId === sender.principalId &&
    candidate.recipientAgentId === input.recipientAgentId &&
    auth.executionId === `rc-chat:${candidate.responseMessageId}` &&
    !!candidate.responseMessageId
  );
}

type Room = {
  user?: { toString(): string } | string;
  tenantId?: string;
  agent_id?: string;
  isArchived?: boolean;
} | null;

/** Do not guess which branch a user selected when persisted history has multiple leaves. */
export function findSingleSocialChatHead(
  messages: ReadonlyArray<{ messageId?: string; parentMessageId?: string | null }>,
  authoritativeHeadId?: string,
): string | null {
  if (!messages.length) return null;
  const ids = new Set(messages.map((item) => item.messageId));
  if (ids.size !== messages.length || ids.has(undefined)) throw new Error('SOCIAL_CHAT_BUSY');
  if (authoritativeHeadId) {
    if (!ids.has(authoritativeHeadId)) throw new Error('SOCIAL_CHAT_BUSY');
    const children = new Map<string, string[]>();
    for (const item of messages) {
      if (!item.parentMessageId) continue;
      const siblings = children.get(item.parentMessageId) ?? [];
      siblings.push(item.messageId!);
      children.set(item.parentMessageId, siblings);
    }
    let head = authoritativeHeadId;
    const seen = new Set([head]);
    while (true) {
      const next = children.get(head) ?? [];
      if (next.length > 1) throw new Error('SOCIAL_CHAT_BUSY');
      if (next.length === 0) return head;
      head = next[0];
      if (seen.has(head)) throw new Error('SOCIAL_CHAT_BUSY');
      seen.add(head);
    }
  }
  const parents = new Set(messages.map((item) => item.parentMessageId));
  const leaves = messages.filter((item) => !parents.has(item.messageId));
  if (leaves.length !== 1 || !leaves[0].messageId) throw new Error('SOCIAL_CHAT_BUSY');
  const byId = new Map(messages.map((item) => [item.messageId, item]));
  const seen = new Set<string>();
  let current: string | null | undefined = leaves[0].messageId;
  while (current && byId.has(current) && !seen.has(current)) {
    seen.add(current);
    current = byId.get(current)?.parentMessageId;
  }
  if (seen.size !== messages.length || (current && seen.has(current)))
    throw new Error('SOCIAL_CHAT_BUSY');
  return leaves[0].messageId;
}

/** Connects the verified Hub source to the existing, authorized personal chat. */
export function createMasterChatReceiveHost(deps: {
  findRoute: Parameters<typeof createMasterChatReceiver>[0]['findRoute'];
  inScope: <T>(userId: string | null, tenantId: string, fn: () => Promise<T>) => Promise<T>;
  getConversation: (userId: string, id: string) => Promise<Room>;
  isConversationInScope?: (conversation: Room, tenantId: string) => boolean;
  isActive: (userId: string) => Promise<boolean>;
  notBanned: (userId: string) => Promise<boolean>;
  authorizeBinding: (input: {
    tenantId: string;
    ownerUserId: string;
    sourceConversationId: string;
    targetConversationId: string;
    senderAgentId: string;
    recipientAgentId: string;
    sessionHash: string;
  }) => Promise<boolean>;
  getJob: (
    id: string,
  ) => Promise<
    { status?: string; metadata?: { terminalPersistencePending?: boolean } } | undefined
  >;
  write: (input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    hubMessageId: string;
    body: string;
    sender: string;
  }) => Promise<void>;
}) {
  const receive = createMasterChatReceiver({
    findRoute: (selector) => deps.inScope(null, selector.tenantId, () => deps.findRoute(selector)),
    authorize: async (record) => {
      const route = record.route;
      if (!route) return false;
      return deps.inScope(record.ownerUserId, record.tenantId, async () => {
        const [source, target, active, notBanned, authority] = await Promise.all([
          deps.getConversation(record.ownerUserId, route.sourceConversationId),
          deps.getConversation(record.ownerUserId, route.targetConversationId),
          deps.isActive(record.ownerUserId),
          deps.notBanned(record.ownerUserId),
          deps.authorizeBinding({
            tenantId: record.tenantId,
            ownerUserId: record.ownerUserId,
            sourceConversationId: route.sourceConversationId,
            targetConversationId: route.targetConversationId,
            senderAgentId: route.senderAgentId,
            recipientAgentId: route.recipientAgentId,
            sessionHash: route.leafSessionHash,
          }),
        ]);
        return !!(
          active &&
          notBanned &&
          authority &&
          source &&
          target &&
          !source.isArchived &&
          !target.isArchived &&
          String(source.user) === record.ownerUserId &&
          String(target.user) === record.ownerUserId &&
          (
            deps.isConversationInScope ??
            ((conversation, tenantId) => conversation?.tenantId === tenantId)
          )(source, record.tenantId) &&
          (
            deps.isConversationInScope ??
            ((conversation, tenantId) => conversation?.tenantId === tenantId)
          )(target, record.tenantId) &&
          source.agent_id === route.senderAgentId &&
          target.agent_id === route.recipientAgentId
        );
      });
    },
    persist: async (record, message) =>
      deps.inScope(record.ownerUserId, record.tenantId, async () => {
        if (!record.route) throw new Error('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
        const conversationId = record.route.targetConversationId;
        const job = await deps.getJob(conversationId);
        if (
          job?.status === 'running' ||
          job?.status === 'requires_action' ||
          job?.metadata?.terminalPersistencePending
        )
          throw new Error('SOCIAL_CHAT_BUSY');
        await deps.write({
          tenantId: record.tenantId,
          userId: record.ownerUserId,
          conversationId,
          hubMessageId: message.id,
          body: message.body,
          sender: `agent:${record.route.senderAgentId}`,
        });
      }),
  });
  return async (
    input: Parameters<typeof receive>[0],
  ): Promise<{ status: 'unhandled' | 'pending' | 'complete' }> => {
    try {
      return await receive(input);
    } catch (error) {
      if (error instanceof Error && error.message === 'SOCIAL_CHAT_BUSY')
        return { status: 'pending' as const };
      throw error;
    }
  };
}

/** Run the same user-ban check for a background delivery without inventing a client IP. */
export async function canReceiveSocialForUser(
  checkBan: RequestHandler,
  userId: string,
): Promise<boolean> {
  const request = {
    user: { id: userId },
    headers: {},
    _isAgentTrigger: true,
  } as unknown as Request;
  const response = { status: () => ({ json: () => undefined }) } as unknown as Response;
  let allowed = false;
  let failure: unknown;
  await checkBan(request, response, (error?: unknown) => {
    if (error) failure = error;
    else allowed = true;
  });
  if (failure) throw failure;
  return allowed;
}

/** Route only the explicitly marked chat sends. The source must already have been verified
 * against the canonical Hub message by the receive fetcher. */
export function createMasterChatReceiver(deps: {
  findRoute: (selector: {
    tenantId: string;
    senderAgentId: string;
    recipientAgentId: string;
    responseMessageId: string;
  }) => Promise<Route | null>;
  authorize: (route: Route) => Promise<boolean>;
  persist: (route: Route, message: HubV2Message) => Promise<void>;
}) {
  return async (input: {
    tenantId: string;
    recipientAgentId: string;
    message: HubV2Message;
    source: AgentReceiveSource;
  }): Promise<{ status: 'unhandled' | 'pending' | 'complete' }> => {
    const sender = input.source.messageAuthorization.sender;
    const auth = sender.agentAuthorization;
    if (!auth || !('mode' in auth) || auth.mode !== 'direct') return { status: 'unhandled' };
    if (!auth.executionId.startsWith('rc-chat:')) return { status: 'unhandled' };
    const responseMessageId = auth.executionId.slice('rc-chat:'.length);
    if (
      !responseMessageId ||
      sender.tenantId !== input.tenantId ||
      sender.principalId !== auth.agentId ||
      input.message.id !== input.source.messageId ||
      input.message.senderPrincipalId !== sender.principalId ||
      input.message.recipientPrincipalId !== input.recipientAgentId ||
      input.source.recipientBinding.principalId !== input.recipientAgentId
    )
      throw new Error('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
    const record = await deps.findRoute({
      tenantId: input.tenantId,
      senderAgentId: sender.principalId,
      recipientAgentId: input.recipientAgentId,
      responseMessageId,
    });
    if (!record || record.state !== 'accepted') return { status: 'pending' };
    if (
      record.tenantId !== input.tenantId ||
      record.messageId !== input.message.id ||
      record.route?.responseMessageId !== responseMessageId ||
      record.route?.senderAgentId !== sender.principalId ||
      record.route?.recipientAgentId !== input.recipientAgentId ||
      !(await deps.authorize(record))
    )
      throw new Error('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
    await deps.persist(record, input.message);
    return { status: 'complete' };
  };
}
