import { actionLogItemSchema, actionPolicySchema } from 'librechat-data-provider';
import type {
  WhatsAppActionOutbox,
  WhatsAppReviewMode,
  WhatsAppReviewScope,
} from '@librechat/data-schemas';
import type { ActionGovernanceMethods, ActionLogItem, ActionPolicy } from 'librechat-data-provider';
import type { CapabilityWorkExecutionAuthority } from '@librechat/data-schemas';
import type { WhatsAppWorkSessionBinding } from '../leaf/whatsapp/workSessionEvidence';
import type { WhatsAppPhotoEvidence } from '../leaf/whatsapp/photoEvidence';
import type { WhatsAppCrsFactorAssessment } from './whatsappCrsScoring';
import type { WhatsAppSendAudit } from '../leaf/whatsapp/sendAudit';
import type { WhatsAppExecutionIdentity } from './identity';
import type { ActionApprovalReceipt } from './approval';
import type { ActionInstructionSource } from './events';
import type { CrsFactors, CrsAssessment } from './crs';
import {
  parseWhatsAppWorkSessionBinding,
  readWhatsAppWorkSessionEvidence,
  resolveWhatsAppWorkSessionCapabilityEvidence,
  resolveWhatsAppWorkSessionEvidenceRef,
  workSessionExecutionEvidence,
} from '../leaf/whatsapp/workSessionEvidence';
import { actionEvent, actionEventId, actionReportEvent, instructionEvent } from './events';
import { actionPhotoEvidence, readActionPlanMetadata } from './recovery';
import { digestActionApprovalArguments } from './approval';
import { FoundationError } from '../leaf/foundation/types';
import { assessCrsAction } from './crs';

export type { WhatsAppExecutionIdentity } from './identity';
export type WhatsAppReviewChangeReason =
  | 'review_mode_fenced'
  | 'prepared_plan_changed'
  | 'approval_arguments_changed'
  | 'approval_photo_changed'
  | 'durable_plan_arguments_changed'
  | 'completed_retry_changed'
  | 'reprepared_action_changed';
export interface WhatsAppPreparedAction {
  actionId: string;
  source: ActionInstructionSource;
  identity: WhatsAppExecutionIdentity;
  input: Record<string, unknown>;
  assessment?: CrsAssessment;
  directUserAuthorization?: boolean;
  policyVersion?: number;
  event: ActionLogItem;
  photoEvidence?: WhatsAppPhotoEvidence;
  /** Comes only from the request-bound consumed native claim, never a model argument or SQL plan. */
  approval?: ActionApprovalReceipt;
  /** Canonical Hub IDs are recorded as a source-owned outbox cross-reference. */
  workSessionBinding?: WhatsAppWorkSessionBinding;
}
export interface WhatsAppExecutionDependencies {
  outbox: Pick<
    WhatsAppActionOutbox,
    'get' | 'enqueueEvents' | 'enqueue' | 'settleAction' | 'listRun'
  >;
  policies: Pick<ActionGovernanceMethods, 'getActionPoliciesForScopes'>;
  /** Only verified server assessments may provide factors. Undefined remains unscorable. */
  score: (
    source: ActionInstructionSource,
    identity: WhatsAppExecutionIdentity,
    input: Record<string, unknown>,
  ) => Promise<CrsFactors | undefined>;
  reviewMode: (scope: WhatsAppReviewScope) => Promise<WhatsAppReviewMode>;
  lockReviewMode: (
    client: Parameters<WhatsAppSendAudit['onFence']>[0],
    scope: WhatsAppReviewScope,
  ) => Promise<WhatsAppReviewMode>;
  /** Emits a content-free reason code for review consistency failures. */
  reportReviewDiagnostic?: (reason: WhatsAppReviewChangeReason) => void;
  now: () => string;
}

export type WhatsAppCrsScorer = (
  input: Readonly<Record<string, unknown>>,
  signal?: AbortSignal,
) => Promise<WhatsAppCrsFactorAssessment | undefined>;

