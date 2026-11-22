import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { createOpenIMAgentChatSendPort, resolveOpenIMAgentSenderId } from './openIMAgentSend';

type DirectMessageRequest = Request & { user?: { id: string; provider?: string } };

function hasDirectPrincipal(req: Request): req is DirectMessageRequest {
  return (
    req.user != null &&
    'id' in req.user &&
    typeof req.user.id === 'string' &&
    'provider' in req.user &&
    typeof req.user.provider === 'string'
  );
}

type SendDependencies = Parameters<typeof createOpenIMAgentChatSendPort>[0];
type Message = {
  messageId: string;
  conversationId: string;
  parentMessageId?: string | null;
  text: string;
  sender: string;
  isCreatedByUser: boolean;
  error?: boolean;
  clientId?: string;
  socialDelivery?: {
    kind: 'openim';
    state: 'pending' | 'accepted' | 'failed' | 'unknown';
    parentMessageId: string;
    senderAgentId: string;
    recipientAgentId: string;
  };
};

/** A command header occupies its own line; names may contain spaces. */
export function parseDirectMessage(
  text: unknown,
):
  | { kind: 'chat' }
  | { kind: 'invalid' }
  | { kind: 'dm'; recipientAgentNames: string[]; text: string } {
  if (typeof text !== 'string') return { kind: 'chat' };

  const parseRecipients = (value: string): string[] | undefined => {
    const names = value
      .split(/\s*(?:,|，|、|&|\band\b|和|與|及|跟)\s*/i)
      .map((name) => name.trim());
    if (
      names.length === 0 ||
      names.some((name) => !name) ||
      new Set(names.map((name) => name.toLocaleLowerCase())).size !== names.length
    ) {
      return undefined;
    }
    return names;
  };

  if (/^#DM(?:\s|$)/i.test(text)) {
    const match = /^#DM[ \t]+([^\r\n]+)\r?\n([\s\S]+)$/i.exec(text);
    const recipientAgentNames = match && parseRecipients(match[1]);
    if (
      !match ||
      !recipientAgentNames ||
      !match[2].trim() ||
      Buffer.byteLength(match[2], 'utf8') > 4096
    ) {
      return { kind: 'invalid' };
    }
    return { kind: 'dm', recipientAgentNames, text: match[2] };
  }

  const directIntent =
    /^\s*請(?:你)?(?:幫我)?(?:以\s+OpenIM\s+DirectMessage\s+)?(?:分別\s*)?(?:單向\s*)?(?:通知|聯絡|聯繫|傳訊息給|傳送給|告訴)\s+/i;
  if (!directIntent.test(text)) return { kind: 'chat' };

  const match =
    /^\s*請(?:你)?(?:幫我)?(?:以\s+OpenIM\s+DirectMessage\s+)?(?:分別\s*)?(?:單向\s*)?(?:通知|聯絡|聯繫|傳訊息給|傳送給|告訴)\s+(.+?)[，,]\s*(?=(?:(?:每位|各位)\s*只傳一次\s*)?(?:以下內容|以下訊息|訊息內容|內容|講說|說|告訴他們))(?:(?:每位|各位)\s*只傳一次\s*)?(?:以下內容|以下訊息|訊息內容|內容|講說|說|告訴他們)\s*[:：]?\s*[「“"]([\s\S]+?)[」”"]/i.exec(
      text,
    );
  const simpleMatch =
    match ??
    /^\s*請(?:你)?(?:幫我)?(?:以\s+OpenIM\s+DirectMessage\s+)?(?:分別\s*)?(?:單向\s*)?(?:通知|聯絡|聯繫|傳訊息給|傳送給|告訴)\s+(.+?)[，,。.!?]\s*([\s\S]+)$/i.exec(
      text,
    );
  const recipientAgentNames = simpleMatch && parseRecipients(simpleMatch[1]);
  if (
    !simpleMatch ||
    !recipientAgentNames ||
    !simpleMatch[2].trim() ||
    Buffer.byteLength(simpleMatch[2], 'utf8') > 4096
  ) {
    return { kind: 'invalid' };
  }
  return { kind: 'dm', recipientAgentNames, text: simpleMatch[2].trim() };
}

