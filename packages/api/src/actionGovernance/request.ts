import { createHash } from 'node:crypto';
import type { OwnedNativeUserInstructionReader } from 'librechat-data-provider';
import type {
  WhatsAppActionInput,
  WhatsAppActionOperation,
  WhatsAppActionPort,
} from '../leaf/whatsapp/action-tools';
import type { WhatsAppPreparedAction, WhatsAppExecutionIdentity } from './execution';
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
} from './approval';
import { whatsappActionInputs } from '../leaf/whatsapp/action-tools';
import { FoundationError } from '../leaf/foundation/types';
import { WhatsAppActionExecution } from './execution';
import { resolveActionTurn } from './turn';

export interface WhatsAppActionRequestDependencies {
  response: object;
  userId: string;
  tenantId: string;
  nativeTenantId?: string;
  /** Absent only for a genuinely unscoped verified request identity. */
  generationTenantId?: string;
  execution: WhatsAppActionExecution;
  sources: OwnedNativeUserInstructionReader;
  /** Renews the session, role permission and exact conversation Group on every call. */
  authorize: (operation: WhatsAppActionOperation, groupId: string) => Promise<AuthContext>;
  /** Persists the generation marker, checking the exact epoch and terminal state. */
  markRun: (identity: WhatsAppExecutionIdentity) => Promise<void>;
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
    assertReady: () => Promise<void>,
  ) => Promise<object>;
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
  const prepare = async (
    operation: WhatsAppActionOperation,
    input: WhatsAppActionInput,
    call: {
      toolCallId: string;
      toolName: string;
      agentId: string;
      assistantMessageId: string;
      runEpoch: number;
    },
    reviewing = false,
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
    const identity = {
      ...call,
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
    let source: ActionInstructionSource;
    const turn = resolveActionTurn(response, userId);
    if (turn.ok) {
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
    // Human confirmation authorizes this final draft. CRS determines review, not a veto after confirmation.
    const plan = approved ?? (await execution.prepare(identity, source, { ...input }));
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
      return {
        decision: plan.assessment?.decision === 'auto_execute' ? 'allow' : 'ask',
        reason: plan.assessment?.reasonCode,
        updatedInput: plan.input,
        allowedDecisions: ['approve', 'reject'],
      };
    },
  });
  return async (operation, input, invocation, maxResultChars) => {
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
    const assertReady = async () => {
      const current = await prepare(operation, input, invocation);
      if (current.actionId !== plan.actionId || current.policyVersion !== plan.policyVersion)
        throw new FoundationError('WHATSAPP_ACTION_REVIEW_CHANGED');
    };
    await assertReady();
    if (operation === 'send') {
      // Stable across resume, transport retry and audit retry; no new identifier after uncertainty.
      const hash = plan.actionId.slice(0, 32);
      const requestId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      const finalInput = whatsappActionInputs.send.parse(plan.input);
      const result = await options.send(
        finalInput,
        requestId,
        execution.sendAudit(plan, approval),
        async () => {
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
        },
      );
      return {
        ...result,
        finalText: finalInput.text,
        approvalStatus: approval,
        contentOrigin: plan.approval?.decision === 'edit' ? 'human_edited_ai_draft' : 'ai_draft',
        actionId: plan.actionId,
        reporting: 'queued_action_log',
        providerAcceptanceOnly: true,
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
      const data = await options.read(operation, input);
      result = { success: true, scope: 'assigned_company_line', operation, data };
      encoded = JSON.stringify(result);
      if (encoded.length > maxResultChars)
        throw new FoundationError('WHATSAPP_READ_RESULT_TOO_LARGE');
    } catch (error) {
      await execution.recordTerminal(
        plan,
        'failed',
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
    return { ...result, actionId: plan.actionId, reporting: 'queued_action_log' };
  };
}