export function whatsAppActionId(identity: Omit<WhatsAppExecutionIdentity, 'agentId'>): string {
  return actionEventId([
    identity.tenantId,
    identity.nativeTenantId ?? '',
    identity.userId,
    identity.conversationId,
    identity.assistantMessageId,
    String(identity.runEpoch),
    identity.toolCallId,
    identity.toolName,
  ]);
}
function plannedEventId(actionId: string): string {
  return actionEventId([actionId, 'plan']);
}
function scope(source: ActionInstructionSource) {
  return { tenantId: source.tenantId, userId: source.userId };
}
function asSnapshot(assessment: CrsAssessment | undefined): ActionLogItem['crs'] {
  return assessment ? { ...assessment } : undefined;
}
function sameEvent(left: ActionLogItem, right: ActionLogItem): boolean {
  return digestActionApprovalArguments(left) === digestActionApprovalArguments(right);
}

/** Durable action orchestration. Authorization, source proof and provider dispatch stay caller-owned. */
export class WhatsAppActionExecution {
  constructor(private readonly dependencies: WhatsAppExecutionDependencies) {}

  reviewChanged(reason: WhatsAppReviewChangeReason): FoundationError {
    try {
      this.dependencies.reportReviewDiagnostic?.(reason);
    } catch {
      // Diagnostics must not weaken the review guard or change its result.
    }
    return new FoundationError('WHATSAPP_ACTION_REVIEW_CHANGED');
  }

  /** Rechecks only the saved Project policy revision; approval resume never calls the scorer. */
  async assertCurrentPolicy(plan: WhatsAppPreparedAction): Promise<void> {
    if (plan.identity.toolName !== 'leaf_company_whatsapp_send') return;
    let policies: ActionPolicy[];
    try {
      policies = await this.dependencies.policies.getActionPoliciesForScopes({
        tenantId: plan.source.tenantId,
        scopes: [{ scopeType: 'project', scopeId: plan.source.projectId }],
      });
    } catch {
      throw new FoundationError('CRS_POLICY_LOOKUP_FAILED');
    }
    const matching = policies.filter(
      (policy) => policy.scopeType === 'project' && policy.scopeId === plan.source.projectId,
    );
    if (
      matching.length > 1 ||
      matching.some((policy) => !actionPolicySchema.safeParse(policy).success)
    )
      throw new FoundationError('CRS_POLICY_INVALID');
    if (matching[0]?.version !== plan.policyVersion)
      throw new FoundationError('WHATSAPP_ACTION_POLICY_CHANGED');
  }

  async assertCanRetry(identity: WhatsAppExecutionIdentity): Promise<boolean> {
    const actionId = whatsAppActionId(identity);
    const events = await this.dependencies.outbox.listRun({
      tenantId: identity.tenantId,
      userId: identity.userId,
      conversationId: identity.conversationId,
      assistantMessageId: identity.assistantMessageId,
      runEpoch: identity.runEpoch,
    });
    const actionEvents = events.filter(
      (event) => event.actionId === actionId && event.attempt === 1,
    );
    if (actionEvents.some((event) => event.eventType === 'action_completed')) return true;
    if (
      actionEvents.some((event) =>
        ['action_failed', 'action_blocked', 'action_cancelled', 'action_unconfirmed'].includes(
          event.eventType,
        ),
      )
    )
      throw new FoundationError('WHATSAPP_ACTION_TERMINAL');
    if (
      actionEvents.some((event) => event.eventType === 'action_started') &&
      !actionEvents.some((event) => event.eventType === 'action_completed')
    )
      throw new FoundationError('WHATSAPP_ACTION_IN_PROGRESS');
    return false;
  }

