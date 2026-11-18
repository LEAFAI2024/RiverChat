import { z } from 'zod';
import type { ActionLogItem } from 'librechat-data-provider';
import type { WhatsAppActionGenerationPort } from './generation';
import type { WhatsAppExecutionIdentity } from './identity';
import { FoundationError } from '../leaf/foundation/types';
import { whatsappActionToolNames } from './approval';

export const actionPhotoEvidence = z
  .object({
    fileId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value === value.trim() && !value.includes('\0')),
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
    byteLength: z.number().int().positive().safe(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const actionPlanMetadata = z
  .object({
    responseMessageId: z.string().min(1),
    runEpoch: z.number().int().positive().safe(),
    toolCallId: z.string().min(1),
    agentId: z.string().min(1),
    nativeTenantId: z.string().min(1).nullable(),
    generationTenantId: z.string().min(1).nullable(),
    photoEvidence: actionPhotoEvidence.optional(),
    directUserAuthorization: z.boolean().optional(),
  })
  .strict();

const legacyActionPlanMetadata = actionPlanMetadata.omit({ generationTenantId: true });

/** Historical absence is not proof of an unscoped generation identity. */
export function readActionPlanMetadata(
  evidence: string,
):
  | { ok: true; value: z.infer<typeof actionPlanMetadata> }
  | { ok: false; error: { code: 'WHATSAPP_ACTION_PLAN_SCOPE_UNVERIFIED' } } {
  let raw: unknown;
  try {
    raw = JSON.parse(evidence);
  } catch {
    throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
  }
  const current = actionPlanMetadata.safeParse(raw);
  if (current.success) return { ok: true, value: current.data };
  if (legacyActionPlanMetadata.safeParse(raw).success)
    return { ok: false, error: { code: 'WHATSAPP_ACTION_PLAN_SCOPE_UNVERIFIED' } };
  throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
}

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
}): Promise<{ unverified: string[] }> {
  const unverified: string[] = [];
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
    const parsed = readActionPlanMetadata(event.executionEvidence);
    if (!parsed.ok) {
      unverified.push(row.id);
      continue;
    }
    const metadata = parsed.value;
    if (
      metadata.agentId !== event.actorId ||
      event.relatedObject?.type !== 'agent_run' ||
      event.relatedObject.id !== `${metadata.responseMessageId}:${metadata.runEpoch}`
    )
      throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
    const identity: WhatsAppExecutionIdentity = {
      tenantId: options.tenantId,
      nativeTenantId: metadata.nativeTenantId ?? undefined,
      generationTenantId: metadata.generationTenantId ?? undefined,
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
      job.tenantId === identity.generationTenantId &&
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
  return { unverified };
}
