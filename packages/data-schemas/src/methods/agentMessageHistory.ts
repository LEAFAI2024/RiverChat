import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { Model } from 'mongoose';
import type { IMessage, AgentMessageHistoryEntry } from '~/types/message';
import { createAgentConversationDeletionMethods } from './agentConversationDeletion';
import { currentTenantScope } from '~/tenant/policy';

const id = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value.trim() === value);
export type AgentMessageHistoryScope = {
  ownerUserId: string;
  tenantId?: string;
  conversationId: string;
  responseMessageId: string;
  parentMessageId: string;
  senderAgentId: string;
};
const scopeSchema: z.ZodType<AgentMessageHistoryScope> = z.object({
  ownerUserId: id,
  tenantId: id.optional(),
  conversationId: z.string().uuid(),
  responseMessageId: id,
  parentMessageId: id,
  senderAgentId: id,
});
export type AgentMessageHistoryPayload = {
  toolCallId: string;
  clientMsgID: string;
  recipientAgentId: string;
  recipient: string;
  message: string;
};
export type AgentMessageHistoryPrepareInput = AgentMessageHistoryScope & AgentMessageHistoryPayload;
const receiptSchema = z
  .object({
    status: z.enum(['accepted', 'not_sent', 'unknown']),
    code: z
      .enum([
        'TOOL_CALL_ID_REQUIRED',
        'INVALID_MESSAGE_FORMAT',
        'PREVIOUS_SEND_UNCONFIRMED',
        'SEND_IN_PROGRESS',
        'RECEIPT_UNCONFIRMED',
        'SEND_OUTCOME_UNCONFIRMED',
        'SOCIAL_AGENT_DM_UNAUTHORIZED',
        'SOCIAL_AGENT_DM_PRECHECK_FAILED',
        'SOCIAL_AGENT_DM_FENCE_UNAVAILABLE',
        'PRECHECK_FAILED',
      ])
      .optional(),
  })
  .strict();