  async startRead(
    plan: WhatsAppPreparedAction,
    approvalStatus: ActionLogItem['approvalStatus'],
  ): Promise<void> {
    const event = actionEvent({
      source: plan.source,
      actionId: plan.actionId,
      attempt: 1,
      eventType: 'action_started',
      actor: 'ai',
      actorId: plan.identity.agentId,
      status: 'running',
      createdAt: this.dependencies.now(),
      toolName: plan.identity.toolName,
      crs: plan.assessment,
      approvalStatus,
      relatedObject: plan.event.relatedObject,
      executionEvidence: workSessionExecutionEvidence(
        JSON.stringify({ phase: 'started' }),
        plan.workSessionBinding,
      ),
    });
    const previous = await this.dependencies.outbox.get({
      ...scope(plan.source),
      eventId: event.eventId,
    });
    const priorBinding = parseWhatsAppWorkSessionBinding(previous?.executionEvidence);
    if (
      previous &&
      (priorBinding?.operationId !== plan.workSessionBinding?.operationId ||
        priorBinding?.attemptId !== plan.workSessionBinding?.attemptId ||
        priorBinding?.toolCallId !== plan.workSessionBinding?.toolCallId ||
        priorBinding?.workId !== plan.workSessionBinding?.workId ||
        priorBinding?.runId !== plan.workSessionBinding?.runId ||
        priorBinding?.conversationId !== plan.workSessionBinding?.conversationId ||
        priorBinding?.argumentsDigest !== plan.workSessionBinding?.argumentsDigest ||
        priorBinding?.executingAgentId !== plan.workSessionBinding?.executingAgentId)
    )
      throw new FoundationError('WHATSAPP_WORK_SESSION_BINDING_CONFLICT');
    await this.dependencies.outbox.enqueueEvents({
      ...scope(plan.source),
      events: [previous ?? event],
    });
  }

  /** The dispatch fence and every provider outcome share the sender's SQL transaction. */
  sendAudit(
    plan: WhatsAppPreparedAction,
    approvalStatus: ActionLogItem['approvalStatus'],
  ): WhatsAppSendAudit {
    const enqueue = async (
      client: Parameters<WhatsAppSendAudit['onFence']>[0],
      event: ActionLogItem,
    ) => this.dependencies.outbox.enqueue(client, { ...scope(plan.source), event });
    return {
      onFence: async (client, fence) => {
        if (plan.identity.toolName === 'leaf_company_whatsapp_send') {
          const accountId = plan.input.accountId;
          if (typeof accountId !== 'string' || !accountId.trim())
            throw new FoundationError('WHATSAPP_REVIEW_SCOPE_INVALID');
          const reviewMode = await this.dependencies.lockReviewMode(client, {
            tenantId: plan.source.tenantId,
            userId: plan.source.userId,
            accountId,
          });
          if (reviewMode === 'manual_review' && approvalStatus !== 'approved')
            throw this.reviewChanged('review_mode_fenced');
        }
        await enqueue(
          client,
          actionEvent({
            source: plan.source,
            actionId: plan.actionId,
            attempt: 1,
            eventType: 'action_started',
            actor: 'ai',
            actorId: plan.identity.agentId,
            status: 'running',
            createdAt: fence.startedAt,
            toolName: plan.identity.toolName,
            crs: plan.assessment,
            approvalStatus,
            relatedObject: plan.event.relatedObject,
            executionEvidence: workSessionExecutionEvidence(
              JSON.stringify({
                clientRequestId: fence.clientRequestId,
                chatId: fence.chatId,
              }),
              plan.workSessionBinding,
            ),
          }),
        );
      },
      onOutcome: async (client, outcome) => {
        const status = (
          { sent: 'completed', uncertain: 'unconfirmed', rejected: 'blocked' } as const
        )[outcome.state];
        const terminal = this.terminal(
          plan,
          status,
          outcome.recordedAt,
          JSON.stringify({ ...outcome, delivery: 'not_confirmed', read: 'not_confirmed' }),
          approvalStatus,
        );
        await enqueue(client, terminal);
        await enqueue(client, actionReportEvent(terminal, plan.source, terminal.createdAt));
      },
    };
  }

