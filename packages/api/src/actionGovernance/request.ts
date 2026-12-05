import { createHash } from 'node:crypto';
import { serializeWhatsAppOutboundPresentation } from 'librechat-data-provider';
import type {
  OwnedNativeInstructionImageInput,
  OwnedNativeUserInstructionReader,
  WhatsAppOutboundPresentation,
} from 'librechat-data-provider';
import type {
  WhatsAppActionInput,
  WhatsAppActionInvocation,
  WhatsAppActionOperation,
  WhatsAppActionPort,
} from '../leaf/whatsapp/action-tools';
import type {
  WhatsAppPreparedAction,
  WhatsAppExecutionIdentity,
  WhatsAppCrsScorer,
} from './execution';
import type { CapabilityResolutionContext } from '../leaf/capabilities/catalog';
import type { WhatsAppPhotoEvidence } from '../leaf/whatsapp/photoEvidence';
import type { WhatsAppSendAudit } from '../leaf/whatsapp/sendAudit';
import type { AuthContext } from '../leaf/foundation/types';
import type { ActionInstructionSource } from './events';
import {
  bindActionApprovalCallbacks,
  resolveActionApprovalGeneration,
  resolveActionApproval,
  whatsappActionToolNames,
  digestActionApprovalArguments,
  ActionApprovalError,
  resolveActionApprovalForReview,
  resolveConsumedActionSourceReceipt,
  whatsappSendActionToolName,
} from './approval';
import { WhatsAppSendNotDispatchedError } from '../leaf/whatsapp/send';
import { whatsappActionInputs } from '../leaf/whatsapp/action-tools';
import { presentOutboundResult } from '../leaf/capabilities/result';
import { FoundationError } from '../leaf/foundation/types';
import { WhatsAppActionExecution } from './execution';
import { resolveActionTurn } from './turn';

function actionFailureCode(error: unknown, fallback: string): string {
  const code = error instanceof FoundationError ? error.code : undefined;
  return code && /^[A-Z][A-Z0-9_]+$/.test(code) ? code : fallback;
}

export interface WhatsAppActionPhoto {
  bytes: Buffer;
  evidence: WhatsAppPhotoEvidence;
  filename: string;
}

export type WhatsAppActionPhotoInput = OwnedNativeInstructionImageInput & { groupId: string };

type WhatsAppOutboundLinkContext = Pick<
  ActionInstructionSource,
  'tenantId' | 'userId' | 'conversationId' | 'instructionMessageId' | 'projectId'
> & { accountId: string; chatId: string };

export interface WhatsAppActionRequestDependencies {
  response: object;
  userId: string;
  tenantId: string;
  nativeTenantId?: string;
  /** Absent only for a genuinely unscoped verified request identity. */
  generationTenantId?: string;
  execution: WhatsAppActionExecution;
  scoreCrs?: WhatsAppCrsScorer;
  sources: OwnedNativeUserInstructionReader;
  readPhoto?: (
    input: WhatsAppActionPhotoInput,
    expected?: WhatsAppPhotoEvidence,
    signal?: AbortSignal,
  ) => Promise<WhatsAppActionPhoto>;
  /** Rollout gate: enable only after all API instances can read photo plan metadata. */
  photoSendEnabled: () => Promise<boolean>;
  /** Renews the session, role permission and exact conversation Group on every call. */
  authorize: (operation: WhatsAppActionOperation, groupId: string) => Promise<AuthContext>;
  /** Resolves the same request-owned Hub registration used by capability discovery. */
  assertCapability: (groupId: string, context?: CapabilityResolutionContext) => Promise<void>;
  /** Persists the generation marker, checking the exact epoch and terminal state. */
  markRun: (identity: WhatsAppExecutionIdentity) => Promise<void>;
  /** Reads trusted schedule/event markers from the exact server-owned generation. */
  isBackgroundRun: (identity: WhatsAppExecutionIdentity) => Promise<boolean>;
  /** Redis/native generation check only; called while the sender owns its SQL client. */
  assertRunReady: (identity: WhatsAppExecutionIdentity) => Promise<void>;
  read: (
    operation: Exclude<WhatsAppActionOperation, 'send'>,
    input: WhatsAppActionInput,
  ) => Promise<unknown>;
  send: (
    input: WhatsAppActionInput,
    clientRequestId: string,
    audit: WhatsAppSendAudit,
    assertReady: (context?: CapabilityResolutionContext) => Promise<void>,
    photo?: WhatsAppActionPhoto,
    photoReplayEvidence?: WhatsAppPhotoEvidence,
    beforeExternalDispatch?: () => Promise<void>,
  ) => Promise<object>;
  resolveOutboundLink?: (
    context: WhatsAppOutboundLinkContext,
    kind: 'draft' | 'sent' | 'uncertain',
    reference: string,
  ) => Promise<string | null>;
  reportOutboundDiagnostic?: (
    code:
      | 'OUTBOUND_LINK_LOOKUP_FAILED'
      | 'OUTBOUND_ASSESSMENT_INVALID'
      | 'OUTBOUND_FAILURE_CODE_INVALID',
  ) => void;
}

