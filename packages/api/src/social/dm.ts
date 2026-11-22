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
  | { kind: 'dm'; recipientAgentName: string; text: string } {
  if (typeof text !== 'string' || !/^#DM(?:\s|$)/i.test(text)) return { kind: 'chat' };
  const match = /^#DM[ \t]+([^\r\n]+)\r?\n([\s\S]+)$/i.exec(text);
  if (!match || !match[1].trim() || !match[2].trim() || Buffer.byteLength(match[2], 'utf8') > 4096)
    return { kind: 'invalid' };
  return { kind: 'dm', recipientAgentName: match[1].trim(), text: match[2] };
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
    const digest = createHash('sha256')
      .update(JSON.stringify([deps.tenantId, userId, conversationId, messageId]))
      .digest('hex');
    const statusId = `dm:${digest}`;
    const accepted = 'OpenIM accepted this message. Recipient receipt is not yet confirmed.';
    let reservedStatus: Message | undefined;
    let remoteAttemptStarted = false;
    try {
      const candidates = await deps.findAgentsByName(command.recipientAgentName);
      const matches = candidates.filter(
        (agent) =>
          agent.name === command.recipientAgentName && agent.id && agent.tenantId === deps.tenantId,
      );
      if (matches.length !== 1 || !matches[0].id) {
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const recipientAgentId = matches[0].id;
      if (
        !(await deps.authorize(req, senderAgentId, 'edit')) ||
        !(await deps.authorize(req, recipientAgentId, 'view'))
      ) {
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const binding = createHash('sha256')
        .update(JSON.stringify([senderAgentId, recipientAgentId, req.body.text]))
        .digest('hex');
      const original = await deps.getMessages({ user: userId, conversationId, messageId });
      const previous = await deps.getMessages({
        user: userId,
        conversationId,
        messageId: statusId,
      });
      if (previous.length) {
        if (original.length !== 1 || original[0].text !== req.body.text) {
          reject(409, 'DM_REQUEST_CONFLICT');
          return;
        }
        const status = previous[0];
        const boundStatus =
          status.socialDelivery?.kind === 'openim' &&
          status.socialDelivery.parentMessageId === messageId &&
          status.socialDelivery.senderAgentId === senderAgentId &&
          status.socialDelivery.recipientAgentId === recipientAgentId &&
          status.sender === 'OpenIM' &&
          status.isCreatedByUser === false &&
          status.parentMessageId === messageId &&
          status.clientId === binding;
        const acceptedLegacyStatus =
          status.socialDelivery == null &&
          status.text === accepted &&
          status.sender === 'OpenIM' &&
          status.isCreatedByUser === false &&
          status.parentMessageId === messageId &&
          status.clientId === binding;
        if (!boundStatus && !acceptedLegacyStatus) {
          reject(409, 'DM_OUTCOME_UNCONFIRMED');
          return;
        }
        if (boundStatus && status.socialDelivery?.state !== 'accepted') {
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
      const claim = await deps.claim(userId, statusId, conversationId);
      if (!claim.claimed) {
        reject(409, 'DM_OUTCOME_UNCONFIRMED');
        return;
      }
      const port = createOpenIMAgentChatSendPort({
        tenantId: deps.tenantId,
        senderAgentId,
        turnId: messageId,
        isSocialAgentTrigger: false,
        getAgentTenantId: deps.getAgentTenantId,
        findAgentsByName: deps.findAgentsByName,
        authorizeAgentResource: (id, permission) => deps.authorize(req, id, permission),
        send: async (message) => {
          // Persist the attempt before network I/O. An ambiguous failure is never resent.
          const context = { userId };
          const userMessage = await deps.saveUserMessage(req, {
            messageId,
            conversationId,
            parentMessageId,
            text: req.body.text,
            sender: 'User',
            isCreatedByUser: true,
          });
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
          const pending = await deps.saveStatus(context, pendingStatus);
          if (
            !userMessage?.messageId ||
            userMessage.text !== req.body.text ||
            userMessage.conversationId !== conversationId ||
            !pending?.messageId ||
            pending.conversationId !== conversationId ||
            pending.sender !== 'OpenIM' ||
            pending.isCreatedByUser !== false ||
            pending.parentMessageId !== messageId ||
            pending.clientId !== binding ||
            pending.socialDelivery?.state !== 'pending' ||
            pending.socialDelivery.parentMessageId !== messageId ||
            pending.socialDelivery.senderAgentId !== senderAgentId ||
            pending.socialDelivery.recipientAgentId !== recipientAgentId
          )
            throw new Error('DM_PERSIST_FAILED');
          reservedStatus = pendingStatus;
          remoteAttemptStarted = true;
          return deps.send(req, message);
        },
      });
      await port({ senderAgentId, recipientAgentId, text: command.text });
      if (!reservedStatus?.socialDelivery) throw new Error('DM_PERSIST_FAILED');
      const saved = await deps.saveStatus(
        { userId },
        {
          ...reservedStatus,
          text: accepted,
          socialDelivery: { ...reservedStatus.socialDelivery, state: 'accepted' },
        },
      );
      if (saved?.socialDelivery?.state !== 'accepted') throw new Error('DM_PERSIST_FAILED');
      res.set('x-librechat-generation-protocol', '2');
      res.json({ status: 'settled', conversationId, generationProtocolVersion: 2 });
    } catch (error) {
      if (reservedStatus?.socialDelivery) {
        const state = remoteAttemptStarted ? 'unknown' : 'failed';
        try {
          await deps.saveStatus(
            { userId },
            {
              ...reservedStatus,
              text:
                state === 'unknown'
                  ? 'OpenIM send status is unconfirmed.'
                  : 'OpenIM did not send the message.',
              socialDelivery: { ...reservedStatus.socialDelivery, state },
            },
          );
        } catch {
          reject(503, 'DM_OUTCOME_UNCONFIRMED');
          return;
        }
      }
      reject(
        !remoteAttemptStarted &&
          error instanceof Error &&
          error.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          ? 403
          : 503,
        !remoteAttemptStarted &&
          error instanceof Error &&
          error.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          ? 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          : 'DM_OUTCOME_UNCONFIRMED',
      );
    }
  };
}
