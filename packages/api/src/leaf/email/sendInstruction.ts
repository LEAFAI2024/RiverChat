import { z } from 'zod';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { OwnedNativeUserInstructionReader } from 'librechat-data-provider';
import type { PrivateEmailSendContent } from './sendApproval';
import { resolveActionTurn } from '../../actionGovernance/turn';

/** Resolves the exact persisted human instruction bound to this authenticated response. */
export function createPrivateEmailSendInstructionResolver(options: {
  response: object;
  userId: string;
  nativeTenantId?: string;
  sources: OwnedNativeUserInstructionReader;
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
    const turn = resolveActionTurn(options.response, options.userId);
    if (
      !execution.success ||
      !turn.ok ||
      turn.value.assistantMessageId !== execution.data[0] ||
      turn.value.conversationId !== content.conversationId
    )
      throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
    const saved = await turn.value.waitForPersistence();
    if (!saved.ok) throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
    const source = await options.sources.resolveOwnedNativeUserInstruction({
      nativeTenantId: options.nativeTenantId,
      userId: options.userId,
      conversationId: saved.value.conversationId,
      instructionMessageId: saved.value.instructionMessageId,
    });
    if (
      !source.ok ||
      source.instruction.messageId !== saved.value.instructionMessageId ||
      (source.nativeScope.kind === 'unscoped'
        ? options.nativeTenantId !== undefined || source.nativeScope.tenantId !== null
        : source.nativeScope.tenantId !== options.nativeTenantId)
    )
      throw new Error('EMAIL_SEND_INSTRUCTION_INVALID');
    return saved.value.instructionMessageId;
  };
}
