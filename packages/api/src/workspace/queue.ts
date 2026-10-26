import { agentQueuedTurnReceiptSchema } from 'librechat-data-provider';
import type { AgentQueuedTurnHttpDeps } from '../agents/queuedTurnHttp';
import type { WorkspaceDependencies, WorkspaceStore } from './service';
import type { SteerRequestUser } from '../agents/steering/refs';
import { handleAgentQueuedTurnEnqueue } from '../agents/queuedTurnHttp';
import { decodeWorkspaceInstruction } from './instruction';
import { WorkspaceError } from './service';

function queueFailure(status: number, body: Record<string, unknown>): never {
  const code =
    typeof body.code === 'string' && /^[A-Z0-9_]{1,96}$/.test(body.code)
      ? body.code
      : 'WORKSPACE_QUEUE_FAILED';
  throw new WorkspaceError(code, status);
}

/** Reuses the existing durable turn and its original branch on an idempotent replay. */
export function createWorkspaceQueue(
  user: SteerRequestUser,
  deps: AgentQueuedTurnHttpDeps,
  readReceipt: (
    conversationId: string,
    clientRequestId: string,
  ) => ReturnType<WorkspaceStore['getWorkspaceDispatchReceipt']>,
  runQueueStorage: <T>(operation: () => Promise<T>) => Promise<T>,
) {
  // These methods carry exact native owner/tenant/conversation predicates. The queue
  // models use identity tenancy, so isolate only storage calls from identity stamping.
  // Authorization, conversation reads and principal checks retain the caller context.
  const queueDeps: AgentQueuedTurnHttpDeps = {
    ...deps,
    methods: {
      ...deps.methods,
      getAgentQueuedTurnByClientRequestId: (input) =>
        runQueueStorage(async () => await deps.methods.getAgentQueuedTurnByClientRequestId(input)),
      enqueueAgentQueuedTurn: (input) =>
        runQueueStorage(async () => await deps.methods.enqueueAgentQueuedTurn(input)),
      listActiveAgentQueuedTurns: (input) =>
        runQueueStorage(async () => await deps.methods.listActiveAgentQueuedTurns(input)),
    },
  };
  const enqueue: WorkspaceDependencies['enqueue'] = async (input) => {
    const { workspaceHandoff, ...turn } = input;
    const result = await handleAgentQueuedTurnEnqueue(
      user,
      {
        ...turn,
        parentMessageId: input.parentMessageId,
        priority: false,
      },
      { ...queueDeps, workspaceHandoff },
    );
    if (result.status !== 200 && result.status !== 202) queueFailure(result.status, result.body);
    const receipt = agentQueuedTurnReceiptSchema.safeParse(result.body.receipt);
    if (!receipt.success || receipt.data.conversationId !== input.conversationId) {
      throw new WorkspaceError('WORKSPACE_QUEUE_RESPONSE_INVALID', 502);
    }
    const safeReceipt =
      receipt.data.failure == null
        ? receipt.data
        : {
            ...receipt.data,
            failure: {
              code: /^[A-Z0-9_]{1,128}$/.test(receipt.data.failure.code)
                ? receipt.data.failure.code
                : 'WORKSPACE_EXECUTION_FAILED',
            },
          };
    return { conversationId: input.conversationId, receipt: safeReceipt };
  };
  const replay: NonNullable<WorkspaceDependencies['replay']> = async (input) => {
    const existing = await readReceipt(input.conversationId, input.clientRequestId);
    if (!existing) return undefined;
    const parsed = decodeWorkspaceInstruction(existing.receipt.text);
    if (
      !parsed ||
      parsed.sourceConversationId !== input.sourceConversationId ||
      parsed.sourceAgentId !== existing.workspaceHandoff.sourceAgentId ||
      parsed.targetConversationId !== input.conversationId ||
      parsed.descriptionRevision !== input.descriptionRevision ||
      parsed.instruction !== input.instruction ||
      existing.workspaceHandoff.sourceConversationId !== input.sourceConversationId
    ) {
      throw new WorkspaceError('WORKSPACE_DISPATCH_CONFLICT');
    }
    return enqueue({
      conversationId: input.conversationId,
      parentMessageId: existing.receipt.parentMessageId,
      clientRequestId: input.clientRequestId,
      text: existing.receipt.text,
      workspaceHandoff: existing.workspaceHandoff,
    });
  };
  return { enqueue, replay };
}
