import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AgentCommunicationAvailability, AgentCommunicationContext } from './communication';
import type { OpenIMAgentRejectionReason } from './openIMAgentSend';
import {
  createOpenIMAgentChatSendPort,
  isOpenIMAgentPreflightFailure,
  resolveOpenIMAgentSenderId,
} from './openIMAgentSend';
import { createAgentMessageFenceHost } from './messageFenceHost';
import { isDirectSendNotSentError } from './directDelivery';

type DirectMessageRequest = Request & {
  user: {
    id: string;
    provider?: string;
    name?: string;
    role?: string;
    idOnTheSource?: string;
  };
};

const CONVERSATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
type MessageFenceReservationDependencies = Pick<
  Parameters<typeof createDirectMessageHandler>[0],
  'tenantId' | 'getMessageFenceKey' | 'createMessageFenceStore' | 'inMessageFenceOwnerScope'
>;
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

function createMessageFenceReservation(
  deps: MessageFenceReservationDependencies,
  input: {
    ownerUserId: string;
    conversationId: unknown;
    senderAgentId: string;
    authorize: () => Promise<boolean>;
  },
): SendDependencies['reserveMessage'] {
  const signingKey = deps.getMessageFenceKey?.();
  if (
    !deps.tenantId ||
    !deps.createMessageFenceStore ||
    !deps.inMessageFenceOwnerScope ||
    typeof signingKey !== 'string' ||
    !/^[a-fA-F0-9]{64}$/.test(signingKey) ||
    typeof input.conversationId !== 'string' ||
    !input.conversationId ||
    input.conversationId.trim() !== input.conversationId
  )
    return undefined;
  return createAgentMessageFenceHost({
    tenantId: deps.tenantId,
    ownerUserId: input.ownerUserId,
    conversationId: input.conversationId,
    senderAgentId: input.senderAgentId,
    signingKey,
    authorize: input.authorize,
    createStore: deps.createMessageFenceStore,
    inOwnerScope: deps.inMessageFenceOwnerScope,
  });
}

