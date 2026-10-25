import { z } from 'zod';
import type { ActionLogItem } from 'librechat-data-provider';
import type { WhatsAppActionGenerationPort } from './whatsapp';
import type { WhatsAppExecutionIdentity } from './execution';
import { FoundationError } from '../leaf/foundation/types';
import { whatsappActionToolNames } from './approval';

export const actionPlanMetadata = z
  .object({
    responseMessageId: z.string().min(1),
    runEpoch: z.number().int().positive().safe(),
    toolCallId: z.string().min(1),
    agentId: z.string().min(1),
    nativeTenantId: z.string().min(1).nullable(),
  })
  .strict();

/** SQL plans survive the PG→native-marker crash window. Recovery owns no provider-send port. */
export async function recoverWhatsAppActionPlans(options: {
  tenantId: string;
  plans: Array<{ id: string; userId: string; event: ActionLogItem }>;
  generation: WhatsAppActionGenerationPort;
  settle: (
    identity: WhatsAppExecutionIdentity,
    reason: string,
    outcome: 'blocked' | 'cancelled',
  ) => Promise<void>;
}): Promise<void> {
  for (const row of options.plans) {
    const event = row.event;
    if (
      event.eventType !== 'action_planned' ||
      !event.conversationId ||
      !event.toolName ||
      !event.executionEvidence ||
      !whatsappActionToolNames.includes(event.toolName)
    )
      throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
    const metadata = actionPlanMetadata.parse(JSON.parse(event.executionEvidence));
    if (
      metadata.agentId !== event.actorId ||
      event.relatedObject?.type !== 'agent_run' ||
      event.relatedObject.id !== `${metadata.responseMessageId}:${metadata.runEpoch}`
    )
      throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
    const identity: WhatsAppExecutionIdentity = {
      tenantId: options.tenantId,
      nativeTenantId: metadata.nativeTenantId ?? undefined,
      userId: row.userId,
      conversationId: event.conversationId,
      assistantMessageId: metadata.responseMessageId,
      runEpoch: metadata.runEpoch,
      toolCallId: metadata.toolCallId,
      toolName: event.toolName,
      agentId: metadata.agentId,
    };
    const job = await options.generation.getJobStore().getJob(identity.conversationId);
    const exact =
      job &&
      job.streamId === identity.conversationId &&
      job.userId === identity.userId &&
      job.createdAt === identity.runEpoch &&
      job.tenantId === identity.nativeTenantId &&
      job.conversationId === identity.conversationId &&
      job.responseMessageId === identity.assistantMessageId;
    if (exact && ['running', 'requires_action'].includes(job.status)) continue;
    if (exact && !['complete', 'error', 'aborted'].includes(job.status))
      throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
    await options.settle(
      identity,
      exact
        ? `Generation ended: ${job.status}`
        : 'Generation is no longer retained; execution is not certified',
      exact && job.status === 'aborted' ? 'cancelled' : 'blocked',
    );
  }
}