type ToolPart = {
  type: 'tool_call';
  tool_call: {
    id: string;
    name: 'send_agent_message';
    args: string;
    output?: string;
    runStepStatus?: string;
  };
};
type HistoryRow = Pick<IMessage, 'content' | 'agentMessageHistory'> & { __v?: number };
const partSchema = z
  .object({
    type: z.literal('tool_call'),
    tool_call: z
      .object({
        id,
        name: z.literal('send_agent_message'),
        args: z.string(),
        output: z.string().optional(),
        runStepStatus: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

function canonicalArgs(value: string): string {
  const parsed = z
    .object({ recipient: z.string().trim().min(1), message: z.string().min(1) })
    .strict()
    .parse(JSON.parse(value));
  return JSON.stringify({ recipient: parsed.recipient, message: parsed.message });
}

function exactPart(content: unknown[], toolCallId: string): ToolPart | undefined {
  const matches = content.flatMap((part) => {
    const identity = z
      .object({
        type: z.literal('tool_call'),
        tool_call: z.object({ id: z.string() }).passthrough(),
      })
      .passthrough()
      .safeParse(part);
    if (!identity.success || identity.data.tool_call.id !== toolCallId) return [];
    const parsed = partSchema.safeParse(part);
    if (!parsed.success) throw new Error('AGENT_MESSAGE_HISTORY_COLLISION');
    return [parsed.data];
  });
  if (matches.length > 1) throw new Error('AGENT_MESSAGE_HISTORY_COLLISION');
  return matches[0];
}

/** Canonical prepared parts win over stale terminal snapshots; unrelated parts retain their order. */
export function mergeAgentMessageHistory(
  current: { content?: unknown[]; agentMessageHistory?: AgentMessageHistoryEntry[] },
  incoming: unknown[],
): unknown[] {
  let merged = [...incoming];
  for (const entry of current.agentMessageHistory ?? []) {
    const canonical = exactPart(current.content ?? [], entry.toolCallId);
    if (!canonical) throw new Error('AGENT_MESSAGE_HISTORY_PART_MISSING');
    const proposed = exactPart(merged, entry.toolCallId);
    if (
      proposed &&
      canonicalArgs(proposed.tool_call.args) !== canonicalArgs(canonical.tool_call.args)
    )
      throw new Error('AGENT_MESSAGE_HISTORY_COLLISION');
    let replaced = false;
    merged = merged.map((part) => {
      const parsed = partSchema.safeParse(part);
      if (!parsed.success || parsed.data.tool_call.id !== entry.toolCallId) return part;
      replaced = true;
      return {
        ...parsed.data,
        tool_call: {
          ...parsed.data.tool_call,
          ...canonical.tool_call,
          output: canonical.tool_call.output,
        },
      };
    });
    if (!replaced) merged.push(canonical);
  }
  return merged;
}

/** Existing response rows only. The generation lifecycle owns creation and deletion drain. */
export function createAgentMessageHistoryMethods(mongoose: typeof import('mongoose')) {
  const deletion = createAgentConversationDeletionMethods(mongoose);
  function identity(raw: AgentMessageHistoryScope) {
    const scope = scopeSchema.parse(raw);
    const tenant = currentTenantScope('native');
    if (
      (tenant.kind === 'scoped' && tenant.tenantId !== scope.tenantId) ||
      ((tenant.kind === 'absent' || tenant.kind === 'unscoped') && scope.tenantId !== undefined)
    )
      throw new Error('AGENT_MESSAGE_HISTORY_SCOPE_MISMATCH');
    return {
      user: scope.ownerUserId,
      conversationId: scope.conversationId,
      messageId: scope.responseMessageId,
      parentMessageId: scope.parentMessageId,
      isCreatedByUser: false,
      isUserSubmitted: false,
      ...(scope.tenantId == null ? { tenantId: { $exists: false } } : { tenantId: scope.tenantId }),
    };
  }
  const model = (): Model<IMessage> => mongoose.models.Message as Model<IMessage>;
  async function read(scope: AgentMessageHistoryScope) {
    const markerScope = currentTenantScope();
    if (
      await deletion.isAgentConversationDeletionPending({
        ownerUserId: scope.ownerUserId,
        conversationId: scope.conversationId,
        tenantId: markerScope.kind === 'scoped' ? markerScope.tenantId : undefined,
      })
    )
      return null;
    const conversation = await mongoose.models.Conversation.exists({
      user: scope.ownerUserId,
      conversationId: scope.conversationId,
      agent_id: scope.senderAgentId,
      ...(scope.tenantId == null ? { tenantId: { $exists: false } } : { tenantId: scope.tenantId }),
    });
    if (!conversation) return null;
    const row = await model()
      .findOne(identity(scope))
      .select('+agentMessageHistory')
      .lean<HistoryRow | null>();
    if (row?.agentMessageHistory?.some((entry) => entry.senderAgentId !== scope.senderAgentId))
      return null;
    return row;
  }
  return {
    /** Only a host holding verified terminal/drain evidence may call this method. */
    async finalizeAgentMessageHistory(
      input: AgentMessageHistoryScope,
    ): Promise<{ status: 'finalized' } | { status: 'unavailable' }> {
      const scope = scopeSchema.parse(input);
      for (let attempt = 0; attempt < 8; attempt++) {
        const row = await read(scope);
        if (!row) return { status: 'unavailable' };
        const entries = row.agentMessageHistory ?? [];
        const pending = entries.filter((entry) => entry.state === 'prepared');
        if (!pending.length) return { status: 'finalized' };
        const content = [...(row.content ?? [])];
        for (const entry of pending) {
          const part = exactPart(content, entry.toolCallId);
          if (!part) throw new Error('AGENT_MESSAGE_HISTORY_PART_MISSING');
        }
        const next = content.map((part) => {
          const parsed = partSchema.safeParse(part);
          if (
            !parsed.success ||
            !pending.some((entry) => entry.toolCallId === parsed.data.tool_call.id)
          )
            return part;
          return {
            ...parsed.data,
            tool_call: {
              ...parsed.data.tool_call,
              output: JSON.stringify({ status: 'unknown', code: 'SEND_OUTCOME_UNCONFIRMED' }),
              runStepStatus: 'completed',
            },
          };
        });
        const changed = await model().updateOne(
          { ...identity(scope), __v: row.__v ?? null },
          {
            $set: {
              content: next,
              agentMessageHistory: entries.map((entry) =>
                entry.state === 'prepared' ? { ...entry, state: 'unknown' } : entry,
              ),
            },
            $inc: { __v: 1 },
          },
          { writeConcern: { w: 'majority', j: true } },
        );
        if (changed.matchedCount === 1) return { status: 'finalized' };
      }
      throw new Error('AGENT_MESSAGE_HISTORY_CONTENTION');
    },
    async prepareAgentMessageHistory(
      input: AgentMessageHistoryPrepareInput,
    ): Promise<
      { status: 'prepared' } | { status: 'existing'; output?: string } | { status: 'unavailable' }
    > {
      const scope = scopeSchema.parse(input);
      id.parse(input.toolCallId);
      id.parse(input.clientMsgID);
      id.parse(input.recipientAgentId);
      id.parse(input.recipient);
      if (!input.message.trim() || Buffer.byteLength(input.message, 'utf8') > 4096)
        throw new Error('AGENT_MESSAGE_HISTORY_INVALID_PAYLOAD');
      const args = JSON.stringify({ recipient: input.recipient, message: input.message });
      const payloadHash = createHash('sha256')
        .update(
          JSON.stringify([
            scope,
            input.toolCallId,
            input.clientMsgID,
            input.recipientAgentId,
            args,
          ]),
        )
        .digest('hex');
      for (let attempt = 0; attempt < 8; attempt++) {
        const row = await read(scope);
        if (!row) return { status: 'unavailable' };
        const entries = row.agentMessageHistory ?? [];
        const existing = entries.find((entry) => entry.toolCallId === input.toolCallId);
        if (existing) {
          if (existing.payloadHash !== payloadHash)
            throw new Error('AGENT_MESSAGE_HISTORY_COLLISION');
          return {
            status: 'existing',
            output: exactPart(row.content ?? [], input.toolCallId)?.tool_call.output,
          };
        }
        const content = row.content ?? [];
        const found = exactPart(content, input.toolCallId);
        if (found && canonicalArgs(found.tool_call.args) !== args)
          throw new Error('AGENT_MESSAGE_HISTORY_COLLISION');
        const canonical: ToolPart = {
          type: 'tool_call',
          tool_call: {
            id: input.toolCallId,
            name: 'send_agent_message',
            args,
            output: JSON.stringify({ status: 'unknown', code: 'SEND_OUTCOME_UNCONFIRMED' }),
            runStepStatus: 'running',
          },
        };
        // Parsed objects are new values; select by verified identity rather than object reference.
        const preparedContent = found
          ? content.map((part) => {
              const parsed = partSchema.safeParse(part);
              return parsed.success && parsed.data.tool_call.id === input.toolCallId
                ? canonical
                : part;
            })
          : [...content, canonical];
        const entry: AgentMessageHistoryEntry = {
          toolCallId: input.toolCallId,
          clientMsgID: input.clientMsgID,
          payloadHash,
          senderAgentId: scope.senderAgentId,
          recipientAgentId: input.recipientAgentId,
          state: 'prepared',
        };
        const changed = await model().updateOne(
          { ...identity(scope), __v: row.__v ?? null },
          {
            $set: { content: preparedContent, agentMessageHistory: [...entries, entry] },
            $inc: { __v: 1 },
          },
          { writeConcern: { w: 'majority', j: true } },
        );
        if (changed.matchedCount === 1) return { status: 'prepared' };
      }
      throw new Error('AGENT_MESSAGE_HISTORY_CONTENTION');
    },
    async settleAgentMessageHistory(
      input: AgentMessageHistoryScope & {
        toolCallId: string;
        clientMsgID: string;
        output: string;
      },
    ): Promise<{ status: 'settled' } | { status: 'unavailable' }> {
      const scope = scopeSchema.parse(input);
      const receipt = receiptSchema.parse(JSON.parse(input.output));
      const output = JSON.stringify(receipt);
      for (let attempt = 0; attempt < 8; attempt++) {
        const row = await read(scope);
        if (!row) return { status: 'unavailable' };
        const entries = row.agentMessageHistory ?? [];
        const entry = entries.find((item) => item.toolCallId === input.toolCallId);
        const part = exactPart(row.content ?? [], input.toolCallId);
        if (!entry || entry.clientMsgID !== input.clientMsgID || !part)
          throw new Error('AGENT_MESSAGE_HISTORY_COLLISION');
        if (
          entry.state !== 'prepared' &&
          !(entry.state === 'unknown' && receipt.status === 'accepted')
        ) {
          if (part.tool_call.output !== output)
            throw new Error('AGENT_MESSAGE_HISTORY_SETTLE_CONFLICT');
          return { status: 'settled' };
        }
        const content = (row.content ?? []).map((item) => {
          const parsed = partSchema.safeParse(item);
          return parsed.success && parsed.data.tool_call.id === input.toolCallId
            ? {
                ...parsed.data,
                tool_call: { ...parsed.data.tool_call, output, runStepStatus: 'completed' },
              }
            : item;
        });
        const changed = await model().updateOne(
          { ...identity(scope), __v: row.__v ?? null },
          {
            $set: {
              content,
              agentMessageHistory: entries.map((item) =>
                item === entry ? { ...item, state: receipt.status } : item,
              ),
            },
            $inc: { __v: 1 },
          },
          { writeConcern: { w: 'majority', j: true } },
        );
        if (changed.matchedCount === 1) return { status: 'settled' };
      }
      throw new Error('AGENT_MESSAGE_HISTORY_CONTENTION');
    },
  };
}
export type AgentMessageHistoryMethods = ReturnType<typeof createAgentMessageHistoryMethods>;