  async prepare(
    identity: WhatsAppExecutionIdentity,
    source: ActionInstructionSource,
    input: Record<string, unknown>,
    photoEvidence?: WhatsAppPhotoEvidence,
    crsScoring?: { score: WhatsAppCrsScorer; signal?: AbortSignal },
    directUserAuthorization = false,
    workSessionBinding?: WhatsAppWorkSessionBinding,
  ): Promise<WhatsAppPreparedAction> {
    if (
      identity.tenantId !== source.tenantId ||
      identity.nativeTenantId !== source.nativeTenantId ||
      identity.userId !== source.userId ||
      identity.conversationId !== source.conversationId ||
      !identity.agentId.trim()
    )
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_MISMATCH');
    if (
      workSessionBinding &&
      (workSessionBinding.toolCallId !== identity.toolCallId ||
        !workSessionBinding.operationId.trim() ||
        !workSessionBinding.attemptId.trim())
    )
      throw new FoundationError('WHATSAPP_WORK_SESSION_BINDING_INVALID');
    const actionId = whatsAppActionId(identity);
    const sending = identity.toolName === 'leaf_company_whatsapp_send';
    const hasPhoto = input.imageFileId !== undefined;
    if (
      (hasPhoto &&
        (!sending ||
          !photoEvidence ||
          !actionPhotoEvidence.safeParse(photoEvidence).success ||
          photoEvidence.fileId !== input.imageFileId)) ||
      (!hasPhoto && photoEvidence !== undefined)
    )
      throw new FoundationError('WHATSAPP_ACTION_PHOTO_EVIDENCE_INVALID');
    if (
      !sending &&
      ![
        'leaf_company_whatsapp_lines',
        'leaf_company_whatsapp_chats',
        'leaf_company_whatsapp_messages',
      ].includes(identity.toolName)
    )
      throw new FoundationError('WHATSAPP_ACTION_TOOL_INVALID');
    const [existing, policies] = await Promise.all([
      this.dependencies.outbox.get({ ...scope(source), eventId: plannedEventId(actionId) }),
      sending
        ? this.dependencies.policies.getActionPoliciesForScopes({
            tenantId: source.tenantId,
            scopes: [{ scopeType: 'project', scopeId: source.projectId }],
          })
        : Promise.resolve([]),
    ]);
    const policy = policies.find(
      (item) => item.scopeType === 'project' && item.scopeId === source.projectId,
    );
    const normalized = { ...input };
    delete normalized.policyVersion;
    if (policy) normalized.policyVersion = policy.version;
    if (existing) {
      const prior = await this.loadDurablePlan(identity);
      const matches =
        digestActionApprovalArguments(source) === digestActionApprovalArguments(prior.source) &&
        digestActionApprovalArguments(normalized) === digestActionApprovalArguments(prior.input) &&
        digestActionApprovalArguments(photoEvidence ?? null) ===
          digestActionApprovalArguments(prior.photoEvidence ?? null) &&
        (prior.directUserAuthorization === true) === directUserAuthorization &&
        prior.policyVersion === policy?.version;
      if (!matches) {
        await this.recordTerminal(prior, 'blocked', 'WHATSAPP_ACTION_REVIEW_CHANGED', undefined);
        throw this.reviewChanged('durable_plan_arguments_changed');
      }
      if (sending) {
        const accountId = normalized.accountId;
        if (typeof accountId !== 'string' || !accountId.trim())
          throw new FoundationError('WHATSAPP_REVIEW_SCOPE_INVALID');
        const mode = await this.dependencies.reviewMode({
          tenantId: source.tenantId,
          userId: source.userId,
          accountId,
        });
        if (mode === 'manual_review' && prior.event.approvalStatus === 'not_required') {
          await this.recordTerminal(prior, 'blocked', 'WHATSAPP_ACTION_REVIEW_CHANGED', undefined);
          throw this.reviewChanged('review_mode_fenced');
        }
      }
      return workSessionBinding ? { ...prior, workSessionBinding } : prior;
    }
    let userRequiresReview = false;
    if (sending) {
      const accountId = normalized.accountId;
      if (typeof accountId !== 'string' || !accountId.trim())
        throw new FoundationError('WHATSAPP_REVIEW_SCOPE_INVALID');
      userRequiresReview =
        (await this.dependencies.reviewMode({
          tenantId: source.tenantId,
          userId: source.userId,
          accountId,
        })) === 'manual_review';
    }
    let factors: CrsFactors | undefined;
    let scoreUnavailable = false;
    if (sending && policy) {
      try {
        factors = crsScoring
          ? (await crsScoring.score(normalized, crsScoring.signal))?.factors
          : await this.dependencies.score(source, identity, normalized);
      } catch {
        crsScoring?.signal?.throwIfAborted();
        scoreUnavailable = true;
      }
    }
    const assessment = sending
      ? assessCrsAction({
          factors,
          scopes: [{ scopeType: 'project', scopeId: source.projectId }],
          policies,
          userRequiresReview,
        })
      : undefined;
    const finalAssessment =
      scoreUnavailable && assessment
        ? { ...assessment, decision: 'unscorable' as const, reasonCode: 'CRS_SCORE_UNAVAILABLE' }
        : assessment;
    const reviewRequired = sending && finalAssessment?.decision !== 'auto_execute';
    const raw = actionEvent({
      source,
      actionId,
      attempt: 1,
      eventType: 'action_planned',
      actor: 'ai',
      actorId: identity.agentId,
      status: reviewRequired ? 'awaiting_approval' : 'planned',
      createdAt: this.dependencies.now(),
      toolName: identity.toolName,
      content: JSON.stringify(normalized),
      crs: asSnapshot(finalAssessment),
      approvalStatus: reviewRequired ? 'awaiting' : 'not_required',
      relatedObject: {
        type: 'agent_run',
        id: `${identity.assistantMessageId}:${identity.runEpoch}`,
      },
      executionEvidence: JSON.stringify({
        responseMessageId: identity.assistantMessageId,
        runEpoch: identity.runEpoch,
        toolCallId: identity.toolCallId,
        agentId: identity.agentId,
        nativeTenantId: identity.nativeTenantId ?? null,
        generationTenantId: identity.generationTenantId ?? null,
        directUserAuthorization,
        ...(photoEvidence ? { photoEvidence } : {}),
      }),
    });
    const event = actionLogItemSchema.parse({ ...raw, eventId: plannedEventId(actionId) });
    if (existing && !sameEvent(existing, event)) {
      const prior = await this.loadDurablePlan(identity);
      await this.recordTerminal(prior, 'blocked', 'WHATSAPP_ACTION_REVIEW_CHANGED', undefined);
      throw this.reviewChanged('prepared_plan_changed');
    }
    await this.dependencies.outbox.enqueueEvents({
      ...scope(source),
      events: [instructionEvent(source), event],
    });
    return {
      actionId,
      source,
      identity,
      input: normalized,
      assessment: finalAssessment,
      directUserAuthorization,
      policyVersion: policy?.version,
      event,
      ...(photoEvidence ? { photoEvidence } : {}),
      ...(workSessionBinding ? { workSessionBinding } : {}),
    };
  }

