import { logger } from '@librechat/data-schemas';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { Request } from 'express';
import type { PrivateEmailSendAssistantPort, PrivateEmailSendToolInput } from './sendMcp';
import type { PrivateEmailApprovalExpectation } from './sendApprovalHost';
import type { PrivateEmailSendAssessmentResolver } from './sendService';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailSendContent } from './sendApproval';
import type { PrivateEmailSendContext } from './hostTypes';
import type { PrivateEmailCrsAssessment } from './sendCrs';
import type { PrivateEmailCrsInvocationContext } from './sendRisk';
import type { PrivateEmailActor } from './private';
import {
  digestActionApprovalArguments,
  hasConsumedActionApproval,
  resolveActionApprovalGeneration,
  resolveConsumedActionSourceReceipt,
  privateEmailSendActionToolName,
} from '../../actionGovernance/approval';
import {
  bindPrivateEmailNativeApproval,
  createPrivateEmailDecisionRecorder,
} from './sendNativeApproval';
import { snapshotPrivateDraftInvocation } from './draftInvocation';
import { parsePrivateEmailSendContent } from './sendApproval';
import { createPrivateEmailSendService } from './sendService';
import { privateEmailCrsAssessmentSchema } from './sendCrs';
import { parsePrivateEmailSendToolInput } from './sendMcp';
import { describePrivateEmailCrsReport } from './report';

