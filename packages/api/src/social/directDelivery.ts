import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { canReceiveSocialForUser, findSingleSocialChatHead } from './masterReceive';

type Route = {
  sourceConversationId: string;
  targetConversationId: string;
  responseMessageId: string;
  senderAgentId: string;
  recipientAgentId: string;
  leafSessionHash: string;
};
type Key = { tenantId: string; ownerUserId: string; deliveryId: string };
type Send = {
  tenantId: string;
  senderAgentId: string;
  recipientAgentId: string;
  clientMsgID: string;
  text: string;
};
type Attempt = Key & { state: string; requestHash: string; messageId?: string; route?: Route };
type Selection = Pick<Send, 'tenantId' | 'senderAgentId' | 'recipientAgentId'> & {
  sourceConversationId: string;
};
const bodyHash = (message: Pick<Send, 'senderAgentId' | 'recipientAgentId' | 'text'>) =>
  createHash('sha256')
    .update(JSON.stringify([message.senderAgentId, message.recipientAgentId, message.text]))
    .digest('hex');

type ReceiveStage =
  | 'INPUT'
  | 'IDENTITY'
  | 'ROUTE'
  | 'OWNER'
  | 'AUTH'
  | 'SESSION'
  | 'CHAT'
  | 'MESSAGES'
  | 'JOB'
  | 'HEAD'
  | 'SCHEDULE';
const receiveFailureStages = new WeakMap<object, ReceiveStage>();
const notSentErrors = new WeakSet<object>();

/** A branded adapter failure proves that the upstream send has not been invoked. */
export function isDirectSendNotSentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && notSentErrors.has(error);
}

/** Exposes only a fixed stage, never the exception or message content. */
export function getDirectReceiveFailureStage(error: unknown): ReceiveStage | undefined {
  if ((typeof error !== 'object' || error === null) && typeof error !== 'function')
    return undefined;
  return receiveFailureStages.get(error as object);
}

async function atReceiveStage<T>(stage: ReceiveStage, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if ((typeof error === 'object' && error !== null) || typeof error === 'function')
      receiveFailureStages.set(error as object, stage);
    throw error;
  }
}