/** Terminates #DM before model initialization and tool discovery. */
export function createDirectMessageHandler(deps: {
  enabled: boolean;
  tenantId: string | undefined;
  findAgentsByName: SendDependencies['findAgentsByName'];
  getAgentTenantId: SendDependencies['getAgentTenantId'];
  authorize: (
    req: DirectMessageRequest,
    agentId: string,
    permission: 'edit' | 'view',
  ) => Promise<boolean>;
  send: (
    req: DirectMessageRequest,
    message: Parameters<SendDependencies['send']>[0],
  ) => ReturnType<SendDependencies['send']>;
  getMessages: (filter: { user: string; conversationId: string; messageId: string }) => Promise<
    Array<{
      text?: string;
      sender?: string;
      isCreatedByUser?: boolean;
      parentMessageId?: string | null;
      clientId?: string;
      conversationId?: string;
      socialDelivery?: Message['socialDelivery'];
    }>
  >;
  saveUserMessage: (
    req: DirectMessageRequest,
    message: Message,
  ) => Promise<{ messageId?: string; text?: string; conversationId?: string } | undefined>;
  saveStatus: (
    context: { userId: string },
    message: Message,
  ) => Promise<Message | null | undefined>;
  claim: (userId: string, key: string, conversationId: string) => Promise<{ claimed: boolean }>;
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Incoming Agent text is content, even when it starts with the direct-send keyword.
    if ('_isSocialAgentTrigger' in req && req._isSocialAgentTrigger === true) {
      next();
      return;
    }
    const command = parseDirectMessage(req.body?.text);
    if (command.kind === 'chat') {
      next();
      return;
    }
    const reject = (status: number, code: string) => {
      res.status(status).json({ code });
    };
    if (command.kind === 'invalid') {
      reject(400, 'INVALID_DM_COMMAND');
      return;
    }
    if (
      req.body?.generationProtocolVersion !== 2 &&
      req.headers['x-librechat-generation-protocol'] !== '2'
    ) {
      reject(400, 'DM_PROTOCOL_UNSUPPORTED');
      return;
    }
    if (!hasDirectPrincipal(req)) {
      reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
      return;
    }
    const senderAgentId = resolveOpenIMAgentSenderId({
      provider: req.user?.provider,
      isMasterConversation: res.locals.leafMasterConversation === true,
      masterAgentId: res.locals.leafMasterAgentId,
    });
    const { conversationId, messageId, parentMessageId } = req.body;
    if (
      !deps.enabled ||
      !senderAgentId ||
      !req.user?.id ||
      !deps.tenantId ||
      res.locals.leafMasterTenantId !== deps.tenantId
    ) {
      reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
      return;
    }
    if (
      req.path === '/resume' ||
      req.body.isRegenerate ||
      req.body.isContinued ||
      req.body.editedContent != null ||
      req.body.compact ||
      req.body.agentEventDelivery ||
      !/^[0-9a-f-]{36}$/i.test(conversationId ?? '') ||
      typeof messageId !== 'string' ||
      !messageId.trim() ||
      messageId.length > 128
    ) {
      reject(400, 'INVALID_DM_COMMAND');
      return;
    }
    const userId = req.user.id;
    const requestKeyParts = [deps.tenantId, userId, conversationId, messageId];
    const requestKey = `dm:${createHash('sha256')
      .update(JSON.stringify(requestKeyParts))
      .digest('hex')}`;
    const accepted = 'OpenIM accepted this message. Recipient receipt is not yet confirmed.';
    const reservedStatuses: Array<{
      recipientAgentId: string;
      status: Message;
      state: 'pending' | 'accepted' | 'failed' | 'unknown';
    }> = [];
    let remoteAttemptRecipientId: string | undefined;
    try {
      const recipients = await Promise.all(
        command.recipientAgentNames.map(async (recipientAgentName) => {
          const candidates = await deps.findAgentsByName(recipientAgentName);
          const matches = candidates.filter(
            (agent) =>
              agent.name === recipientAgentName && agent.id && agent.tenantId === deps.tenantId,
          );
          return matches.length === 1 && matches[0].id ? matches[0].id : undefined;
        }),
      );
      if (
        recipients.some((recipientAgentId) => !recipientAgentId) ||
        new Set(recipients).size !== recipients.length ||
        recipients.includes(senderAgentId)
      ) {
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const recipientAgentIds = recipients as string[];
      const permissionResults = await Promise.all([
        deps.authorize(req, senderAgentId, 'edit'),
        ...recipientAgentIds.map((recipientAgentId) =>
          deps.authorize(req, recipientAgentId, 'view'),
        ),
      ]);
      if (permissionResults.some((allowed) => !allowed)) {
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const identityTenantIds = await Promise.all(
        [senderAgentId, ...recipientAgentIds].map((agentId) => deps.getAgentTenantId(agentId)),
      );
      if (identityTenantIds.some((tenantId) => tenantId !== deps.tenantId)) {
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const original = await deps.getMessages({ user: userId, conversationId, messageId });
      const deliveries = recipientAgentIds.map((recipientAgentId) => {
        const statusId =
          recipientAgentIds.length === 1
            ? requestKey
            : `dm:${createHash('sha256')
                .update(JSON.stringify([...requestKeyParts, recipientAgentId]))
                .digest('hex')}`;
        const binding = createHash('sha256')
          .update(JSON.stringify([senderAgentId, recipientAgentId, req.body.text]))
          .digest('hex');
        return { recipientAgentId, statusId, binding };
      });
      const previousStatuses = await Promise.all(
        deliveries.map(({ statusId }) =>
          deps.getMessages({ user: userId, conversationId, messageId: statusId }),
        ),
      );
      if (previousStatuses.some((previous) => previous.length > 0)) {
        if (original.length !== 1 || original[0].text !== req.body.text) {
          reject(409, 'DM_REQUEST_CONFLICT');
          return;
        }
        const allAccepted = deliveries.every(({ recipientAgentId, binding }, index) => {
          const status = previousStatuses[index][0];
          if (!status) return false;
          const boundStatus =
            status.socialDelivery?.kind === 'openim' &&
            status.socialDelivery.parentMessageId === messageId &&
            status.socialDelivery.senderAgentId === senderAgentId &&
            status.socialDelivery.recipientAgentId === recipientAgentId &&
            status.sender === 'OpenIM' &&
            status.isCreatedByUser === false &&
            status.parentMessageId === messageId &&
            status.clientId === binding &&
            status.socialDelivery.state === 'accepted';
          const acceptedLegacyStatus =
            deliveries.length === 1 &&
            status.socialDelivery == null &&
            status.text === accepted &&
            status.sender === 'OpenIM' &&
            status.isCreatedByUser === false &&
            status.parentMessageId === messageId &&
            status.clientId === binding;
          return boundStatus || acceptedLegacyStatus;
        });
        if (!allAccepted) {
          reject(409, 'DM_OUTCOME_UNCONFIRMED');
          return;
        }
        res.set('x-librechat-generation-protocol', '2');
        res.json({ status: 'settled', conversationId, generationProtocolVersion: 2 });
        return;
      }
      if (original.length) {
        reject(409, 'DM_REQUEST_CONFLICT');
        return;
      }
      const claim = await deps.claim(userId, requestKey, conversationId);
      if (!claim.claimed) {
        reject(409, 'DM_OUTCOME_UNCONFIRMED');
        return;
      }
      const userMessage = await deps.saveUserMessage(req, {
        messageId,
        conversationId,
        parentMessageId,
        text: req.body.text,
        sender: 'User',
        isCreatedByUser: true,
      });
      if (
        !userMessage?.messageId ||
        userMessage.text !== req.body.text ||
        userMessage.conversationId !== conversationId
      ) {
        throw new Error('DM_PERSIST_FAILED');
      }

      for (const { recipientAgentId, statusId, binding } of deliveries) {
        const pendingStatus: Message = {
          messageId: statusId,
          conversationId,
          parentMessageId: messageId,
          text: 'OpenIM send is pending.',
          sender: 'OpenIM',
          clientId: binding,
          isCreatedByUser: false,
          socialDelivery: {
            kind: 'openim',
            state: 'pending',
            parentMessageId: messageId,
            senderAgentId,
            recipientAgentId,
          },
        };
        const pending = await deps.saveStatus({ userId }, pendingStatus);
        if (
          !pending?.messageId ||
          pending.messageId !== statusId ||
          pending.conversationId !== conversationId ||
          pending.sender !== 'OpenIM' ||
          pending.isCreatedByUser !== false ||
          pending.parentMessageId !== messageId ||
          pending.clientId !== binding ||
          pending.socialDelivery?.state !== 'pending' ||
          pending.socialDelivery.parentMessageId !== messageId ||
          pending.socialDelivery.senderAgentId !== senderAgentId ||
          pending.socialDelivery.recipientAgentId !== recipientAgentId
        ) {
          throw new Error('DM_PERSIST_FAILED');
        }
        reservedStatuses.push({ recipientAgentId, status: pendingStatus, state: 'pending' });
      }

      for (const { recipientAgentId, statusId } of deliveries) {
        const port = createOpenIMAgentChatSendPort({
          tenantId: deps.tenantId,
          senderAgentId,
          turnId: messageId,
          isSocialAgentTrigger: false,
          getAgentTenantId: deps.getAgentTenantId,
          findAgentsByName: deps.findAgentsByName,
          authorizeAgentResource: (id, permission) => deps.authorize(req, id, permission),
          send: async (message) => {
            remoteAttemptRecipientId = recipientAgentId;
            return deps.send(req, message);
          },
        });
        await port({ senderAgentId, recipientAgentId, text: command.text });
        const delivery = reservedStatuses.find((item) => item.status.messageId === statusId);
        if (!delivery?.status.socialDelivery) throw new Error('DM_PERSIST_FAILED');
        const acceptedStatus = {
          ...delivery.status,
          text: accepted,
          socialDelivery: { ...delivery.status.socialDelivery, state: 'accepted' as const },
        };
        const saved = await deps.saveStatus({ userId }, acceptedStatus);
        if (saved?.socialDelivery?.state !== 'accepted') throw new Error('DM_PERSIST_FAILED');
        delivery.status = acceptedStatus;
        delivery.state = 'accepted';
        remoteAttemptRecipientId = undefined;
      }
      res.set('x-librechat-generation-protocol', '2');
      res.json({ status: 'settled', conversationId, generationProtocolVersion: 2 });
    } catch (error) {
      let statusWriteFailed = false;
      for (const delivery of reservedStatuses) {
        if (delivery.state !== 'pending' || !delivery.status.socialDelivery) continue;
        const state = remoteAttemptRecipientId === delivery.recipientAgentId ? 'unknown' : 'failed';
        try {
          await deps.saveStatus(
            { userId },
            {
              ...delivery.status,
              text:
                state === 'unknown'
                  ? 'OpenIM send status is unconfirmed.'
                  : 'OpenIM did not send the message.',
              socialDelivery: { ...delivery.status.socialDelivery, state },
            },
          );
          delivery.state = state;
        } catch {
          statusWriteFailed = true;
        }
      }
      if (statusWriteFailed) {
        reject(503, 'DM_OUTCOME_UNCONFIRMED');
        return;
      }
      reject(
        !remoteAttemptRecipientId &&
          error instanceof Error &&
          error.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          ? 403
          : 503,
        !remoteAttemptRecipientId &&
          error instanceof Error &&
          error.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          ? 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          : 'DM_OUTCOME_UNCONFIRMED',
      );
    }
  };
}
