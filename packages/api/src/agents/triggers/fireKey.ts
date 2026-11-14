import { createHash } from 'node:crypto';

export const AGENT_TRIGGER_ENVELOPE_VERSION = 1 as const;
export const AGENT_TRIGGER_IDEMPOTENCY_PREFIX = 'trigger_';

/** Computes a fire-delivery key from its durable identity without reconstructing message input. */
export function getAgentTriggerFireIdempotencyKey(input: {
  tenantId?: string;
  userId: string;
  sourceType: string;
  sourceId: string;
  eventType: string;
  eventId: string;
  deliveryId: string;
  agentId: string;
}): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        AGENT_TRIGGER_ENVELOPE_VERSION,
        input.tenantId ?? '',
        input.userId,
        input.sourceType,
        input.sourceId,
        input.eventType,
        input.eventId,
        input.deliveryId,
        'fire',
        input.agentId,
        '',
        '',
        '',
        '',
      ]),
    )
    .digest('hex');
  return `${AGENT_TRIGGER_IDEMPOTENCY_PREFIX}${digest}`;
}