  async loadApprovalAction(
    receipt: ActionApprovalReceipt,
    tenantId: string,
  ): Promise<WhatsAppPreparedAction> {
    if (
      !receipt.proposedArgumentsDigest ||
      receipt.proposedArgumentsDigest.length !== 64 ||
      !receipt.argumentsDigest ||
      receipt.argumentsDigest.length !== 64
    )
      throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
    const plan = await this.loadDurablePlan(
      { ...receipt, tenantId, nativeTenantId: receipt.tenantId },
      receipt.proposedArgumentsDigest,
    );
    const finalInput = receipt.finalArguments ?? plan.input;
    if (digestActionApprovalArguments(finalInput) !== receipt.argumentsDigest)
      throw this.reviewChanged('approval_arguments_changed');
    if (finalInput.imageFileId !== plan.input.imageFileId)
      throw this.reviewChanged('approval_photo_changed');
    return { ...plan, input: finalInput, approval: receipt };
  }

  async loadDurablePlan(
    receipt: Omit<WhatsAppExecutionIdentity, 'agentId'>,
    argumentsDigest?: string,
  ): Promise<WhatsAppPreparedAction> {
    const actionId = whatsAppActionId(receipt);
    const event = await this.dependencies.outbox.get({
      tenantId: receipt.tenantId,
      userId: receipt.userId,
      eventId: plannedEventId(actionId),
    });
    if (
      !event ||
      event.eventType !== 'action_planned' ||
      event.sourceKind !== 'message' ||
      event.actionId !== actionId ||
      event.toolName !== receipt.toolName ||
      !event.conversationId ||
      !event.instructionMessageId ||
      !event.projectId ||
      event.conversationId !== receipt.conversationId ||
      event.groupId !== event.projectId ||
      event.relatedObject?.type !== 'agent_run' ||
      event.relatedObject.id !== `${receipt.assistantMessageId}:${receipt.runEpoch}` ||
      !event.content
    )
      throw new FoundationError('WHATSAPP_ACTION_PLAN_REQUIRED');
    let input: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(event.content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('invalid action input');
      input = parsed as Record<string, unknown>;
    } catch {
      throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
    }
    if (argumentsDigest && digestActionApprovalArguments(input) !== argumentsDigest)
      throw this.reviewChanged('durable_plan_arguments_changed');
    if (!event.executionEvidence) throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
    const metadata = readActionPlanMetadata(event.executionEvidence);
    if (!metadata.ok) throw new FoundationError(metadata.error.code);
    const directUserAuthorization = metadata.value.directUserAuthorization === true;
    if (event.toolName === 'leaf_company_whatsapp_send' && !event.crs)
      throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
    if (
      (input.imageFileId !== undefined &&
        (receipt.toolName !== 'leaf_company_whatsapp_send' ||
          metadata.value.photoEvidence?.fileId !== input.imageFileId)) ||
      (input.imageFileId === undefined && metadata.value.photoEvidence !== undefined)
    )
      throw new FoundationError('WHATSAPP_ACTION_PHOTO_EVIDENCE_INVALID');
    if (
      metadata.value.generationTenantId !== (receipt.generationTenantId ?? null) ||
      metadata.value.nativeTenantId !== (receipt.nativeTenantId ?? null) ||
      metadata.value.responseMessageId !== receipt.assistantMessageId ||
      metadata.value.runEpoch !== receipt.runEpoch ||
      metadata.value.toolCallId !== receipt.toolCallId ||
      metadata.value.agentId !== event.actorId
    )
      throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
    const sourceIdentity = {
      tenantId: receipt.tenantId,
      userId: receipt.userId,
      conversationId: event.conversationId,
      instructionMessageId: event.instructionMessageId,
      projectId: event.projectId,
    };
    const original = await this.dependencies.outbox.get({
      tenantId: receipt.tenantId,
      userId: receipt.userId,
      eventId: `instruction:${actionEventId([
        sourceIdentity.tenantId,
        sourceIdentity.userId,
        sourceIdentity.conversationId,
        sourceIdentity.instructionMessageId,
        sourceIdentity.projectId,
      ])}`,
    });
    if (
      !original ||
      original.eventType !== 'instruction' ||
      !original.content ||
      original.actorId !== receipt.userId ||
      original.projectId !== event.projectId
    )
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_REQUIRED');
    const source = {
      ...sourceIdentity,
      text: original.content,
      createdAt: original.createdAt,
      ...(receipt.nativeTenantId !== undefined ? { nativeTenantId: receipt.nativeTenantId } : {}),
    };
    if (original.executionEvidence !== instructionEvent(source).executionEvidence)
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_MISMATCH');
    const policyVersion = event.crs?.policyVersions.find(
      (version) => version.scopeType === 'project' && version.scopeId === source.projectId,
    )?.version;
    return {
      actionId,
      source,
      input,
      event,
      policyVersion,
      identity: {
        tenantId: receipt.tenantId,
        nativeTenantId: receipt.nativeTenantId,
        generationTenantId: receipt.generationTenantId,
        userId: receipt.userId,
        conversationId: receipt.conversationId,
        assistantMessageId: receipt.assistantMessageId,
        runEpoch: receipt.runEpoch,
        toolCallId: receipt.toolCallId,
        toolName: receipt.toolName,
        agentId: event.actorId,
      },
      assessment: event.crs,
      directUserAuthorization,
      ...(metadata.value.photoEvidence ? { photoEvidence: metadata.value.photoEvidence } : {}),
    };
  }