/** Names may contain spaces; #DM commands can use a header line or inline instruction. */
export function parseDirectMessage(text: unknown):
  | { kind: 'chat' }
  | { kind: 'invalid' }
  | {
      kind: 'dm';
      candidates: Array<{ recipientNames: string[]; text: string; sendable: boolean }>;
    } {
  if (typeof text !== 'string') return { kind: 'chat' };

  const parseRecipientCandidates = (
    value: string,
    messageText: string,
    isLiteralMention: boolean,
    sendable: boolean,
  ): Array<{ recipientNames: string[]; text: string; sendable: boolean }> => {
    const completeName = value.trim();
    if (!completeName || !messageText.trim()) return [];
    let nameVariants = [completeName];
    if (!isLiteralMention) {
      // Plain prefixes are syntax, not database-dependent name alternatives; use @ for literal names.
      const englishPrefix = /^to[ \t]+(.+)$/iu.exec(completeName);
      const chinesePrefix = /^(?:給|给)[ \t]*(.+)$/u.exec(completeName);
      const strippedPrefix = englishPrefix?.[1]?.trim() ?? chinesePrefix?.[1]?.trim();
      if (strippedPrefix) nameVariants = [strippedPrefix];
    }
    const candidates: Array<{ recipientNames: string[]; text: string; sendable: boolean }> = [];
    for (const name of new Set(nameVariants)) {
      const splitNames = name
        .split(/\s*(?:,|，|、|&|\band\b|和|與|及|跟)\s*/i)
        .map((part) => part.trim());
      const recipientNameGroups = [[name]];
      if (
        splitNames.length > 1 &&
        splitNames.every(Boolean) &&
        new Set(splitNames.map((part) => part.toLocaleLowerCase())).size === splitNames.length
      ) {
        recipientNameGroups.push(splitNames);
      }
      for (const recipientNames of recipientNameGroups) {
        candidates.push({ recipientNames, text: messageText, sendable });
      }
    }
    return candidates;
  };

  const dmCommand =
    /^\s*(?:(?:(?:請|请)?(?:你|您)?|(?:你|您)?(?:請|请)?)(?:幫我|帮我)?(?:傳(?:送)?(?:訊息|消息)?|传(?:送)?(?:訊息|消息)?|發送|发送|發|发|聯絡|联络)[ \t]*)?#DM([\s\S]*)$/iu.exec(
      text,
    );
  if (dmCommand) {
    const rawBody = dmCommand[1].trimStart();
    const isLiteralMention = rawBody.startsWith('@');
    const commandBody = isLiteralMention ? rawBody.slice(1) : rawBody;
    const newlineIndex = commandBody.indexOf('\n');
    const candidates: Array<{ recipientNames: string[]; text: string; sendable: boolean }> = [];
    let primaryBodyOversized = false;
    let primaryBoundaryInvalid = false;
    const addBoundary = (header: string, messageText: string, sendable: boolean) => {
      if (sendable && (!header.trim() || !messageText.trim())) {
        primaryBoundaryInvalid = true;
        return;
      }
      if (sendable && Buffer.byteLength(messageText, 'utf8') > 4096) {
        primaryBodyOversized = true;
        return;
      }
      candidates.push(...parseRecipientCandidates(header, messageText, isLiteralMention, sendable));
    };

    if (newlineIndex >= 0) {
      const firstLine = commandBody.slice(0, newlineIndex).replace(/\r$/, '');
      const followingLines = commandBody.slice(newlineIndex + 1);
      const lineColonIndexes = [...firstLine.matchAll(/[:：]/gu)].map((match) => match.index!);
      if (lineColonIndexes.length === 0) {
        addBoundary(firstLine, followingLines, true);
      } else {
        const [firstColonIndex, ...laterColonIndexes] = lineColonIndexes;
        const colonBody = firstLine.slice(firstColonIndex + 1).trimStart();
        const bodyWithFollowingLines = colonBody
          ? `${colonBody}\n${followingLines}`
          : followingLines;
        addBoundary(firstLine.slice(0, firstColonIndex), bodyWithFollowingLines, true);
        for (const colonIndex of laterColonIndexes) {
          const laterColonBody = firstLine.slice(colonIndex + 1).trimStart();
          addBoundary(
            firstLine.slice(0, colonIndex),
            laterColonBody ? `${laterColonBody}\n${followingLines}` : followingLines,
            false,
          );
        }
      }
    } else {
      const colonIndexes: number[] = [];
      for (let index = 0; index < commandBody.length; index++) {
        if (commandBody[index] === ':' || commandBody[index] === '：') colonIndexes.push(index);
      }
      const instructionBoundaryPattern =
        /[ \t]+(?=(?:請|请|麻煩|麻烦|幫|帮|要|告訴|告诉|通知|計算|计算|回覆|回复|please\b|ask\b|tell\b|calculate\b))/giu;
      const instructionMatch = instructionBoundaryPattern.exec(commandBody);
      const mentionRoleMatch = isLiteralMention
        ? /^(.+?\b(?:agent|assistant))[ \t]+([\s\S]+)$/iu.exec(commandBody)
        : undefined;
      const roleInstructionMatch = isLiteralMention
        ? undefined
        : /^(.+?\b(?:agent|assistant))((?:請|请|麻煩|麻烦|幫|帮|通知|計算|计算|回覆|回复|please\b|ask\b|tell\b|calculate\b)[\s\S]+)$/iu.exec(
            commandBody,
          );
      const instructionIndex = instructionMatch?.index;
      const roleBoundaryMatch = isLiteralMention ? mentionRoleMatch : roleInstructionMatch;
      const roleBoundaryNameCount =
        roleBoundaryMatch?.[1].match(/\b(?:agent|assistant)\b/giu)?.length ?? 0;
      const roleInstructionIndex =
        roleBoundaryMatch && roleBoundaryNameCount === 1 ? roleBoundaryMatch[1].length : undefined;
      let inlineIndex = instructionIndex ?? roleInstructionIndex;
      if (instructionIndex != null && roleInstructionIndex != null) {
        inlineIndex = Math.min(instructionIndex, roleInstructionIndex);
      }
      const firstColonIndex = colonIndexes[0];
      const mentionColonEndsRole =
        isLiteralMention &&
        firstColonIndex != null &&
        /\b(?:agent|assistant)[ \t]*$/iu.test(commandBody.slice(0, firstColonIndex));

      if (
        isLiteralMention &&
        firstColonIndex != null &&
        (inlineIndex == null || firstColonIndex < inlineIndex || mentionColonEndsRole)
      ) {
        addBoundary(
          commandBody.slice(0, firstColonIndex),
          commandBody.slice(firstColonIndex + 1).trimStart(),
          true,
        );
        for (const colonIndex of colonIndexes.slice(1)) {
          addBoundary(
            commandBody.slice(0, colonIndex),
            commandBody.slice(colonIndex + 1).trimStart(),
            false,
          );
        }
      } else if (
        inlineIndex != null &&
        (firstColonIndex == null || inlineIndex < firstColonIndex || isLiteralMention)
      ) {
        let inlineBodyIndex = inlineIndex;
        if (instructionIndex != null && instructionIndex === inlineIndex) {
          inlineBodyIndex += instructionMatch?.[0].length ?? 0;
        }
        const inlineText = commandBody.slice(inlineBodyIndex).trimStart();
        if (
          isLiteralMention &&
          (/^(?:agent|assistant)\b/i.test(inlineText) ||
            /\b(?:agent|assistant)\b/i.test(inlineText) ||
            /^(?:and|&|,|，|、|及|和|與|与|跟)\s/i.test(inlineText))
        ) {
          return { kind: 'invalid' };
        }
        addBoundary(commandBody.slice(0, inlineIndex), inlineText, true);
        for (const colonIndex of colonIndexes.filter((index) => index > inlineIndex)) {
          addBoundary(
            commandBody.slice(0, colonIndex),
            commandBody.slice(colonIndex + 1).trimStart(),
            false,
          );
        }
      } else if (firstColonIndex != null) {
        addBoundary(
          commandBody.slice(0, firstColonIndex),
          commandBody.slice(firstColonIndex + 1).trimStart(),
          true,
        );
        for (const colonIndex of colonIndexes.slice(1)) {
          addBoundary(
            commandBody.slice(0, colonIndex),
            commandBody.slice(colonIndex + 1).trimStart(),
            false,
          );
        }
      }
    }

    const uniqueCandidates = [
      ...new Map(
        candidates
          .filter((candidate) => Buffer.byteLength(candidate.text, 'utf8') <= 4096)
          .map((candidate) => [
            JSON.stringify([candidate.recipientNames, candidate.text, candidate.sendable]),
            candidate,
          ]),
      ).values(),
    ];
    if (primaryBoundaryInvalid || primaryBodyOversized || uniqueCandidates.length === 0) {
      return { kind: 'invalid' };
    }
    return { kind: 'dm', candidates: uniqueCandidates };
  }

  const explicitDmRequest =
    /^\s*(?:(?:請|请|麻煩|麻烦|please)\s*)?(?:(?:你|您)\s*)?(?:(?:幫我|帮我)\s*)?(?:用|使用|透過|通过|通過|經由|经由|傳(?:送)?(?:訊息|消息)?|传(?:送)?(?:訊息|消息)?|發送|发送|聯絡|联络|send(?:[ \t]+(?:a[ \t]+)?message)?[ \t]+via)[ \t]*#DM\b/iu;
  if (explicitDmRequest.test(text)) return { kind: 'invalid' };

  return { kind: 'chat' };
}

