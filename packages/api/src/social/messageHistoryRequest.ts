import type { AgentMessageHistoryMethods, createMethods } from '@librechat/data-schemas';
import type { Request, Response, NextFunction } from 'express';
import {
  isNativeGenerationJobOwnedByRequest,
  resolveNativeRequestTenantId,
  resolveRequestTenantId,
} from '~/middleware/tenant';
import { createAgentMessageHistoryHost, registerAgentMessageHistory } from './messageHistory';
import { getConversationWriteContext } from '~/conversations/save';

type SaveMessage = ReturnType<typeof createMethods>['saveMessage'];
type HistoryRequest = Request & {
  user: { id: string; tenantId?: string };
  resolvedConversation?: { isTemporary?: boolean; expiredAt?: Date };
  config?: { interfaceConfig?: Parameters<SaveMessage>[0]['interfaceConfig'] };
};
type Job = {
  createdAt: number;
  status: string;
  metadata: { userId?: string; tenantId?: string | null };
  abortController: AbortController;
};
type ResponseStart = {
  conversationId: string;
  responseMessageId: string;
  parentMessageId: string;
  sender: string;
  jobCreatedAt: number;
};

function isHistoryRequest(req: Request): req is HistoryRequest {
  return req.user != null && 'id' in req.user && typeof req.user.id === 'string';
}

/** Installs only a request-scoped port; trusted onStart identity precedes every durable write. */
export function createAgentMessageHistoryMiddleware(deps: {
  store: AgentMessageHistoryMethods;
  getJob: (streamId: string) => Promise<Job | undefined | null>;
  isPrincipalActive: (ownerUserId: string) => Promise<boolean>;
  isConversationDeleting: (scope: {
    ownerUserId: string;
    tenantId?: string;
    conversationId: string;
  }) => Promise<boolean>;
  saveMessage: SaveMessage;
  appendReference: (
    ownerUserId: string,
    conversationId: string,
    messageObjectId: string,
  ) => Promise<{ messages?: Array<{ toString(): string }> } | null | undefined>;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isHistoryRequest(req)) {
      next(new Error('AGENT_MESSAGE_HISTORY_PRINCIPAL_UNAVAILABLE'));
      return;
    }
    let generation: number | undefined;
    const host = createAgentMessageHistoryHost({
      store: deps.store,
      assertAllowed: async (binding, phase) => {
        const [job, active, deleting] = await Promise.all([
          phase === 'settle' ? undefined : deps.getJob(binding.conversationId),
          deps.isPrincipalActive(binding.ownerUserId),
          deps.isConversationDeleting({
            ownerUserId: binding.ownerUserId,
            tenantId: resolveRequestTenantId(req),
            conversationId: binding.conversationId,
          }),
        ]);
        if (
          !active ||
          deleting ||
          req.user.id !== binding.ownerUserId ||
          resolveNativeRequestTenantId(req) !== binding.tenantId ||
          (phase !== 'settle' &&
            (!job ||
              job.createdAt !== generation ||
              !isNativeGenerationJobOwnedByRequest(job, req) ||
              job.status !== 'running' ||
              job.abortController.signal.aborted)) ||
          res.locals.agentCommunicationSenderId !== binding.senderAgentId
        )
          throw new Error('AGENT_MESSAGE_HISTORY_GENERATION_UNAVAILABLE');
      },
      ensureResponse: async (binding) => {
        const saved = await deps.saveMessage(
          getConversationWriteContext(req),
          {
            messageId: binding.responseMessageId,
            conversationId: binding.conversationId,
            parentMessageId: binding.parentMessageId,
            sender: binding.sender,
            isCreatedByUser: false,
            isUserSubmitted: false,
            unfinished: true,
            text: '',
            content: [],
          },
          { insertOnly: true, context: 'agents/chat - prepare Agent send response' },
        );
        if (
          !saved?._id ||
          saved.messageId !== binding.responseMessageId ||
          saved.conversationId !== binding.conversationId ||
          saved.user !== binding.ownerUserId ||
          saved.parentMessageId !== binding.parentMessageId ||
          saved.tenantId !== binding.tenantId ||
          saved.isCreatedByUser !== false
        )
          throw new Error('AGENT_MESSAGE_HISTORY_RESPONSE_UNAVAILABLE');
        const reference = await deps.appendReference(
          binding.ownerUserId,
          binding.conversationId,
          saved._id.toString(),
        );
        if (!reference?.messages?.some((id) => id.toString() === saved._id?.toString()))
          throw new Error('AGENT_MESSAGE_HISTORY_REFERENCE_UNAVAILABLE');
      },
    });
    registerAgentMessageHistory(req, host);
    res.locals.bindAgentMessageHistoryResponse = (start: ResponseStart): void => {
      const senderAgentId = res.locals.agentCommunicationSenderId;
      if (typeof senderAgentId !== 'string' || !senderAgentId) return;
      if (generation !== undefined && generation !== start.jobCreatedAt)
        throw new Error('AGENT_MESSAGE_HISTORY_GENERATION_CHANGED');
      generation = start.jobCreatedAt;
      host.bind({
        ownerUserId: req.user.id,
        tenantId: resolveNativeRequestTenantId(req),
        conversationId: start.conversationId,
        responseMessageId: start.responseMessageId,
        parentMessageId: start.parentMessageId,
        senderAgentId,
        sender: start.sender,
      });
    };
    next();
  };
}