  async recordDecision(receipt: ActionApprovalReceipt, tenantId: string): Promise<void> {
    const plan = await this.loadApprovalAction(receipt, tenantId);
    const approval = actionEvent({
      source: plan.source,
      actionId: plan.actionId,
      attempt: 1,
      eventType: 'approval_recorded',
      actor: 'human',
      actorId: receipt.userId,
      status: receipt.decision === 'reject' ? 'blocked' : 'planned',
      createdAt: receipt.recordedAt,
      toolName: receipt.toolName,
      crs: asSnapshot(plan.assessment),
      approvalStatus: receipt.decision === 'reject' ? 'rejected' : 'approved',
      contentOrigin:
        receipt.decision === 'edit' && receipt.humanEditedText
          ? 'human_edited_ai_draft'
          : 'ai_draft',
      content: typeof plan.input.text === 'string' ? plan.input.text : JSON.stringify(plan.input),
      executionEvidence: JSON.stringify({
        nativeApprovalId: receipt.actionId,
        claimReference: receipt.claimReference,
        toolCallId: receipt.toolCallId,
        argumentsDigest: receipt.argumentsDigest,
        proposedArgumentsDigest: receipt.proposedArgumentsDigest,
        humanDecision: receipt.decision,
      }),
    });
    await this.dependencies.outbox.enqueueEvents({ ...scope(plan.source), events: [approval] });
    if (receipt.decision === 'reject') {
      const terminal = this.terminal(
        plan,
        'cancelled',
        receipt.recordedAt,
        'Human rejected the exact tool proposal',
        'rejected',
      );
      await this.dependencies.outbox.settleAction({
        ...scope(plan.source),
        terminal,
        report: actionReportEvent(terminal, plan.source, receipt.recordedAt),
      });
    }
  }