const operations = new Map(
  whatsappActionToolNames.map((name, index) => [
    name,
    (['accounts', 'chats', 'messages', 'send'] as const)[index],
  ]),
);

/** One request owns its source proof and native approval; none of these authorities reach the model. */
export function bindWhatsAppActionRequest(
  options: WhatsAppActionRequestDependencies,
): WhatsAppActionPort {
  const { response, userId, execution } = options;
  const planned = new Map<string, WhatsAppPreparedAction>();
  const completedSends = new Set<string>();
  const presentOutbound = async (
    plan: WhatsAppPreparedAction,
    outcome: Parameters<typeof presentOutboundResult>[0]['outcome'],
    accountId: string,
    chatId: string,
  ): Promise<WhatsAppOutboundPresentation> =>
    presentOutboundResult({
      context: {
        tenantId: plan.source.tenantId,
        userId: plan.source.userId,
        conversationId: plan.source.conversationId,
        instructionMessageId: plan.source.instructionMessageId,
        projectId: plan.source.projectId,
        accountId,
        chatId,
      },
      assessment: plan.assessment,
      outcome,
      resolve: options.resolveOutboundLink ?? (async () => null),
      diagnostic: (code) => options.reportOutboundDiagnostic?.(code),
    });
  const assertWorkSessionEvidenceDurable = async (
    plan: WhatsAppPreparedAction,
    invocation: WhatsAppActionInvocation,
  ): Promise<void> => {
    if (!invocation.workSession) return;
    if (
      invocation.workSession.toolCallId !== plan.identity.toolCallId ||
      !invocation.workSession.operationId.trim() ||
      !invocation.workSession.attemptId.trim()
    )
      throw new FoundationError('WHATSAPP_WORK_SESSION_BINDING_INVALID');
    const evidence = await execution.readWorkSessionEvidence(
      plan.identity,
      plan.actionId,
      invocation.workSession,
    );
    if (!evidence) throw new FoundationError('WHATSAPP_WORK_SESSION_EVIDENCE_NOT_FOUND');
  };
  const recordPhotoReadFailure = async (
    identity: WhatsAppExecutionIdentity,
    source: ActionInstructionSource,
    input: WhatsAppActionInput,
    approved: WhatsAppPreparedAction | undefined,
    error: unknown,
  ): Promise<void> => {
    const cancelled =
      error instanceof FoundationError && error.code === 'WHATSAPP_PHOTO_READ_CANCELLED';
    const outcome = cancelled ? 'cancelled' : 'failed';
    const evidence = actionFailureCode(error, 'WHATSAPP_PHOTO_READ_FAILED');
    let plan = approved;
    if (!plan) {
      try {
        plan = await execution.loadDurablePlan(identity);
      } catch (loadError) {
        if (
          loadError instanceof FoundationError &&
          loadError.code === 'WHATSAPP_ACTION_PLAN_REQUIRED'
        ) {
          await execution.recordPrePlanTerminal(identity, source, input, outcome, evidence);
          return;
        }
        throw loadError;
      }
    }
    await execution.recordTerminal(
      plan,
      outcome,
      evidence,
      plan.approval ? 'approved' : plan.event.approvalStatus,
    );
  };
  const prepare = async (
    operation: WhatsAppActionOperation,
    input: WhatsAppActionInput,
    call: WhatsAppActionInvocation,
    reviewing = false,
    signal?: AbortSignal,
  ): Promise<WhatsAppPreparedAction> => {
    const generation = resolveActionApprovalGeneration(response, userId);
    if (
      call.assistantMessageId !== generation.assistantMessageId ||
      call.runEpoch !== generation.runEpoch
    )
      throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
    const owner = await options.authorize(operation, input.groupId);
    if (owner.riverUserId !== userId || owner.tenantId !== options.tenantId)
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_MISMATCH');
    if (options.nativeTenantId !== undefined && options.nativeTenantId !== owner.tenantId)
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_SCOPE_MISMATCH');
    if (operation === 'send')
      await options.assertCapability(input.groupId, { authorize: async () => owner });
    const { workSession, ...callIdentity } = call;
    delete callIdentity.beforeExternalDispatch;
    const identity = {
      ...callIdentity,
      ...generation,
      tenantId: owner.tenantId,
      nativeTenantId: options.nativeTenantId,
      generationTenantId: options.generationTenantId,
    };
    let approved: WhatsAppPreparedAction | undefined;
    try {
      const lookup = reviewing ? resolveActionApprovalForReview : resolveActionApproval;
      const receipt = lookup(response, {
        ...identity,
        tenantId: options.nativeTenantId,
        arguments: input,
      });
      approved = await execution.loadApprovalAction(receipt, options.tenantId);
    } catch (error) {
      if (!(error instanceof ActionApprovalError) || error.code !== 'ACTION_APPROVAL_REQUIRED')
        throw error;
    }
    const completedSend =
      operation === 'send' && approved?.approval?.decision !== 'reject'
        ? await execution.assertCanRetry(identity)
        : false;
    let source: ActionInstructionSource;
    const turn = resolveActionTurn(response, userId);
    if (turn.ok) {
      if (
        turn.value.assistantMessageId !== identity.assistantMessageId ||
        turn.value.conversationId !== identity.conversationId
      )
        throw new FoundationError('WHATSAPP_ACTION_SOURCE_MISMATCH');
      const saved = await turn.value.waitForPersistence();
      if (!saved.ok) throw new FoundationError(saved.error.code);
      source = await readSource(
        owner,
        saved.value.conversationId,
        saved.value.instructionMessageId,
        input.groupId,
      );
    } else {
      if (turn.error.code !== 'ACTION_TURN_REQUIRED') throw new FoundationError(turn.error.code);
      // A native resume has no new user-message save promise. Only its consumed claim can name the old plan.
      const sourceReceipt = approved
        ? undefined
        : resolveConsumedActionSourceReceipt(response, userId);
      const prior =
        approved ??
        (sourceReceipt
          ? await execution.loadApprovalAction(sourceReceipt, options.tenantId)
          : undefined);
      if (!prior) throw new FoundationError('WHATSAPP_ACTION_SOURCE_REQUIRED');
      source = await readSource(
        owner,
        prior.source.conversationId,
        prior.source.instructionMessageId,
        input.groupId,
      );
      if (digestActionApprovalArguments(source) !== digestActionApprovalArguments(prior.source))
        throw new FoundationError('WHATSAPP_ACTION_SOURCE_CHANGED');
    }
    if (
      approved &&
      (approved.identity.agentId !== identity.agentId ||
        digestActionApprovalArguments(source) !== digestActionApprovalArguments(approved.source))
    )
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_CHANGED');
    const directUserAuthorization =
      operation === 'send' && turn.ok && !(await options.isBackgroundRun(identity));
    if (reviewing && approved?.approval?.decision === 'reject') {
      planned.set(call.toolCallId, approved);
      return approved;
    }
    if (completedSend) {
      const savedPlan = approved ?? (await execution.loadDurablePlan(identity));
      const plan = workSession ? { ...savedPlan, workSessionBinding: workSession } : savedPlan;
      const plannedInput = whatsappActionInputs.send.parse(plan.input);
      const currentInput = whatsappActionInputs.send.parse(input);
      delete plannedInput.policyVersion;
      delete currentInput.policyVersion;
      if (
        plan.identity.agentId !== identity.agentId ||
        digestActionApprovalArguments(plan.source) !== digestActionApprovalArguments(source) ||
        digestActionApprovalArguments(plannedInput) !== digestActionApprovalArguments(currentInput)
      )
        throw execution.reviewChanged('completed_retry_changed');
      if (
        (currentInput.imageFileId !== undefined) !== (plan.photoEvidence !== undefined) ||
        (plan.photoEvidence && plan.photoEvidence.fileId !== currentInput.imageFileId)
      )
        throw new FoundationError('WHATSAPP_ACTION_PHOTO_EVIDENCE_INVALID');
      completedSends.add(plan.actionId);
      planned.set(call.toolCallId, plan);
      await options.markRun(identity);
      return plan;
    }
    let photo: WhatsAppActionPhoto | undefined;
    if (operation === 'send' && 'imageFileId' in input && input.imageFileId !== undefined) {
      if (!(await options.photoSendEnabled()))
        throw new FoundationError('WHATSAPP_PHOTO_SEND_DISABLED');
      if (!options.readPhoto) throw new FoundationError('WHATSAPP_PHOTO_SEND_NOT_READY');
      try {
        photo = await options.readPhoto(
          {
            userId,
            conversationId: source.conversationId,
            instructionMessageId: source.instructionMessageId,
            nativeTenantId: source.nativeTenantId,
            fileId: input.imageFileId,
            groupId: input.groupId,
          },
          approved?.photoEvidence,
          signal,
        );
      } catch (error) {
        await recordPhotoReadFailure(identity, source, input, approved, error);
        throw error;
      }
    }
    // Human confirmation authorizes this final draft. CRS determines review, not a veto after confirmation.
    const savedPlan =
      approved ??
      (await execution.prepare(
        identity,
        source,
        { ...input },
        photo?.evidence,
        options.scoreCrs ? { score: options.scoreCrs, signal } : undefined,
        directUserAuthorization,
        workSession,
      ));
    const plan = workSession ? { ...savedPlan, workSessionBinding: workSession } : savedPlan;
    if (approved && Boolean(approved.photoEvidence) !== Boolean(photo))
      throw new FoundationError('WHATSAPP_ACTION_PHOTO_EVIDENCE_INVALID');
    planned.set(call.toolCallId, plan);
    await options.markRun(identity);
    return plan;
  };
  const readSource = async (
    owner: AuthContext,
    conversationId: string,
    instructionMessageId: string,
    projectId: string,
  ): Promise<ActionInstructionSource> => {
    const source = await options.sources.resolveOwnedNativeUserInstruction({
      nativeTenantId: options.nativeTenantId,
      userId,
      conversationId,
      instructionMessageId,
    });
    if (!source.ok) throw new FoundationError(source.error.code);
    const scopeMatches =
      source.nativeScope.kind === 'unscoped'
        ? options.nativeTenantId === undefined && source.nativeScope.tenantId === null
        : source.nativeScope.tenantId === options.nativeTenantId;
    if (!scopeMatches || source.instruction.messageId !== instructionMessageId)
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_MISMATCH');
    return {
      tenantId: owner.tenantId,
      userId,
      conversationId,
      instructionMessageId,
      projectId,
      text: source.instruction.text,
      createdAt: source.instruction.createdAt,
      ...(options.nativeTenantId !== undefined ? { nativeTenantId: options.nativeTenantId } : {}),
    };
  };
  bindActionApprovalCallbacks(response, {
    recordDecision: (receipt) => execution.recordDecision(receipt, options.tenantId),
    crsGateToolNames: [whatsappSendActionToolName],
    onDenied: async (input) => {
      const plan = planned.get(input.toolUseId);
      if (
        !plan ||
        plan.identity.toolName !== input.toolName ||
        plan.approval?.decision === 'reject'
      )
        return {};
      await execution.recordTerminal(
        plan,
        'blocked',
        'Native tool policy denied execution',
        'not_required',
      );
      return {};
    },
    beforeReview: async (input, signal) => {
      const operation = operations.get(input.toolName);
      if (!operation) return {};
      if (!input.executingAgentId?.trim())
        return { decision: 'deny', reason: 'WHATSAPP_ACTION_AGENT_REQUIRED' };
      const parsed = whatsappActionInputs[operation].parse(input.toolInput);
      const generation = resolveActionApprovalGeneration(response, userId);
      const plan = await prepare(
        operation,
        parsed,
        {
          ...generation,
          toolName: input.toolName,
          toolCallId: input.toolUseId,
          agentId: input.executingAgentId,
        },
        true,
        signal,
      );
      if (signal.aborted) {
        if (plan.approval?.decision === 'reject')
          return { decision: 'deny', reason: 'WHATSAPP_ACTION_CANCELLED' };
        await execution.recordTerminal(
          plan,
          'cancelled',
          'Generation cancelled before execution',
          'not_required',
        );
        return { decision: 'deny', reason: 'WHATSAPP_ACTION_CANCELLED' };
      }
      if (operation !== 'send')
        return { decision: 'allow', reason: 'READ_PERMISSION_VERIFIED', updatedInput: plan.input };
      if (plan.approval)
        // The SDK first verifies the original reviewed proposal, then applies the human edit.
        // Rewriting it to the approved text here would invalidate that proposal comparison.
        return { decision: 'allow', reason: 'HUMAN_CONFIRMED_DRAFT' };
      let reason: string;
      if (plan.assessment?.decision === 'auto_execute') {
        reason = plan.assessment.reasonCode;
      } else {
        reason =
          serializeWhatsAppOutboundPresentation(
            await presentOutbound(
              plan,
              { status: 'awaiting_approval', reference: plan.actionId },
              String(plan.input.accountId),
              String(plan.input.chatId),
            ),
          ) ?? 'WHATSAPP_CRS_REVIEW_REQUIRED';
      }
      return {
        decision: plan.assessment?.decision === 'auto_execute' ? 'allow' : 'ask',
        reason,
        updatedInput: plan.input,
        allowedDecisions: ['approve', 'reject', 'edit'],
      };
    },
  });
  return async (operation, input, invocation, maxResultChars, signal) => {
    const plan = await prepare(operation, input, invocation);
    let approval: 'approved' | 'not_required' = plan.approval ? 'approved' : 'not_required';
    if (operation === 'send' && plan.assessment?.decision !== 'auto_execute') {
      resolveActionApproval(response, {
        ...plan.identity,
        tenantId: options.nativeTenantId,
        arguments: plan.input,
      });
      approval = 'approved';
    }
    const assertReady = async (context?: CapabilityResolutionContext) => {
      if (context) {
        if (operation === 'send') {
          await options.assertCapability(input.groupId, context);
          if (!plan.approval && !completedSends.has(plan.actionId))
            await execution.assertCurrentPolicy(plan);
        }
        const generation = resolveActionApprovalGeneration(response, userId);
        if (
          generation.runEpoch !== plan.identity.runEpoch ||
          generation.assistantMessageId !== plan.identity.assistantMessageId ||
          generation.conversationId !== plan.identity.conversationId
        )
          throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
        if (approval === 'approved')
          resolveActionApproval(response, {
            ...plan.identity,
            tenantId: options.nativeTenantId,
            arguments: plan.input,
          });
        await options.assertRunReady(plan.identity);
        return;
      }
      const current = await prepare(operation, input, invocation);
      if (current.actionId !== plan.actionId || current.policyVersion !== plan.policyVersion)
        throw execution.reviewChanged('reprepared_action_changed');
      if (operation === 'send' && !current.approval && !completedSends.has(plan.actionId))
        await execution.assertCurrentPolicy(current);
    };
    await assertReady();
    if (operation === 'send') {
      // Stable across resume, transport retry and audit retry; no new identifier after uncertainty.
      const hash = plan.actionId.slice(0, 32);
      const requestId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      const finalInput = whatsappActionInputs.send.parse(plan.input);
      let photo: WhatsAppActionPhoto | undefined;
      let photoReplayEvidence: WhatsAppPhotoEvidence | undefined;
      try {
        if (finalInput.imageFileId !== undefined && completedSends.has(plan.actionId)) {
          photoReplayEvidence = plan.photoEvidence;
          if (!photoReplayEvidence || photoReplayEvidence.fileId !== finalInput.imageFileId)
            throw new FoundationError('WHATSAPP_ACTION_PHOTO_EVIDENCE_INVALID');
        } else {
          photo =
            finalInput.imageFileId === undefined
              ? undefined
              : await options.readPhoto?.(
                  {
                    userId,
                    conversationId: plan.source.conversationId,
                    instructionMessageId: plan.source.instructionMessageId,
                    nativeTenantId: plan.source.nativeTenantId,
                    fileId: finalInput.imageFileId,
                    groupId: finalInput.groupId,
                  },
                  plan.photoEvidence,
                  signal,
                );
        }
        if (finalInput.imageFileId !== undefined && !photo)
          if (!photoReplayEvidence) throw new FoundationError('WHATSAPP_PHOTO_SEND_NOT_READY');
      } catch (error) {
        const cancelled =
          error instanceof FoundationError && error.code === 'WHATSAPP_PHOTO_READ_CANCELLED';
        await execution.recordTerminal(
          plan,
          cancelled ? 'cancelled' : 'failed',
          actionFailureCode(error, 'WHATSAPP_PHOTO_READ_FAILED'),
          approval,
        );
        throw error;
      }
      let result: object;
      try {
        result = await options.send(
          finalInput,
          requestId,
          execution.sendAudit(plan, approval),
          assertReady,
          photo,
          photoReplayEvidence,
          invocation.beforeExternalDispatch,
        );
      } catch (error) {
        const sendErrorCode =
          error instanceof FoundationError || error instanceof WhatsAppSendNotDispatchedError
            ? error.code
            : undefined;
        const policyFailure =
          sendErrorCode !== undefined &&
          [
            'CRS_POLICY_LOOKUP_FAILED',
            'CRS_POLICY_INVALID',
            'WHATSAPP_ACTION_POLICY_CHANGED',
          ].includes(sendErrorCode);
        if (policyFailure && sendErrorCode) {
          await execution.recordTerminal(plan, 'blocked', sendErrorCode, approval);
        } else if (
          error instanceof WhatsAppSendNotDispatchedError &&
          ![
            'WHATSAPP_SEND_IN_PROGRESS',
            'WHATSAPP_SEND_UNCERTAIN',
            'WHATSAPP_SEND_RECEIPT_NOT_FOUND',
          ].includes(error.code)
        ) {
          await execution.recordTerminal(plan, 'failed', error.code, approval);
        }
        if (
          sendErrorCode !== 'WHATSAPP_SEND_UNCERTAIN' &&
          sendErrorCode !== 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN'
        )
          throw error;
        // The send ledger owns this state. Expose it without starting another dispatch.
        result = { status: 'uncertain', code: sendErrorCode };
      }
      let outboundOutcome: Parameters<typeof presentOutboundResult>[0]['outcome'];
      if ('status' in result && result.status === 'sent') {
        outboundOutcome = {
          status: 'sent',
          ...('providerMessageId' in result && typeof result.providerMessageId === 'string'
            ? { reference: result.providerMessageId }
            : {}),
        };
      } else if (
        'status' in result &&
        ['dispatching', 'uncertain', 'unknown'].includes(String(result.status))
      ) {
        outboundOutcome = { status: 'uncertain', reference: plan.actionId };
      } else {
        const code =
          'errorCode' in result &&
          typeof result.errorCode === 'string' &&
          /^[A-Z][A-Z0-9_]*$/.test(result.errorCode)
            ? result.errorCode
            : 'WHATSAPP_SEND_RESULT_INVALID';
        outboundOutcome = { status: 'failed', code };
      }
      const outbound = await presentOutbound(
        plan,
        outboundOutcome,
        finalInput.accountId,
        finalInput.chatId,
      );
      if ('status' in result && result.status === 'sent')
        await assertWorkSessionEvidenceDurable(plan, invocation);
      return {
        ...result,
        finalText: finalInput.text,
        approvalStatus: approval,
        contentOrigin:
          plan.approval?.decision === 'edit' && plan.approval.humanEditedText
            ? 'human_edited_ai_draft'
            : 'ai_draft',
        actionId: plan.actionId,
        reporting: 'queued_action_log',
        providerAcceptanceOnly: outbound.status === 'sent',
        outbound,
        ...(photo ? { attachmentType: photo.evidence.mimeType } : {}),
      };
    }
    await execution.startRead(plan, approval);
    let result: {
      success: boolean;
      scope: string;
      operation: WhatsAppActionOperation;
      data: unknown;
    };
    let encoded: string;
    try {
      // Reads also cross the Hub dispatch boundary. Revalidate native authority first,
      // then consume the one-use Hub permit immediately before touching the source.
      await assertReady();
      await invocation.beforeExternalDispatch?.();
      const data = await options.read(operation, input);
      result = { success: true, scope: 'authorized_whatsapp_line', operation, data };
      encoded = JSON.stringify(result);
      if (encoded.length > maxResultChars)
        throw new FoundationError('WHATSAPP_READ_RESULT_TOO_LARGE');
    } catch (error) {
      await execution.recordTerminal(
        plan,
        error instanceof FoundationError && error.code === 'WHATSAPP_PHOTO_READ_CANCELLED'
          ? 'cancelled'
          : 'failed',
        error instanceof FoundationError ? error.code : 'WHATSAPP_READ_UNAVAILABLE',
        approval,
      );
      throw error;
    }
    try {
      await assertReady();
    } catch (error) {
      await execution.recordTerminal(
        plan,
        'cancelled',
        'Execution authority changed before publishing the read result',
        approval,
      );
      throw error;
    }
    const winner = await execution.recordTerminal(
      plan,
      'completed',
      JSON.stringify({
        resultDigest: createHash('sha256').update(encoded).digest('hex'),
        resultCharacters: encoded.length,
        operation,
        accountId: 'accountId' in input ? input.accountId : undefined,
        chatId: 'chatId' in input ? input.chatId : undefined,
        evidence: 'Exact result returned to the requesting AI tool; digest identifies this page',
      }),
      approval,
    );
    if (winner.status !== 'completed') throw new FoundationError('WHATSAPP_ACTION_CANCELLED');
    await assertWorkSessionEvidenceDurable(plan, invocation);
    return { ...result, actionId: plan.actionId, reporting: 'queued_action_log' };
  };
}
