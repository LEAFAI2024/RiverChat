import { z } from 'zod';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { OwnedNativeUserInstructionReader } from 'librechat-data-provider';
import type { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import type { PrivateEmailSendContent } from './sendApproval';
import type { PrivateEmailCrsAssessment } from './sendCrs';
import {
  hasConsumedActionApproval,
  resolveActionApprovalGeneration,
} from '../../actionGovernance/approval';
import { PrivateEmailSendInstructionInvalidError } from './sendPreflightError';
import { resolveActionTurn } from '../../actionGovernance/turn';

export type PrivateEmailSendInstruction = {
  instructionMessageId: string;
  assistantMessageId: string;
  runEpoch: number;
  nativeTenantId: string | null;
  directUserAuthorization: boolean;
};

export type PrivateEmailSendDispatchAuthorization = {
  kind: 'crs';
  instruction?: PrivateEmailSendInstruction;
  assessment: PrivateEmailCrsAssessment;
};

function isBackgroundGeneration(
  job: NonNullable<Awaited<ReturnType<GenerationJobManagerClass['getJob']>>>,
): boolean {
  const metadata = job.metadata;
  return (
    metadata.scheduleId != null ||
    metadata.agentEventDeliveryKey != null ||
    metadata.agentEventInvocationKey != null ||
    metadata.agentEventDetachedActionProducerRequired === true
  );
}

function matchesGeneration(
  job: Awaited<ReturnType<GenerationJobManagerClass['getJob']>>,
  content: PrivateEmailSendContent,
  assistantMessageId: string,
  runEpoch: number,
  userId: string,
): job is NonNullable<Awaited<ReturnType<GenerationJobManagerClass['getJob']>>> {
  return Boolean(
    job &&
      job.streamId === content.conversationId &&
      job.createdAt === runEpoch &&
      job.metadata.conversationId === content.conversationId &&
      job.metadata.userId === userId &&
      job.metadata.tenantId === content.tenantId &&
      job.metadata.responseMessageId === assistantMessageId &&
      !job.abortController.signal.aborted &&
      ['running', 'requires_action'].includes(job.status),
  );
}

/** Rechecks the exact direct user turn before provider dispatch or grant redemption. */
export function createPrivateEmailDirectInstructionVerifier(options: {
  userId: string;
  nativeTenantId?: string;
  sources: OwnedNativeUserInstructionReader;
  generation: Pick<GenerationJobManagerClass, 'getJob'>;
}): (
  content: PrivateEmailSendContent,
  instruction: PrivateEmailSendInstruction,
) => Promise<boolean> {
  return async (content, instruction) => {
    if (
      !instruction.directUserAuthorization ||
      instruction.nativeTenantId !== (options.nativeTenantId ?? null) ||
      content.userId !== options.userId
    )
      return false;
    const job = await options.generation.getJob(content.conversationId);
    if (
      !matchesGeneration(
        job,
        content,
        instruction.assistantMessageId,
        instruction.runEpoch,
        options.userId,
      ) ||
      isBackgroundGeneration(job)
    )
      return false;
    const source = await options.sources.resolveOwnedNativeUserInstruction({
      nativeTenantId: options.nativeTenantId,
      userId: options.userId,
      conversationId: content.conversationId,
      instructionMessageId: instruction.instructionMessageId,
    });
    return Boolean(
      source.ok &&
        source.instruction.messageId === instruction.instructionMessageId &&
        (source.nativeScope.kind === 'unscoped'
          ? options.nativeTenantId === undefined && source.nativeScope.tenantId === null
          : source.nativeScope.tenantId === options.nativeTenantId),
    );
  };
}

/** Resolves the exact persisted human instruction bound to this authenticated response. */
export function createPrivateEmailSendInstructionResolver(options: {
  response: object;
  userId: string;
  nativeTenantId?: string;
  sources: OwnedNativeUserInstructionReader;
  generation: Pick<GenerationJobManagerClass, 'getJob'>;
}): (
  invocation: unknown,
  content: PrivateEmailSendContent,
) => Promise<PrivateEmailSendInstruction> {
  return async (invocation, content) => {
    const data = z
      .object({
        configurable: z.object({
          [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: z.string().max(1024),
        }),
      })
      .safeParse(invocation);
    if (!data.success || content.userId !== options.userId)
      throw new PrivateEmailSendInstructionInvalidError('invocation_or_user_mismatch');
    let scope: unknown;
    try {
      scope = JSON.parse(data.data.configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]);
    } catch {
      throw new PrivateEmailSendInstructionInvalidError('execution_scope_malformed');
    }
    const execution = z
      .tuple([z.string().min(1), z.number().int().positive().safe()])
      .safeParse(scope);
    if (!execution.success)
      throw new PrivateEmailSendInstructionInvalidError('execution_scope_invalid');
    const [assistantMessageId, runEpoch] = execution.data;
    const turn = resolveActionTurn(options.response, options.userId);
    let instructionMessageId: string;
    let directUserAuthorization = false;
    if (turn.ok) {
      if (
        turn.value.assistantMessageId !== assistantMessageId ||
        turn.value.conversationId !== content.conversationId
      )
        throw new PrivateEmailSendInstructionInvalidError('action_turn_identity_mismatch');
      const saved = await turn.value.waitForPersistence();
      if (!saved.ok)
        throw new PrivateEmailSendInstructionInvalidError('action_turn_persistence_failed');
      instructionMessageId = saved.value.instructionMessageId;
      const job = await options.generation.getJob(content.conversationId);
      if (!matchesGeneration(job, content, assistantMessageId, runEpoch, options.userId))
        throw new PrivateEmailSendInstructionInvalidError('generation_mismatch');
      directUserAuthorization = !isBackgroundGeneration(job);
    } else {
      if (turn.error.code !== 'ACTION_TURN_REQUIRED')
        throw new PrivateEmailSendInstructionInvalidError('action_turn_invalid');
      if (!hasConsumedActionApproval(options.response, options.userId))
        throw new PrivateEmailSendInstructionInvalidError('action_turn_missing');
      const approval = resolveActionApprovalGeneration(options.response, options.userId);
      const job = await options.generation.getJob(content.conversationId);
      const originalInstruction = job?.metadata.userMessage?.messageId;
      if (
        approval.assistantMessageId !== assistantMessageId ||
        approval.runEpoch !== runEpoch ||
        job?.streamId !== content.conversationId ||
        job.status !== 'running' ||
        job.abortController.signal.aborted ||
        job.createdAt !== runEpoch ||
        job.metadata.conversationId !== content.conversationId ||
        job.metadata.userId !== options.userId ||
        job.metadata.tenantId !== content.tenantId ||
        job.metadata.responseMessageId !== assistantMessageId ||
        !originalInstruction
      )
        throw new PrivateEmailSendInstructionInvalidError('approval_resume_mismatch');
      instructionMessageId = originalInstruction;
    }
    const source = await options.sources.resolveOwnedNativeUserInstruction({
      nativeTenantId: options.nativeTenantId,
      userId: options.userId,
      conversationId: content.conversationId,
      instructionMessageId,
    });
    if (
      !source.ok ||
      source.instruction.messageId !== instructionMessageId ||
      (source.nativeScope.kind === 'unscoped'
        ? options.nativeTenantId !== undefined || source.nativeScope.tenantId !== null
        : source.nativeScope.tenantId !== options.nativeTenantId)
    )
      throw new PrivateEmailSendInstructionInvalidError('owned_instruction_readback_failed');
    return {
      instructionMessageId,
      assistantMessageId,
      runEpoch,
      nativeTenantId: options.nativeTenantId ?? null,
      directUserAuthorization,
    };
  };
}