  terminal(
    plan: WhatsAppPreparedAction,
    outcome: 'completed' | 'failed' | 'blocked' | 'cancelled' | 'unconfirmed',
    occurredAt: string,
    evidence: string,
    approvalStatus: ActionLogItem['approvalStatus'],
  ): ActionLogItem {
    const eventTypes = {
      completed: 'action_completed',
      failed: 'action_failed',
      blocked: 'action_blocked',
      cancelled: 'action_cancelled',
      unconfirmed: 'action_unconfirmed',
    } as const;
    return actionEvent({
      source: plan.source,
      actionId: plan.actionId,
      attempt: 1,
      eventType: eventTypes[outcome],
      actor: 'ai',
      actorId: plan.identity.agentId,
      status: outcome,
      createdAt: occurredAt,
      toolName: plan.identity.toolName,
      crs: asSnapshot(plan.assessment),
      approvalStatus,
      executionEvidence: workSessionExecutionEvidence(evidence, plan.workSessionBinding),
      relatedObject: plan.event.relatedObject,
      reportingStatus: 'pending',
    });
  }

  async recordTerminal(
    plan: WhatsAppPreparedAction,
    outcome: 'completed' | 'failed' | 'blocked' | 'cancelled' | 'unconfirmed',
    evidence: string,
    approvalStatus: ActionLogItem['approvalStatus'],
  ): Promise<ActionLogItem> {
    let terminal = this.terminal(plan, outcome, this.dependencies.now(), evidence, approvalStatus);
    const prior = await this.dependencies.outbox.get({
      ...scope(plan.source),
      eventId: terminal.eventId,
    });
    if (prior) {
      const candidate = actionLogItemSchema.parse({ ...terminal, createdAt: prior.createdAt });
      if (!sameEvent(prior, candidate))
        throw new FoundationError('WHATSAPP_ACTION_OUTCOME_CONFLICT');
      terminal = prior;
    }
    return this.dependencies.outbox.settleAction({
      ...scope(plan.source),
      terminal,
      report: actionReportEvent(terminal, plan.source, terminal.createdAt),
      preserveStarted: plan.identity.toolName === 'leaf_company_whatsapp_send',
    });
  }