/** Terminates #DM before model initialization and tool discovery. */
export function createDirectMessageHandler(deps: {
  enabled: boolean;
  tenantId: string | undefined;
  reportAgentSendRejection?: SendDependencies['reportRejection'];
  getAccessibleAgentIds: (req: DirectMessageRequest) => Promise<string[] | null>;
  listAgents: (
    accessibleAgentIds: string[] | null,
  ) => Promise<Array<{ id?: string; name?: string; tenantId?: string | null }>>;
  logCommunicationContextUnavailable?: () => void;
  logSocialCommunicationBinding?: (state: {
    enabled: boolean;
    principal: boolean;
    senderBound: boolean;
    tenantMatches: boolean;
    freshTurn: boolean;
    turnIdPresent: boolean;
    channelBound: boolean;
  }) => void;
  logAgentCommunicationAvailability?: (
    state: AgentCommunicationAvailability & {
      enabled: boolean;
      principal: boolean;
      senderBound: boolean;
      tenantMatches: boolean;
      freshTurn: boolean;
      turnIdPresent: boolean;
      channelBound: boolean;
    },
  ) => void;
  findAgentsByName: SendDependencies['findAgentsByName'];
  getAgentTenantId: SendDependencies['getAgentTenantId'];
  prepareMessageHistory?: (
    req: DirectMessageRequest,
    payload: Parameters<NonNullable<SendDependencies['prepareHistory']>>[0],
  ) => ReturnType<NonNullable<SendDependencies['prepareHistory']>>;
  authorize: (
    req: DirectMessageRequest,
    agentId: string,
    permission: 'edit' | 'view',
  ) => Promise<boolean>;
  /** Revalidates the server-bound sender against the owned conversation and live action ACL. */
  authorizeSenderAction?: (
    req: DirectMessageRequest,
    context: { senderAgentId: string; conversationId: string },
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
  getMessageFenceKey?: () => string;
  createMessageFenceStore?: Parameters<typeof createAgentMessageFenceHost>[0]['createStore'];
  inMessageFenceOwnerScope?: Parameters<typeof createAgentMessageFenceHost>[0]['inOwnerScope'];
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const reportRejection = (reason: OpenIMAgentRejectionReason) => {
      try {
        deps.reportAgentSendRejection?.(reason, 'initial');
      } catch {
        // Diagnostic logging must not change the authorization result.
      }
    };
    const freshTurn =
      req.path !== '/resume' &&
      req.body?.compact !== true &&
      !req.body?.isRegenerate &&
      !req.body?.isContinued &&
      req.body?.editedContent == null;
    const getCurrentSenderId = () =>
      resolveOpenIMAgentSenderId({
        provider: hasDirectPrincipal(req) ? req.user.provider : undefined,
        isMasterConversation: res.locals.leafMasterConversation === true,
        masterAgentId: res.locals.leafMasterAgentId,
        specialAgentId: res.locals.leafSpecialAgentId,
      });
    const getCurrentMasterAgentId = () =>
      res.locals.leafMasterConversation === true
        ? res.locals.leafMasterAgentId
        : res.locals.leafCanonicalMasterRecipientId;
    const authorizeSender = async (
      senderAgentId: string,
      conversationId: unknown,
    ): Promise<boolean> => {
      if (!hasDirectPrincipal(req)) return false;
      if (senderAgentId !== getCurrentSenderId()) return false;
      if (!deps.authorizeSenderAction) {
        return req.user?.provider === 'leaf' ? false : deps.authorize(req, senderAgentId, 'edit');
      }
      if (
        typeof conversationId !== 'string' ||
        !conversationId ||
        conversationId.trim() !== conversationId
      )
        return false;
      if (!deps.tenantId || res.locals.leafMasterTenantId !== deps.tenantId) return false;
      return deps.authorizeSenderAction(req, { senderAgentId, conversationId });
    };
    let boundCommunicationKey: string | undefined;
    const clearCommunicationBinding = () => {
      delete res.locals.agentCommunicationSenderId;
      delete res.locals.agentCommunicationSend;
      delete res.locals.agentCommunicationContext;
      boundCommunicationKey = undefined;
    };
    const bindCommunication = async (
      turnId: string | undefined,
      resumedConversationId?: string,
    ): Promise<boolean> => {
      const currentSenderId = getCurrentSenderId();
      const currentMasterAgentId = getCurrentMasterAgentId();
      const conversationId = resumedConversationId ?? req.body?.conversationId;
      if (
        deps.enabled &&
        currentSenderId &&
        hasDirectPrincipal(req) &&
        deps.tenantId &&
        res.locals.leafMasterTenantId === deps.tenantId &&
        typeof conversationId === 'string' &&
        CONVERSATION_ID_PATTERN.test(conversationId) &&
        typeof turnId === 'string' &&
        turnId.trim() === turnId &&
        turnId.length > 0 &&
        turnId.length <= 128
      ) {
        const bindingKey = `${req.user.id}:${conversationId}:${currentSenderId}:${turnId}`;
        if (boundCommunicationKey === bindingKey) return true;
        clearCommunicationBinding();
        let senderActionAllowed = false;
        try {
          senderActionAllowed = await authorizeSender(currentSenderId, conversationId);
        } catch {
          // An unavailable authority service must not expose the send capability.
        }
        if (!senderActionAllowed) return false;
        res.locals.agentCommunicationSenderId = currentSenderId;
        const reserveMessage = createMessageFenceReservation(deps, {
          ownerUserId: req.user.id,
          conversationId,
          senderAgentId: currentSenderId,
          authorize: () => authorizeSender(currentSenderId, conversationId),
        });
        res.locals.agentCommunicationSend = createOpenIMAgentChatSendPort({
          reportRejection: deps.reportAgentSendRejection,
          tenantId: deps.tenantId,
          senderAgentId: currentSenderId,
          masterAgentId: currentMasterAgentId,
          turnId,
          isSocialAgentTrigger: false,
          getAgentTenantId: deps.getAgentTenantId,
          findAgentsByName: deps.findAgentsByName,
          authorizeAgentResource: (id, permission) =>
            id === currentSenderId && permission === 'edit'
              ? authorizeSender(id, conversationId)
              : deps.authorize(req, id, permission),
          reserveMessage,
          prepareHistory: deps.prepareMessageHistory
            ? (payload) => deps.prepareMessageHistory!(req, payload)
            : undefined,
          send: (message) => deps.send(req, message),
        });
        const communicationContext: AgentCommunicationContext = {
          role: currentSenderId === currentMasterAgentId ? 'Master Agent' : 'Special Agent',
          ...(currentSenderId !== currentMasterAgentId &&
          typeof currentMasterAgentId === 'string' &&
          currentMasterAgentId.trim() === currentMasterAgentId
            ? { canonicalMasterBound: true }
            : {}),
          ...(typeof req.user.name === 'string' && req.user.name.trim() !== ''
            ? { userName: req.user.name.trim() }
            : {}),
          colleagues: [],
        };
        res.locals.agentCommunicationContext = communicationContext;
        boundCommunicationKey = bindingKey;
        try {
          const accessibleAgentIds = await deps.getAccessibleAgentIds(req);
          const agentRecords = await deps.listAgents(accessibleAgentIds);
          const nameCounts = new Map<string, number>();
          const tenantAgentRecords = agentRecords.flatMap((agent) => {
            const name = agent.name?.trim();
            if (typeof agent.id !== 'string' || !name || agent.tenantId !== deps.tenantId) {
              return [];
            }
            const nameKey = name.toLocaleLowerCase('en-US');
            nameCounts.set(nameKey, (nameCounts.get(nameKey) ?? 0) + 1);
            return [{ id: agent.id, name, nameKey }];
          });
          communicationContext.colleagues = tenantAgentRecords
            .filter((agent) => agent.id !== currentSenderId && nameCounts.get(agent.nameKey) === 1)
            .map(({ id, name }) => ({
              name,
              role:
                id === currentMasterAgentId
                  ? ('Master Agent' as const)
                  : ('Special Agent' as const),
            }));
        } catch {
          deps.logCommunicationContextUnavailable?.();
        }
        return true;
      }
      clearCommunicationBinding();
      return false;
    };
    if (freshTurn && deps.enabled && hasDirectPrincipal(req)) {
      res.locals.bindAgentCommunicationForConversation = async (input: {
        ownerUserId: string;
        conversationId: string;
        turnId: string;
      }): Promise<boolean> => {
        if (
          !hasDirectPrincipal(req) ||
          input.ownerUserId !== req.user.id ||
          input.conversationId !== req.body?.conversationId ||
          typeof input.conversationId !== 'string' ||
          !CONVERSATION_ID_PATTERN.test(input.conversationId) ||
          typeof input.turnId !== 'string' ||
          !input.turnId.trim() ||
          input.turnId.trim() !== input.turnId ||
          input.turnId.length > 128
        ) {
          clearCommunicationBinding();
          return false;
        }
        return bindCommunication(input.turnId, input.conversationId);
      };
    }
    if (freshTurn && deps.enabled && hasDirectPrincipal(req)) {
      await bindCommunication(req.body?.messageId ?? req.body?.overrideUserMessageId);
    } else if (
      req.path === '/resume' &&
      deps.enabled &&
      getCurrentSenderId() &&
      hasDirectPrincipal(req) &&
      deps.tenantId &&
      res.locals.leafMasterTenantId === deps.tenantId
    ) {
      // Only the resume controller may bind this after claiming the durable paused job.
      res.locals.bindResumedAgentCommunication = async (input: {
        ownerUserId: string;
        conversationId: string;
        agentId: string;
        turnId: string;
      }): Promise<void> => {
        if (
          !hasDirectPrincipal(req) ||
          input.ownerUserId !== req.user.id ||
          !input.conversationId ||
          (req.body?.conversationId && input.conversationId !== req.body.conversationId) ||
          typeof input.agentId !== 'string' ||
          !input.agentId.trim() ||
          input.agentId !== getCurrentSenderId() ||
          typeof input.turnId !== 'string' ||
          !input.turnId.trim() ||
          input.turnId.trim() !== input.turnId
        )
          throw new Error('SOCIAL_AGENT_DM_RESUME_BINDING_INVALID');
        await bindCommunication(input.turnId, input.conversationId);
      };
    }
    // Report the exact initialization gate without recording content or identifiers.
    if (freshTurn) {
      res.locals.logAgentCommunicationAvailability = (state: AgentCommunicationAvailability) => {
        try {
          deps.logAgentCommunicationAvailability?.({
            enabled: deps.enabled,
            principal: hasDirectPrincipal(req),
            senderBound: Boolean(getCurrentSenderId()),
            tenantMatches: Boolean(
              deps.tenantId && res.locals.leafMasterTenantId === deps.tenantId,
            ),
            freshTurn,
            turnIdPresent: Boolean(req.body?.messageId ?? req.body?.overrideUserMessageId),
            channelBound: typeof res.locals.agentCommunicationSend === 'function',
            ...state,
          });
        } catch {
          // Diagnostics must not change whether the Agent can initialize.
        }
      };
    }
    // Incoming Agent text is content, even when it starts with the direct-send keyword.
    if ('_isSocialAgentTrigger' in req && req._isSocialAgentTrigger === true) {
      try {
        deps.logSocialCommunicationBinding?.({
          enabled: deps.enabled,
          principal: hasDirectPrincipal(req),
          senderBound: Boolean(getCurrentSenderId()),
          tenantMatches: Boolean(deps.tenantId && res.locals.leafMasterTenantId === deps.tenantId),
          freshTurn,
          turnIdPresent: Boolean(req.body?.messageId ?? req.body?.overrideUserMessageId),
          channelBound: typeof res.locals.agentCommunicationSend === 'function',
        });
      } catch {
        // Diagnostics must not change whether an incoming turn can execute.
      }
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
      reportRejection('direct_principal_missing');
      reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
      return;
    }
    const senderAgentId = resolveOpenIMAgentSenderId({
      provider: req.user?.provider,
      isMasterConversation: res.locals.leafMasterConversation === true,
      masterAgentId: res.locals.leafMasterAgentId,
      specialAgentId: res.locals.leafSpecialAgentId,
    });
    const { conversationId, messageId, parentMessageId } = req.body;
    if (
      !deps.enabled ||
      !senderAgentId ||
      !req.user?.id ||
      !deps.tenantId ||
      res.locals.leafMasterTenantId !== deps.tenantId
    ) {
      if (!deps.enabled) reportRejection('direct_send_disabled');
      if (!senderAgentId) reportRejection('sender_binding_missing');
      if (!req.user?.id) reportRejection('direct_principal_missing');
      if (!deps.tenantId) reportRejection('missing_tenant');
      if (deps.tenantId && res.locals.leafMasterTenantId !== deps.tenantId)
        reportRejection('tenant_mismatch');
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
      const recipientNames = [
        ...new Set(command.candidates.flatMap((candidate) => candidate.recipientNames)),
      ];
      const currentMasterAgentId = getCurrentMasterAgentId();
      const canonicalMasterAgentId =
        typeof currentMasterAgentId === 'string' &&
        currentMasterAgentId.length > 0 &&
        currentMasterAgentId.trim() === currentMasterAgentId
          ? currentMasterAgentId
          : undefined;
      const usesMasterAlias = recipientNames.some(
        (name) => name.trim().toLocaleLowerCase('en-US') === 'master agent',
      );
      if (usesMasterAlias && !canonicalMasterAgentId) {
        reportRejection('master_binding_missing');
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const agentIdsByName = new Map<string, string | undefined>();
      await Promise.all(
        recipientNames.map(async (recipientAgentName) => {
          if (recipientAgentName.trim().toLocaleLowerCase('en-US') === 'master agent') {
            agentIdsByName.set(recipientAgentName.toLowerCase(), canonicalMasterAgentId);
            return;
          }
          const candidates = await deps.findAgentsByName(recipientAgentName);
          const matches = candidates.filter(
            (agent) =>
              agent.name?.toLowerCase() === recipientAgentName.toLowerCase() &&
              agent.id &&
              agent.tenantId === deps.tenantId,
          );
          agentIdsByName.set(
            recipientAgentName.toLowerCase(),
            matches.length === 1 && matches[0].id ? matches[0].id : undefined,
          );
        }),
      );
      const resolvedRecipientPlans = command.candidates.flatMap((candidate) => {
        const ids = candidate.recipientNames.map((name) => agentIdsByName.get(name.toLowerCase()));
        if (ids.some((id) => !id) || new Set(ids).size !== ids.length) return [];
        return [
          {
            recipientAgentIds: ids as string[],
            text: candidate.text,
            sendable: candidate.sendable,
          },
        ];
      });
      const sendableRecipientPlans = new Map(
        resolvedRecipientPlans
          .filter((plan) => plan.sendable)
          .map((plan) => [JSON.stringify([plan.recipientAgentIds, plan.text]), plan]),
      );
      const uniqueSendableRecipientPlans = [...sendableRecipientPlans.values()];
      if (
        resolvedRecipientPlans.some((plan) => !plan.sendable) ||
        uniqueSendableRecipientPlans.length > 1
      ) {
        reject(400, 'AMBIGUOUS_DM_RECIPIENT');
        return;
      }
      const selectedRecipientPlan = uniqueSendableRecipientPlans[0];
      if (!selectedRecipientPlan) {
        reportRejection('recipient_missing');
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const { recipientAgentIds, text: messageText } = selectedRecipientPlan;
      if (recipientAgentIds.includes(senderAgentId)) {
        reportRejection('recipient_same_sender');
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const [senderAllowed, ...recipientAllowed] = await Promise.all([
        authorizeSender(senderAgentId, conversationId),
        ...recipientAgentIds.map((recipientAgentId) =>
          deps.authorize(req, recipientAgentId, 'view'),
        ),
      ]);
      if (!senderAllowed) reportRejection('sender_action_denied');
      if (recipientAllowed.some((allowed) => !allowed)) reportRejection('recipient_view_denied');
      if (!senderAllowed || recipientAllowed.some((allowed) => !allowed)) {
        reject(403, 'SOCIAL_AGENT_DM_UNAUTHORIZED');
        return;
      }
      const identityTenantIds = await Promise.all(
        [senderAgentId, ...recipientAgentIds].map((agentId) => deps.getAgentTenantId(agentId)),
      );
      const [senderTenantId, ...recipientTenantIds] = identityTenantIds;
      if (senderTenantId !== deps.tenantId) reportRejection('sender_tenant_mismatch');
      if (recipientTenantIds.some((tenantId) => tenantId !== deps.tenantId))
        reportRejection('recipient_tenant_mismatch');
      if (
        senderTenantId !== deps.tenantId ||
        recipientTenantIds.some((tenantId) => tenantId !== deps.tenantId)
      ) {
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
        const reserveMessage = createMessageFenceReservation(deps, {
          ownerUserId: userId,
          conversationId,
          senderAgentId,
          authorize: () => authorizeSender(senderAgentId, conversationId),
        });
        const port = createOpenIMAgentChatSendPort({
          reportRejection: deps.reportAgentSendRejection,
          tenantId: deps.tenantId,
          senderAgentId,
          turnId: messageId,
          isSocialAgentTrigger: false,
          getAgentTenantId: deps.getAgentTenantId,
          findAgentsByName: deps.findAgentsByName,
          reserveMessage,
          authorizeAgentResource: (id, permission) =>
            id === senderAgentId && permission === 'edit'
              ? authorizeSender(id, conversationId)
              : deps.authorize(req, id, permission),
          send: async (message) => {
            remoteAttemptRecipientId = recipientAgentId;
            return deps.send(req, message);
          },
        });
        await port({
          senderAgentId,
          recipientAgentId,
          text: messageText,
          directOperationId: statusId,
        });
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
      const definitelyNotSent =
        isDirectSendNotSentError(error) || isOpenIMAgentPreflightFailure(error);
      if (definitelyNotSent) remoteAttemptRecipientId = undefined;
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
      const unauthorized =
        !remoteAttemptRecipientId &&
        error instanceof Error &&
        error.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED';
      let code = definitelyNotSent ? 'DM_NOT_SENT' : 'DM_OUTCOME_UNCONFIRMED';
      if (unauthorized) code = 'SOCIAL_AGENT_DM_UNAUTHORIZED';
      reject(unauthorized ? 403 : 503, code);
    }
  };
}
