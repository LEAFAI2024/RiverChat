import type { Model } from 'mongoose';
import type { IAgentTriggerDeliveryDocument } from '~/types/triggerDelivery';

/** All selector fields must come from an independently verified durable inbox binding. */
export interface SocialFireResultSelector {
  tenantId: string;
  userId: string;
  deliveryKey: string;
  deliveryId: string;
  sourceId: string;
  messageId: string;
  agentId: string;
}

export interface SocialFireResult {
  status: 'started' | 'resumed' | 'replaced';
  conversationId: string;
  streamId: string;
  generationCreatedAt?: number;
}

/** Reads only a matching, completed Social delivery; this does not authorize Hub access. */
export function createSocialFireResultReader(
  mongoose: typeof import('mongoose'),
  Delivery: () => Model<IAgentTriggerDeliveryDocument>,
) {
  return async function getSocialFireResult(
    input: SocialFireResultSelector,
  ): Promise<SocialFireResult | null> {
    const valid = (value: string) =>
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 1024 &&
      value.trim() === value;
    if (
      !input ||
      ![
        input.tenantId,
        input.userId,
        input.deliveryKey,
        input.deliveryId,
        input.sourceId,
        input.messageId,
        input.agentId,
      ].every(valid) ||
      !mongoose.isValidObjectId(input.userId)
    )
      return null;
    const row = await Delivery()
      .findOne({
        deliveryKey: input.deliveryKey,
        tenantId: input.tenantId,
        user: input.userId,
        status: 'succeeded',
        'envelope.mode': 'fire',
        'envelope.deliveryId': input.deliveryId,
        'envelope.principal.tenantId': input.tenantId,
        'envelope.principal.userId': input.userId,
        'envelope.event.id': input.messageId,
        'envelope.event.type': 'messenger_hub.message',
        'envelope.event.source.type': 'messenger_hub',
        'envelope.event.source.id': input.sourceId,
        'envelope.target.agentId': input.agentId,
      })
      .select('result')
      .lean<{ result?: unknown }>();
    const value = row?.result;
    if (!value || typeof value !== 'object') return null;
    const result = value as Record<string, unknown>;
    if (
      result.mode !== 'fire' ||
      typeof result.status !== 'string' ||
      !['started', 'resumed', 'replaced'].includes(result.status) ||
      typeof result.conversationId !== 'string' ||
      !valid(result.conversationId) ||
      typeof result.streamId !== 'string' ||
      !valid(result.streamId) ||
      (result.generationCreatedAt !== undefined &&
        (typeof result.generationCreatedAt !== 'number' ||
          !Number.isSafeInteger(result.generationCreatedAt) ||
          result.generationCreatedAt < 0))
    )
      return null;
    return {
      status: result.status as SocialFireResult['status'],
      conversationId: result.conversationId,
      streamId: result.streamId,
      ...(typeof result.generationCreatedAt === 'number' && {
        generationCreatedAt: result.generationCreatedAt,
      }),
    };
  };
}