/** Create one sender port bound to one authenticated request and one private chat context. */
export function createPrivateEmailSendRequestPort(deps: {
  request: Request;
  identity: { userId: string; tenantId?: string };
  readPort: PrivateEmailAssistantPort;
  context: PrivateEmailSendContext;
  authorizeSend: (request: Request) => Promise<void>;
  workSessionJournal?: NonNullable<PrivateEmailSendAssistantPort['workSession']>['journal'];
  store: Pick<
    ReturnType<typeof import('@librechat/data-schemas').createPrivateEmailApprovalStore>,
    | 'recordReview'
    | 'readReview'
    | 'claimCrsAssessment'
    | 'completeCrsAssessment'
    | 'failCrsAssessment'
    | 'readCrsAssessment'
    | 'finalizeReview'
  >;
  /** Resolve sender, mailbox revision, envelope and attachment evidence from trusted server data. */
  resolveContent: (
    input: PrivateEmailSendToolInput,
    actor: PrivateEmailActor,
    mailboxId: string,
  ) => Promise<PrivateEmailSendContent>;
  createSend: (
    assessContent: PrivateEmailSendContext['assessContent'],
    authorizeCapability: () => Promise<void>,
    resolveAssessment: PrivateEmailSendAssessmentResolver,
  ) => ReturnType<typeof createPrivateEmailSendService>;
}): PrivateEmailSendAssistantPort {
  if (
    (deps.context.projectId !== null && !deps.context.projectId.trim()) ||
    !deps.context.conversationId.trim()
  )
    throw new Error('EMAIL_SEND_REQUEST_SCOPE_INVALID');
  let authorizeCapability: () => Promise<void> = async () => {
    throw new Error('CAPABILITY_HUB_NOT_AVAILABLE');
  };
  let capabilityAuthorizationBound = false;
  const resolveAssessment: PrivateEmailSendAssessmentResolver = async ({
    content,
    digest,
    assessmentDigest,
    toolInput,
    argumentsDigest,
    invocation,
    signal,
    assess,
  }) => {
    const snapshot = snapshotPrivateDraftInvocation(invocation);
    if (!snapshot) throw new Error('EMAIL_SEND_EXECUTION_CONTEXT_INVALID');
    const generation = resolveActionApprovalGeneration(deps.context.response, content.userId);
    const reviewIdentity = {
      tenantId: content.tenantId,
      userId: content.userId,
      responseMessageId: generation.assistantMessageId,
      generationCreatedAt: generation.runEpoch,
      toolCallId: snapshot.toolCall.id,
    };
    const crsInvocationContext: PrivateEmailCrsInvocationContext = Object.freeze({
      moduleCode: 'email',
      actionCode: 'crs_assess',
      capabilityId: 'rc.email.message.send',
      userId: content.userId,
      tenantId: content.tenantId,
      assistantMessageId: generation.assistantMessageId,
      runEpoch: generation.runEpoch,
      toolCallId: snapshot.toolCall.id,
    });
    const reviewProposal = {
      approvalDigest: digest,
      argumentsDigest: argumentsDigest ?? digestActionApprovalArguments(toolInput),
      projectId: content.projectId,
      conversationId: content.conversationId,
      mailboxId: content.mailboxId,
    };
    const proposal = {
      assessmentDigest,
      projectId: content.projectId,
      conversationId: content.conversationId,
      mailboxId: content.mailboxId,
    };
    const proposalFromReview = async () => {
      const stored = await deps.store.readReview(reviewIdentity);
      if (!stored) return undefined;
      const changed = (Object.keys(reviewProposal) as (keyof typeof reviewProposal)[]).filter(
        (field) => stored[field] !== reviewProposal[field],
      );
      if (changed.length > 0) {
        logger.warn(
          `[PrivateEmailApproval] Review conflict comparison: fields=${changed.join(',')}`,
        );
        throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
      }
      if (!stored.crsAssessment) throw new Error('EMAIL_SEND_POLICY_DENIED');
      return privateEmailCrsAssessmentSchema.parse({
        ...stored.crsAssessment,
        policyVersion: stored.policyVersion,
        policyGroupId: stored.policyGroupId,
        policyDigest: stored.policyDigest,
      });
    };
    const reviewed = await proposalFromReview();
    if (reviewed) return reviewed;
    let claim = await deps.store.claimCrsAssessment(reviewIdentity, proposal);
    if (claim.state === 'conflict') throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
    if (claim.state === 'completed') {
      const assessment = privateEmailCrsAssessmentSchema.parse(claim.assessment);
      await deps.store.recordReview({
        ...reviewIdentity,
        ...reviewProposal,
        policyVersion: assessment.policyVersion,
        policyGroupId: assessment.policyGroupId,
        policyDigest: assessment.policyDigest,
        crsAssessment: {
          decision: assessment.decision,
          ...(assessment.report && { report: assessment.report }),
        },
      });
      return assessment;
    }
    if (claim.state === 'failed') throw new Error('EMAIL_SEND_POLICY_DENIED');
    if (claim.state === 'pending') {
      const deadline = Date.now() + 10_000;
      do {
        if (signal?.aborted) throw new Error('EMAIL_SEND_CANCELLED');
        await new Promise((resolve) => setTimeout(resolve, 50));
        claim = await deps.store.readCrsAssessment(reviewIdentity, proposal);
        if (claim.state === 'completed') {
          const assessment = privateEmailCrsAssessmentSchema.parse(claim.assessment);
          await deps.store.recordReview({
            ...reviewIdentity,
            ...reviewProposal,
            policyVersion: assessment.policyVersion,
            policyGroupId: assessment.policyGroupId,
            policyDigest: assessment.policyDigest,
            crsAssessment: {
              decision: assessment.decision,
              ...(assessment.report && { report: assessment.report }),
            },
          });
          return assessment;
        }
        if (claim.state === 'failed') throw new Error('EMAIL_SEND_POLICY_DENIED');
        if (claim.state === 'conflict') throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
      } while (claim.state === 'pending' && Date.now() < deadline);
      if (claim.state === 'pending') throw new Error('EMAIL_SEND_ASSESSMENT_IN_PROGRESS');
      if (claim.state !== 'claimed') throw new Error('EMAIL_SEND_POLICY_DENIED');
    }
    if (signal?.aborted) {
      await deps.store.failCrsAssessment(reviewIdentity, proposal);
      throw new Error('EMAIL_SEND_CANCELLED');
    }
    let assessment: PrivateEmailCrsAssessment;
    try {
      assessment = privateEmailCrsAssessmentSchema.parse(
        await assess(crsInvocationContext, signal),
      );
      await deps.store.completeCrsAssessment(reviewIdentity, proposal, assessment);
    } catch (error) {
      await deps.store.failCrsAssessment(reviewIdentity, proposal);
      throw error;
    }
    await deps.store.recordReview({
      ...reviewIdentity,
      ...reviewProposal,
      policyVersion: assessment.policyVersion,
      policyGroupId: assessment.policyGroupId,
      policyDigest: assessment.policyDigest,
      crsAssessment: {
        decision: assessment.decision,
        ...(assessment.report && { report: assessment.report }),
      },
    });
    return assessment;
  };
  const sendService = deps.createSend(
    deps.context.assessContent,
    () => authorizeCapability(),
    resolveAssessment,
  );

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

  const bindApprovalForCurrentActor = () => {
    bindPrivateEmailNativeApproval(deps.context.response, {
      tenantId: deps.identity.tenantId,
      userId: deps.identity.userId,
      store: deps.store,
      prepareReview: async (input, signal) => {
        const current = await resolveCurrentContext();
        if (
          (deps.identity.tenantId !== undefined &&
            current.actor.tenantId !== deps.identity.tenantId) ||
          current.actor.userId !== deps.identity.userId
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
        const reviewIdentity = {
          tenantId: content.tenantId,
          userId: content.userId,
          responseMessageId: generation.assistantMessageId,
          generationCreatedAt: generation.runEpoch,
          toolCallId: input.toolUseId,
        };
        let plan: Awaited<ReturnType<typeof sendService.prepareReviewPlan>>;
        try {
          plan = await sendService.prepareReviewPlan(
            content,
            current.actor.sessionId,
            invocation,
            signal,
            async (digest) => {
              const stored = await deps.store.readReview(reviewIdentity);
              if (!stored) return undefined;
              const proposal = {
                approvalDigest: digest,
                argumentsDigest: digestActionApprovalArguments(input.toolInput),
                projectId: content.projectId,
                conversationId: content.conversationId,
                mailboxId: content.mailboxId,
              };
              const changed = (Object.keys(proposal) as (keyof typeof proposal)[]).filter(
                (field) => stored[field] !== proposal[field],
              );
              if (changed.length > 0) {
                logger.warn(
                  `[PrivateEmailApproval] Review conflict comparison: fields=${changed.join(',')}`,
                );
                throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
              }
              if (!stored.crsAssessment) return undefined;
              return privateEmailCrsAssessmentSchema.parse({
                ...stored.crsAssessment,
                policyVersion: stored.policyVersion,
                policyGroupId: stored.policyGroupId,
                policyDigest: stored.policyDigest,
              });
            },
            digestActionApprovalArguments(input.toolInput),
          );
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'EMAIL_APPROVAL_REVIEW_CONFLICT')
            throw error;
          return {
            review: { decision: 'deny', reason: 'EMAIL_APPROVAL_REVIEW_CONFLICT' },
            expectation: null,
          };
        }
        const assessment = plan.assessment;
        if (plan.approvalRequired && !assessment)
          return {
            review: { decision: 'deny', reason: 'EMAIL_SEND_POLICY_DENIED' },
            expectation: null,
          };
        const expectation: PrivateEmailApprovalExpectation | null = assessment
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
              policyVersion: assessment.policyVersion,
              policyGroupId: assessment.policyGroupId,
              policyDigest: assessment.policyDigest,
            }
          : null;
        const reason = assessment
          ? (describePrivateEmailCrsReport(assessment.report) ?? 'EMAIL_SEND_APPROVAL_REQUIRED')
          : 'EMAIL_SEND_USER_INSTRUCTION_AUTHORIZED';
        return {
          review: plan.approvalRequired ? { decision: 'ask', reason } : { decision: 'allow' },
          expectation,
          ...(expectation &&
            assessment && {
              crsAssessment: {
                decision: assessment.decision,
                ...(assessment.report && {
                  report: {
                    reasonCode: assessment.report.reasonCode,
                    ...(assessment.report.score !== undefined && {
                      score: assessment.report.score,
                    }),
                    ...(assessment.report.threshold !== undefined && {
                      threshold: assessment.report.threshold,
                    }),
                  },
                }),
              },
            }),
        };
      },
    });
  };
  bindApprovalForCurrentActor();

  return {
    ...(deps.workSessionJournal && {
      workSession: {
        journal: deps.workSessionJournal,
        async resolveAuthorizedMailbox() {
          const { actor, mailboxId } = await resolveCurrentContext();
          const mailboxRevision = await deps.readPort.resolveMailboxRevision?.(actor, mailboxId);
          if (
            mailboxRevision == null ||
            !Number.isSafeInteger(mailboxRevision) ||
            mailboxRevision < 1
          )
            throw new Error('EMAIL_SEND_ACCESS_DENIED');
          return { ...actor, mailboxId, mailboxRevision };
        },
      },
    }),
    bindCapabilityAuthorization: (authorize) => {
      if (capabilityAuthorizationBound || typeof authorize !== 'function')
        throw new Error('CAPABILITY_HUB_NOT_AVAILABLE');
      authorizeCapability = authorize;
      capabilityAuthorizationBound = true;
    },
    authorize: async () => {
      await resolveCurrentContext();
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
    send: async (input, invocation, signal, workSession) => {
      let actor: PrivateEmailActor;
      let mailboxId: string;
      let content: PrivateEmailSendContent;
      let toolInput: PrivateEmailSendToolInput;
      let stage = 'resolve_actor_mailbox';
      try {
        const context = await resolveCurrentContext();
        actor = context.actor;
        mailboxId = context.mailboxId;
        stage = 'parse_tool_input';
        toolInput = parsePrivateEmailSendToolInput(input);
        stage = 'resolve_message_content';
        content = parsePrivateEmailSendContent(
          await deps.resolveContent(toolInput, actor, mailboxId),
        );
        if (
          content.tenantId !== actor.tenantId ||
          content.userId !== actor.userId ||
          content.projectId !== deps.context.projectId ||
          content.conversationId !== deps.context.conversationId ||
          content.mailboxId !== mailboxId
        ) {
          logger.warn('[PrivateEmailSend] EMAIL_SEND_ACCESS_DENIED stage=message_scope_mismatch');
          return { ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' };
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'EMAIL_SEND_FORWARD_UNAVAILABLE')
          return { ok: false, code: 'EMAIL_SEND_FORWARD_UNAVAILABLE' };
        logger.warn(`[PrivateEmailSend] EMAIL_SEND_ACCESS_DENIED stage=${stage}`);
        return { ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' };
      }
      try {
        await authorizeCapability();
      } catch {
        logger.warn('[PrivateEmailSend] EMAIL_SEND_ACCESS_DENIED stage=capability_authorization');
        return { ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' };
      }
      if (
        hasConsumedActionApproval(
          deps.context.response,
          actor.userId,
          privateEmailSendActionToolName,
        )
      ) {
        const snapshot = snapshotPrivateDraftInvocation(invocation);
        if (!snapshot) return { ok: false, code: 'EMAIL_SEND_INVALID' };
        const receipt = resolveConsumedActionSourceReceipt(
          deps.context.response,
          actor.userId,
          snapshot.toolCall.id,
        );
        if (receipt?.toolName === privateEmailSendActionToolName) {
          const reviewIdentity = {
            tenantId: actor.tenantId,
            userId: actor.userId,
            responseMessageId: receipt.assistantMessageId,
            generationCreatedAt: receipt.runEpoch,
            toolCallId: receipt.toolCallId,
          };
          const loadReviewedAssessment = async (
            expectedDigest: string,
          ): Promise<PrivateEmailCrsAssessment | null> => {
            try {
              const reviewed = await deps.store.readReview(reviewIdentity);
              if (!reviewed || reviewed.approvalDigest !== expectedDigest) return null;
              return privateEmailCrsAssessmentSchema.parse({
                ...(reviewed.crsAssessment ?? { decision: 'requires_approval' }),
                policyVersion: reviewed.policyVersion,
                policyGroupId: reviewed.policyGroupId,
                policyDigest: reviewed.policyDigest,
              });
            } catch {
              return null;
            }
          };
          if (receipt.decision === 'edit') {
            if (
              !receipt.emailOriginalText ||
              digestActionApprovalArguments(toolInput) !== receipt.argumentsDigest
            )
              return { ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' };
            try {
              // Rebuild the original MIME to detect a changed mailbox, message source, or attachment.
              const originalContent = parsePrivateEmailSendContent(
                await deps.resolveContent(
                  { ...toolInput, ...receipt.emailOriginalText },
                  actor,
                  mailboxId,
                ),
              );
              const originalDigest = await sendService.prepareApprovalDigest(
                originalContent,
                actor.sessionId,
                snapshot,
                signal,
              );
              const originalAssessment = await loadReviewedAssessment(originalDigest);
              if (!originalAssessment) return { ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' };
              const editedDigest = await sendService.prepareApprovalDigest(
                content,
                actor.sessionId,
                snapshot,
                signal,
              );
              // Choosing Edit is explicit user authorization to send the edited message.
              // Keep the original policy binding for the approval receipt, but do not rescore.
              const explicitUserApproval: PrivateEmailCrsAssessment = {
                decision: 'requires_approval',
                policyVersion: originalAssessment.policyVersion,
                policyGroupId: originalAssessment.policyGroupId,
                policyDigest: originalAssessment.policyDigest,
              };
              await createPrivateEmailDecisionRecorder(deps.store)(receipt, {
                tenantId: actor.tenantId,
                userId: actor.userId,
                projectId: deps.context.projectId,
                conversationId: deps.context.conversationId,
                mailboxId,
                approvalDigest: editedDigest,
                originalDigest,
                generation: {
                  responseMessageId: receipt.assistantMessageId,
                  generationCreatedAt: receipt.runEpoch,
                },
                policyVersion: originalAssessment.policyVersion,
                policyGroupId: originalAssessment.policyGroupId,
                policyDigest: originalAssessment.policyDigest,
              });
              return sendService(content, actor.sessionId, snapshot, signal, true, {
                digest: editedDigest,
                assessment: explicitUserApproval,
              });
            } catch {
              return { ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' };
            }
          }
          if (receipt.decision === 'reject') return { ok: false, code: 'EMAIL_SEND_CANCELLED' };
          try {
            const digest = await sendService.prepareApprovalDigest(
              content,
              actor.sessionId,
              snapshot,
              signal,
            );
            const assessment = await loadReviewedAssessment(digest);
            if (!assessment || assessment.decision === 'auto_execute')
              return { ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' };
            const reviewed = { digest, assessment };
            return workSession
              ? sendService(content, actor.sessionId, snapshot, signal, true, reviewed, workSession)
              : sendService(content, actor.sessionId, snapshot, signal, true, reviewed);
          } catch {
            return { ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' };
          }
        }
        return { ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' };
      }
      return workSession
        ? sendService(content, actor.sessionId, invocation, signal, false, undefined, workSession)
        : sendService(content, actor.sessionId, invocation, signal);
    },
  };
}
