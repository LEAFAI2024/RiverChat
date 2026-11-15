import { z } from 'zod';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { OwnedNativeUserInstructionReader } from 'librechat-data-provider';
import type { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import type { PrivateEmailSendContent } from './sendApproval';
import {
  hasConsumedActionApproval,
  resolveActionApprovalGeneration,
} from '../../actionGovernance/approval';
import { resolveActionTurn } from '../../actionGovernance/turn';

/** Resolves the exact persisted human instruction bound to this authenticated response. */
export function createPrivateEmailSendInstructionResolver(options: {
  response: object;
  userId: string;
  nativeTenantId?: string;
  sources: OwnedNativeUserInstructionReader;
  generation?: Pick<GenerationJobManagerClass, 'getJob'>;
}): (invocation: unknown, content: PrivateEmailSendContent) => Promise<string> {
  return async (invocation, content) => {
    const data = z
      .object({
        configurable: z.object({
          [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: z.string().max(1024),
        }),
      })
      .safeParse(invocation);
    if (!data.success || content.userId !== options.userId)
      throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
    let scope: unknown;
    try {
      scope = JSON.parse(data.data.configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]);
    } catch {
      throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
    }
    const execution = z
      .tuple([z.string().min(1), z.number().int().positive().safe()])
      .safeParse(scope);
    if (!execution.success) throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
    const [assistantMessageId, runEpoch] = execution.data;
    const turn = resolveActionTurn(options.response, options.userId);
    let instructionMessageId: string;
    if (turn.ok) {
      if (
        turn.value.assistantMessageId !== assistantMessageId ||
        turn.value.conversationId !== content.conversationId
      )
        throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
      const saved = await turn.value.waitForPersistence();
      if (!saved.ok) throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
      instructionMessageId = saved.value.instructionMessageId;
    } else {
      if (
        turn.error.code !== 'ACTION_TURN_REQUIRED' ||
        !hasConsumedActionApproval(options.response, options.userId)
      )
        throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
      const approval = resolveActionApprovalGeneration(options.response, options.userId);
      const job = await options.generation?.getJob(content.conversationId);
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
        throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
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
      throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
    return instructionMessageId;
  };
}