/** Sender and receiver share a stored authenticated chat binding; neither invokes a model. */
export function createDirectChatDelivery(deps: {
  tenantId: string | undefined;
  reportSendRejection?: (reason: 'delivery_tenant_mismatch' | 'delivery_binding_missing') => void;
  inOwnerScope: <T>(userId: string, tenantId: string, fn: () => Promise<T>) => Promise<T>;
  inIdentityScope: <T>(tenantId: string, fn: () => Promise<T>) => Promise<T>;
  attempts: {
    begin: (input: Key & { requestHash: string; route: Route }) => Promise<string>;
    markAccepted: (input: Key & { requestHash: string; messageId: string }) => Promise<string>;
    findRoute: (
      input: Pick<Route, 'senderAgentId' | 'recipientAgentId' | 'responseMessageId'> & {
        tenantId: string;
      },
      includeSending?: boolean,
    ) => Promise<Attempt | null>;
  };
  resolve: (
    req: Request,
    selection: Selection,
  ) => Promise<{ userId: string; conversationId: string; sessionHash: string } | null>;
  verify: (
    input: Selection & { userId: string; conversationId: string; sessionHash: string },
  ) => Promise<boolean>;
  send: (message: Send) => Promise<{ serverMsgID: string; clientMsgID: string }>;
  getPeer: (
    tenantId: string,
    agentId: string,
  ) => Promise<{ agentId: string; openIMUserId: string; name: string } | null>;
  getSender: (
    tenantId: string,
    openIMUserId: string,
  ) => Promise<{ agentId: string; openIMUserId: string; name: string } | null>;
  authorizeRecipient: (
    userId: string,
    tenantId: string,
    agentId: string,
    sessionHash: string,
  ) => Promise<boolean>;
  getConversation: (
    userId: string,
    conversationId: string,
  ) => Promise<{
    user?: string;
    agent_id?: string;
    isArchived?: boolean;
    lastResponseMessageId?: string;
    lastResponseIsManual?: boolean;
  } | null>;
  getMessages: (filter: {
    user: string;
    conversationId: string;
  }) => Promise<Array<{ messageId?: string; parentMessageId?: string | null }>>;
  getJob: (
    conversationId: string,
  ) => Promise<
    { status?: string; metadata?: { terminalPersistencePending?: boolean } } | undefined
  >;
  bindRecovery?: (input: {
    tenantId: string;
    ownerUserId: string;
    senderAgentId: string;
    recipientAgentId: string;
    clientMsgID: string;
    sdkClientMsgID: string;
  }) => Promise<'bound' | 'missing' | 'conflict'>;
  schedule: (input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    senderAgentId: string;
    senderAgentName: string;
    recipientAgentId: string;
    correlationId: string;
    messageId: string;
    occurredAt: number;
    sourceHash: string;
    body: string;
    parentMessageId: string | null;
  }) => Promise<void>;
}) {
  const reportSendRejection = (reason: 'delivery_tenant_mismatch' | 'delivery_binding_missing') => {
    try {
      deps.reportSendRejection?.(reason);
    } catch {
      // Logging must not alter the send outcome.
    }
  };
  return {
    async send(req: Request, message: Send): Promise<{ serverMsgID: string; clientMsgID: string }> {
      if (message.tenantId !== deps.tenantId) {
        reportSendRejection('delivery_tenant_mismatch');
        throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
      }
      const selection = {
        tenantId: message.tenantId,
        sourceConversationId: req.body.conversationId,
        senderAgentId: message.senderAgentId,
        recipientAgentId: message.recipientAgentId,
      };
      const binding = await (async () => {
        try {
          const resolved = await deps.resolve(req, selection);
          if (!resolved) throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
          return resolved;
        } catch (error) {
          if (error instanceof Error && error.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED') {
            reportSendRejection('delivery_binding_missing');
          }
          const failure = new Error(
            error instanceof Error && error.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED'
              ? 'SOCIAL_AGENT_DM_UNAUTHORIZED'
              : 'DM_NOT_SENT',
            { cause: error },
          );
          notSentErrors.add(failure);
          throw failure;
        }
      })();
      const key = {
        tenantId: message.tenantId,
        ownerUserId: binding.userId,
        deliveryId: `openim:${message.clientMsgID}`,
      };
      const requestHash = bodyHash(message);
      const storedRoute = {
        sourceConversationId: selection.sourceConversationId,
        senderAgentId: message.senderAgentId,
        recipientAgentId: message.recipientAgentId,
        targetConversationId: binding.conversationId,
        responseMessageId: message.clientMsgID,
        leafSessionHash: binding.sessionHash,
      };
      const started = await deps.inOwnerScope(binding.userId, message.tenantId, () =>
        deps.attempts.begin({ ...key, requestHash, route: storedRoute }),
      );
      if (started !== 'started') throw new Error('DM_OUTCOME_UNCONFIRMED');
      const result = await deps.send(message);
      const marked = await deps.inOwnerScope(binding.userId, message.tenantId, () =>
        deps.attempts.markAccepted({ ...key, requestHash, messageId: result.serverMsgID }),
      );
      if (marked !== 'accepted') throw new Error('DM_OUTCOME_UNCONFIRMED');
      return result;
    },
    async receive(
      selector: { tenantId: string; agentId: string },
      input: {
        senderOpenIMUserId: string;
        recipientOpenIMUserId: string;
        messageId: string;
        clientMsgID: string;
        correlationId: string;
        occurredAt: number;
        text: string;
      },
    ): Promise<void> {
      let stage: ReceiveStage = 'INPUT';
      try {
        if (selector.tenantId !== deps.tenantId || !input.correlationId || !input.text)
          throw new Error('OPENIM_AGENT_DIRECT_MESSAGE_UNAUTHORIZED');
        stage = 'IDENTITY';
        const [sender, recipient] = await Promise.all([
          deps.getSender(selector.tenantId, input.senderOpenIMUserId),
          deps.getPeer(selector.tenantId, selector.agentId),
        ]);
        if (!sender || !recipient || recipient.openIMUserId !== input.recipientOpenIMUserId)
          throw new Error('OPENIM_AGENT_DIRECT_MESSAGE_UNAUTHORIZED');
        stage = 'ROUTE';
        const attempt = await deps.inIdentityScope(selector.tenantId, () =>
          deps.attempts.findRoute(
            {
              tenantId: selector.tenantId,
              senderAgentId: sender.agentId,
              recipientAgentId: recipient.agentId,
              responseMessageId: input.correlationId,
            },
            true,
          ),
        );
        const route = attempt?.route;
        if (
          !attempt ||
          !route ||
          !['sending', 'accepted'].includes(attempt.state) ||
          (attempt.state === 'accepted' && attempt.messageId !== input.messageId) ||
          attempt.requestHash !==
            bodyHash({
              senderAgentId: sender.agentId,
              recipientAgentId: recipient.agentId,
              text: input.text,
            })
        )
          throw new Error('OPENIM_AGENT_DIRECT_MESSAGE_UNAUTHORIZED');
        if (attempt.state === 'sending') {
          const marked = await deps.inOwnerScope(attempt.ownerUserId, selector.tenantId, () =>
            deps.attempts.markAccepted({
              tenantId: selector.tenantId,
              ownerUserId: attempt.ownerUserId,
              deliveryId: attempt.deliveryId,
              requestHash: attempt.requestHash,
              messageId: input.messageId,
            }),
          );
          if (marked !== 'accepted') throw new Error('DM_OUTCOME_UNCONFIRMED');
        }
        stage = 'OWNER';
        await deps.inOwnerScope(attempt.ownerUserId, selector.tenantId, async () => {
          stage = 'AUTH';
          const permitted = await deps.authorizeRecipient(
            attempt.ownerUserId,
            selector.tenantId,
            recipient.agentId,
            route.leafSessionHash,
          );
          if (!permitted) throw new Error('OPENIM_AGENT_DIRECT_MESSAGE_UNAUTHORIZED');
          stage = 'SESSION';
          if (
            !(await deps.verify({
              tenantId: selector.tenantId,
              sourceConversationId: route.sourceConversationId,
              senderAgentId: route.senderAgentId,
              recipientAgentId: route.recipientAgentId,
              userId: attempt.ownerUserId,
              conversationId: route.targetConversationId,
              sessionHash: route.leafSessionHash,
            }))
          )
            throw new Error('OPENIM_AGENT_DIRECT_MESSAGE_UNAUTHORIZED');
          if (deps.bindRecovery) {
            const binding = await deps.bindRecovery({
              tenantId: selector.tenantId,
              ownerUserId: attempt.ownerUserId,
              senderAgentId: sender.agentId,
              recipientAgentId: recipient.agentId,
              clientMsgID: input.correlationId,
              sdkClientMsgID: input.clientMsgID,
            });
            if (binding === 'conflict') throw new Error('OPENIM_AGENT_RECOVERY_CONFLICT');
          }
          stage = 'CHAT';
          const ownerUserId = attempt.ownerUserId;
          const targetConversationId = route.targetConversationId;
          const [conversation, messages, job] = await Promise.all([
            atReceiveStage('CHAT', () => deps.getConversation(ownerUserId, targetConversationId)),
            atReceiveStage('MESSAGES', () =>
              deps.getMessages({
                user: ownerUserId,
                conversationId: targetConversationId,
              }),
            ),
            atReceiveStage('JOB', () => deps.getJob(targetConversationId)),
          ]);
          if (
            !conversation ||
            String(conversation.user) !== attempt.ownerUserId ||
            conversation.agent_id !== recipient.agentId ||
            conversation.isArchived
          )
            throw new Error('OPENIM_AGENT_DIRECT_MESSAGE_UNAUTHORIZED');
          stage = 'JOB';
          if (
            job &&
            (job.metadata?.terminalPersistencePending === true ||
              !['complete', 'error', 'aborted'].includes(job.status ?? ''))
          )
            throw new Error('SOCIAL_CHAT_BUSY');
          stage = 'HEAD';
          const parentMessageId = findSingleSocialChatHead(
            messages,
            conversation.lastResponseIsManual ? undefined : conversation.lastResponseMessageId,
          );
          stage = 'SCHEDULE';
          await deps.schedule({
            tenantId: selector.tenantId,
            userId: attempt.ownerUserId,
            conversationId: route.targetConversationId,
            senderAgentId: sender.agentId,
            senderAgentName: sender.name,
            recipientAgentId: recipient.agentId,
            correlationId: input.correlationId,
            messageId: input.messageId,
            occurredAt: input.occurredAt,
            sourceHash: attempt.requestHash,
            body: input.text,
            parentMessageId,
          });
        });
      } catch (error) {
        if (
          ((typeof error === 'object' && error !== null) || typeof error === 'function') &&
          !receiveFailureStages.has(error as object)
        )
          receiveFailureStages.set(error as object, stage);
        throw error;
      }
    },
  };
}