  async readWorkSessionEvidence(
    identity: WhatsAppExecutionIdentity,
    actionId: string | undefined,
    binding: WhatsAppWorkSessionBinding,
  ): ReturnType<typeof readWhatsAppWorkSessionEvidence> {
    return readWhatsAppWorkSessionEvidence({
      outbox: this.dependencies.outbox,
      identity,
      actionId,
      binding,
    });
  }

  async resolveWorkSessionEvidenceRef(
    identity: WhatsAppExecutionIdentity,
    actionId: string,
    binding: WhatsAppWorkSessionBinding,
    reference: string,
  ): ReturnType<typeof resolveWhatsAppWorkSessionEvidenceRef> {
    return resolveWhatsAppWorkSessionEvidenceRef({
      outbox: this.dependencies.outbox,
      identity,
      actionId,
      binding,
      reference,
    });
  }

  async resolveWorkSessionCapabilityEvidence(
    input: Parameters<CapabilityWorkExecutionAuthority['resolveOutcome']>[0] & {
      kind: 'outcome' | 'raw';
    },
  ): ReturnType<typeof resolveWhatsAppWorkSessionCapabilityEvidence> {
    return resolveWhatsAppWorkSessionCapabilityEvidence({
      outbox: this.dependencies.outbox,
      ...input,
    });
  }

  async recordPrePlanTerminal(
    identity: WhatsAppExecutionIdentity,
    source: ActionInstructionSource,
    input: Record<string, unknown>,
    outcome: 'failed' | 'cancelled',
    evidence: string,
  ): Promise<ActionLogItem> {
    if (
      identity.tenantId !== source.tenantId ||
      identity.nativeTenantId !== source.nativeTenantId ||
      identity.userId !== source.userId ||
      identity.conversationId !== source.conversationId ||
      !identity.agentId.trim()
    )
      throw new FoundationError('WHATSAPP_ACTION_SOURCE_MISMATCH');
    const createdAt = this.dependencies.now();
    const terminal = actionEvent({
      source,
      actionId: whatsAppActionId(identity),
      attempt: 1,
      eventType: outcome === 'cancelled' ? 'action_cancelled' : 'action_failed',
      actor: 'ai',
      actorId: identity.agentId,
      status: outcome,
      createdAt,
      toolName: identity.toolName,
      content: JSON.stringify(input),
      executionEvidence: evidence,
      relatedObject: {
        type: 'agent_run',
        id: `${identity.assistantMessageId}:${identity.runEpoch}`,
      },
      reportingStatus: 'pending',
    });
    await this.dependencies.outbox.enqueueEvents({
      ...scope(source),
      events: [instructionEvent(source)],
    });
    return this.dependencies.outbox.settleAction({
      ...scope(source),
      terminal,
      report: actionReportEvent(terminal, source, createdAt),
      preserveStarted: true,
    });
  }

  async stopAction(
    plan: WhatsAppPreparedAction,
    reason: string,
    outcome: 'cancelled' | 'blocked' = 'cancelled',
  ): Promise<void> {
    const timestamp = this.dependencies.now();
    const decisions = await Promise.all(
      ['approved', 'rejected'].map((status) =>
        this.dependencies.outbox.get({
          ...scope(plan.source),
          eventId: actionEventId([
            plan.source.tenantId,
            plan.source.userId,
            plan.actionId,
            '1',
            'approval_recorded',
            status,
          ]),
        }),
      ),
    );
    const approvalStatus =
      decisions.find((event) => event?.eventType === 'approval_recorded')?.approvalStatus ??
      plan.event.approvalStatus;
    const terminal = this.terminal(plan, outcome, timestamp, reason, approvalStatus);
    const started = this.terminal(
      plan,
      'unconfirmed',
      timestamp,
      'Generation ended while execution was in progress; no automatic resend',
      approvalStatus,
    );
    await this.dependencies.outbox.settleAction({
      ...scope(plan.source),
      terminal,
      report: actionReportEvent(terminal, plan.source, timestamp),
      whenStarted: {
        terminal: started,
        report: actionReportEvent(started, plan.source, timestamp),
      },
    });
  }
}
