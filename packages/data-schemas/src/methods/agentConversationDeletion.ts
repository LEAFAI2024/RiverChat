import { z } from 'zod';
import { currentTenantScope } from '~/tenant/policy';

export const AGENT_CHECKPOINT_DELETION_COLLECTION = 'agent_checkpoint_deletions';

const identifier = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value.trim() === value);

/** Reads the durable deletion markers written before Agent conversation cleanup starts. */
export function createAgentConversationDeletionMethods(mongoose: typeof import('mongoose')) {
  return {
    async isAgentConversationDeletionPending(input: {
      ownerUserId: string;
      tenantId?: string;
      conversationId: string;
    }): Promise<boolean> {
      const ownerUserId = identifier.parse(input.ownerUserId);
      const conversationId = identifier.parse(input.conversationId);
      const tenantId = input.tenantId == null ? undefined : identifier.parse(input.tenantId);
      const scope = currentTenantScope();
      if (
        (scope.kind === 'scoped' && scope.tenantId !== tenantId) ||
        (scope.kind === 'unscoped' && tenantId !== undefined)
      ) {
        throw new Error('AGENT_CONVERSATION_DELETION_SCOPE_MISMATCH');
      }
      const db = mongoose.connection.db;
      if (!db || mongoose.connection.readyState !== 1) {
        throw new Error('AGENT_CONVERSATION_DELETION_STORE_UNAVAILABLE');
      }
      const filter = {
        userId: ownerUserId,
        threadId: conversationId,
        ...(tenantId === undefined
          ? { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] }
          : { tenantId }),
      };
      const rows = await db
        .collection(AGENT_CHECKPOINT_DELETION_COLLECTION)
        .find(filter, { projection: { _id: 1 }, readConcern: { level: 'majority' } })
        .limit(1)
        .toArray();
      return rows.length > 0;
    },
  };
}

export type AgentConversationDeletionMethods = ReturnType<
  typeof createAgentConversationDeletionMethods
>;
