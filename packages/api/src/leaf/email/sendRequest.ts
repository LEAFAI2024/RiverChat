import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { Request } from 'express';
import type { PrivateEmailApprovalExpectation } from './sendApprovalHost';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailSendContent } from './sendApproval';
import type { PrivateEmailSendContext } from './hostTypes';
import type { PrivateEmailActor } from './private';
import {
  parsePrivateEmailSendToolInput,
  type PrivateEmailSendAssistantPort,
  type PrivateEmailSendToolInput,
} from './sendMcp';
import { resolveActionApprovalGeneration } from '../../actionGovernance/approval';
import { bindPrivateEmailNativeApproval } from './sendNativeApproval';
import { parsePrivateEmailSendContent } from './sendApproval';
import { createPrivateEmailSendService } from './sendService';

/** Create one sender port bound to one authenticated request and one private chat context. */
export function createPrivateEmailSendRequestPort(deps: {
  request: Request;
  readPort: PrivateEmailAssistantPort;
  context: PrivateEmailSendContext;
  authorizeSend: (request: Request) => Promise<void>;
  store: Pick<
    ReturnType<typeof import('@librechat/data-schemas').createPrivateEmailApprovalStore>,
    'recordReview' | 'readReview' | 'finalizeReview'
  >;
  /** Resolve sender, mailbox revision, envelope and attachment evidence from trusted server data. */
  resolveContent: (
    input: PrivateEmailSendToolInput,
    actor: PrivateEmailActor,
    mailboxId: string,
  ) => Promise<PrivateEmailSendContent>;
  createSend: (
    assessContent: PrivateEmailSendContext['assessContent'],
  ) => ReturnType<typeof createPrivateEmailSendService>;
}): PrivateEmailSendAssistantPort {
  if (
    (deps.context.projectId !== null && !deps.context.projectId.trim()) ||
    !deps.context.conversationId.trim()
  )
    throw new Error('EMAIL_SEND_REQUEST_SCOPE_INVALID');
  const sendService = deps.createSend(deps.context.assessContent);

  const resolveCurrentContext = async () => {
    await deps.readPort.authorizeRead();
    await deps.authorizeSend(deps.request);
    if (
      (await deps.readPort.canUseContext(deps.context.projectId, deps.context.conversationId)) !==
        true ||
      (await deps.readPort.protectConversation(
        deps.context.projectId,
        deps.context.conversationId,
      )) !== true
    )
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    const resolved = await deps.readPort.resolveContext(
      deps.context.projectId,
      deps.context.conversationId,
    );
    const { actor, mailboxId } = resolved;
    if (
      actor.surface !== 'ai' ||
      !actor.tenantId.trim() ||
      !actor.userId.trim() ||
      actor.projectId !== deps.context.projectId ||
      actor.conversationId !== deps.context.conversationId ||
      !actor.sessionId.trim() ||
      !mailboxId.trim()
    )
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    return { actor, mailboxId };
  };

  let approvalBinding: Promise<void> | undefined;
  const bindApprovalForCurrentActor = async () => {
    const context = await resolveCurrentContext();
    approvalBinding ??= Promise.resolve().then(() => {
      bindPrivateEmailNativeApproval(deps.context.response, {
        tenantId: context.actor.tenantId,
        userId: context.actor.userId,
        store: deps.store,
        prepareReview: async (input, signal) => {
          const current = await resolveCurrentContext();
          if (
            current.actor.tenantId !== context.actor.tenantId ||
            current.actor.userId !== context.actor.userId ||
            current.mailboxId !== context.mailboxId
          )
            throw new Error('EMAIL_SEND_ACCESS_DENIED');
          if (!input.toolInput || !input.toolUseId)
            return {
              review: { decision: 'deny', reason: 'EMAIL_SEND_INVALID' },
              expectation: null,
            };
          let content: PrivateEmailSendContent;
          try {
            const toolInput = parsePrivateEmailSendToolInput(input.toolInput);
            content = parsePrivateEmailSendContent(
              await deps.resolveContent(toolInput, current.actor, current.mailboxId),
            );
          } catch {
            return {
              review: { decision: 'deny', reason: 'EMAIL_SEND_INVALID' },
              expectation: null,
            };
          }
          if (
            content.tenantId !== current.actor.tenantId ||
            content.userId !== current.actor.userId ||
            content.projectId !== deps.context.projectId ||
            content.conversationId !== deps.context.conversationId ||
            content.mailboxId !== current.mailboxId
          )
            return {
              review: { decision: 'deny', reason: 'EMAIL_SEND_ACCESS_DENIED' },
              expectation: null,
            };
          const generation = resolveActionApprovalGeneration(
            deps.context.response,
            current.actor.userId,
          );
          const invocation = {
            toolCall: { id: input.toolUseId },
            configurable: {
              [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify([
                generation.assistantMessageId,
                generation.runEpoch,
              ]),
            },
          };
          const plan = await sendService.prepareReviewPlan(
            content,
            current.actor.sessionId,
            invocation,
            signal,
          );
          const expectation: PrivateEmailApprovalExpectation | null = plan.approvalRequired
            ? {
                tenantId: current.actor.tenantId,
                userId: current.actor.userId,
                projectId: deps.context.projectId,
                conversationId: deps.context.conversationId,
                mailboxId: current.mailboxId,
                approvalDigest: plan.digest,
                generation: {
                  responseMessageId: generation.assistantMessageId,
                  generationCreatedAt: generation.runEpoch,
                },
                policyVersion: plan.assessment.policyVersion,
                policyGroupId: plan.assessment.policyGroupId,
                policyDigest: plan.assessment.policyDigest,
              }
            : null;
          return {
            review: plan.approvalRequired
              ? { decision: 'ask', reason: 'EMAIL_SEND_APPROVAL_REQUIRED' }
              : { decision: 'allow' },
            expectation,
          };
        },
      });
    });
    await approvalBinding;
  };

  return {
    authorize: async () => {
      await resolveCurrentContext();
      await bindApprovalForCurrentActor();
    },
    canUseContext: async (projectId, conversationId) => {
      if (projectId !== deps.context.projectId || conversationId !== deps.context.conversationId)
        return false;
      try {
        await resolveCurrentContext();
        return true;
      } catch {
        return false;
      }
    },
    send: async (input, invocation, signal) => {
      let actor: PrivateEmailActor;
      let mailboxId: string;
      let content: PrivateEmailSendContent;
      try {
        const context = await resolveCurrentContext();
        await bindApprovalForCurrentActor();
        actor = context.actor;
        mailboxId = context.mailboxId;
        content = parsePrivateEmailSendContent(
          await deps.resolveContent(parsePrivateEmailSendToolInput(input), actor, mailboxId),
        );
        if (
          content.tenantId !== actor.tenantId ||
          content.userId !== actor.userId ||
          content.projectId !== deps.context.projectId ||
          content.conversationId !== deps.context.conversationId ||
          content.mailboxId !== mailboxId
        )
          return { ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' };
      } catch (error) {
        if (error instanceof Error && error.message === 'EMAIL_SEND_FORWARD_UNAVAILABLE')
          return { ok: false, code: 'EMAIL_SEND_FORWARD_UNAVAILABLE' };
        return { ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' };
      }
      return sendService(content, actor.sessionId, invocation, signal);
    },
  };
}