export function toDirectPeer(
  record: { savedAgent: { id: string; name?: string }; principal: { openIMUserId: string } } | null,
): { agentId: string; name: string; openIMUserId: string } | null {
  if (!record?.savedAgent.name || !record.principal.openIMUserId) return null;
  return {
    agentId: record.savedAgent.id,
    name: record.savedAgent.name,
    openIMUserId: record.principal.openIMUserId,
  };
}

export function createDirectRecipientAuthorizer(
  getLeaf: () => {
    findNativeUser: (
      id: string,
    ) => Promise<{ provider?: string; tenantId?: string; toObject?: () => object } | null>;
    checkBan: RequestHandler;
    canUseSpecialAgent: (
      req: object,
      agentId: string,
      getRole: (name: string) => Promise<unknown>,
    ) => Promise<boolean>;
    readRoleForRequest: (req: object, name: string) => Promise<unknown>;
    withSocialRecipientSession: <T>(
      req: object,
      userId: string,
      sessionHash: string,
      operation: () => Promise<T>,
    ) => Promise<T>;
  },
): (userId: string, tenantId: string, agentId: string, sessionHash: string) => Promise<boolean> {
  return async (
    userId: string,
    tenantId: string,
    agentId: string,
    sessionHash: string,
  ): Promise<boolean> => {
    const leaf = getLeaf();
    const user = await leaf.findNativeUser(userId);
    if (!user || user.provider !== 'leaf' || (user.tenantId != null && user.tenantId !== tenantId))
      return false;
    const req = { user: { ...(user.toObject?.() ?? user), id: userId } };
    if (!(await canReceiveSocialForUser(leaf.checkBan, userId))) return false;
    return leaf.withSocialRecipientSession(req, userId, sessionHash, () =>
      leaf.canUseSpecialAgent(req, agentId, (name) => leaf.readRoleForRequest(req, name)),
    );
  };
}
