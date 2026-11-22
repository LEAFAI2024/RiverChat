import { z } from 'zod';
import { createHash } from 'node:crypto';
import { tool } from '@librechat/agents/langchain/tools';
import { todoInputSchema, PermissionTypes, Permissions } from 'librechat-data-provider';
import type {
  TodoAgentExecution,
  TodoMethods,
  TodoOwnerScope,
  TodoRecord,
} from '@librechat/data-schemas';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { TodoInput } from 'librechat-data-provider';
import type { CapabilityDescriptor, CapabilityResolver } from '../leaf/capabilities/catalog';
import type { LeafFeatureAuthorizer } from '../leaf/features/permissions';
import { todoReminderCreateCapabilityId } from '../leaf/capabilities/catalog';
import { FoundationError } from '../leaf/foundation/types';

const source = 'riverchat_todo';
type ReminderInput = Omit<TodoInput, 'wake'>;
const reminderInputSchema: z.ZodType<ReminderInput> = todoInputSchema.omit({ wake: true }).strict();
type TodoReminderInvoke = (input: ReminderInput, toolCallId: string) => Promise<TodoRecord>;

export interface TodoReminderToolOptions {
  methods: Pick<TodoMethods, 'createTodo'>;
  scope: TodoOwnerScope;
  /** The source chat is only used to create a stable idempotency key. It is never the wake destination. */
  sourceConversationId: string;
  authorize: LeafFeatureAuthorizer;
  authorizeCapability: () => Promise<void>;
  /** Server-owned selection: fixed Special Agent conversation, or Master by default. */
  bindExecution: () => Promise<TodoAgentExecution>;
  runStorage: <T>(operation: () => Promise<T>) => Promise<T>;
}

const parameters: Record<string, unknown> = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 256 },
    purpose: { type: 'string', minLength: 1, maxLength: 8000 },
    nextWakeAt: { type: 'string', format: 'date-time' },
    timezone: { type: 'string', minLength: 1, maxLength: 128 },
  },
  required: ['title', 'purpose', 'nextWakeAt', 'timezone'],
  additionalProperties: false,
};

export function createTodoReminderCapabilityResolver(
  getWorkSessionId: (groupId: string) => unknown,
  authorize: LeafFeatureAuthorizer,
): CapabilityResolver {
  return async (groupId) => {
    getWorkSessionId(groupId);
    await authorize(PermissionTypes.LEAF_TODOS, Permissions.CREATE);
    const descriptor: CapabilityDescriptor = {
      id: todoReminderCreateCapabilityId,
      revision: 1,
      source,
      tool: 'leaf_todo_create_reminder',
      description:
        'Create a one-time reminder. It queues the current fixed Special Agent when chatting with one; from any other chat it queues Master. Master must be configured, started, and accessible as the trusted handoff source. It never targets an arbitrary chat conversation.',
      parameters,
      authorization: {
        feature: PermissionTypes.LEAF_TODOS,
        permissions: [Permissions.USE, Permissions.CREATE],
      },
      implementations: [
        { sourceKind: 'local', runtime: 'riverchat_agent', toolName: 'leaf_todo_create_reminder' },
      ],
    };
    return descriptor;
  };
}

/** Stable across tool-call retries, scoped to this authenticated owner's source chat. */
export function todoReminderIdFromToolCall(
  scope: TodoOwnerScope,
  sourceConversationId: string,
  toolCallId: string,
): string {
  if (!sourceConversationId || !toolCallId.trim())
    throw new FoundationError('TODO_REQUEST_ID_REQUIRED');
  const bytes = createHash('sha256')
    .update(
      JSON.stringify([
        'riverchat.todo.reminder.v1',
        scope.userId,
        scope.tenantId ?? null,
        sourceConversationId,
        toolCallId,
      ]),
    )
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createTodoReminderPort({
  methods,
  scope,
  sourceConversationId,
  authorize,
  authorizeCapability,
  bindExecution,
  runStorage,
}: TodoReminderToolOptions): TodoReminderInvoke {
  return async (input, toolCallId) => {
    await authorizeCapability();
    await authorize(PermissionTypes.LEAF_TODOS, Permissions.CREATE);
    const parsed = reminderInputSchema.parse(input);
    const execution = await bindExecution();
    const assignment = execution.assignment;
    if (assignment === undefined) {
      if (!execution.masterAgentId) throw new FoundationError('TODO_WAKE_TARGET_UNAVAILABLE');
    } else if (!assignment.agentId) {
      throw new FoundationError('TODO_SPECIAL_AGENT_BINDING_REQUIRED');
    }
    const todoId = todoReminderIdFromToolCall(scope, sourceConversationId, toolCallId);
    const todoInput: TodoInput = {
      ...parsed,
      wake:
        assignment === undefined
          ? { target: 'master' }
          : {
              target: 'window',
              conversationId: assignment.conversationId,
              descriptionRevision: assignment.descriptionRevision,
            },
    };
    return runStorage(() => methods.createTodo({ id: todoId, scope, input: todoInput, execution }));
  };
}

function safeFailure(error: unknown): string {
  const code = error instanceof FoundationError ? error.code : 'TODO_REMINDER_CREATE_FAILED';
  return JSON.stringify({ success: false, code });
}

export function createTodoReminderTool(invoke: TodoReminderInvoke): StructuredToolInterface {
  return tool(
    async (input, config?: { toolCall?: { id?: string } }) => {
      try {
        const parsed = reminderInputSchema.parse(input);
        const toolCallId = config?.toolCall?.id;
        if (typeof toolCallId !== 'string' || toolCallId.trim() === '')
          throw new FoundationError('TODO_REQUEST_ID_REQUIRED');
        const record = await invoke(parsed, toolCallId);
        return JSON.stringify({
          success: true,
          id: record.id,
          title: record.title,
          nextWakeAt: record.nextWakeAt?.toISOString(),
          timezone: record.timezone,
          wake: record.wake,
        });
      } catch (error) {
        return safeFailure(error);
      }
    },
    {
      name: 'leaf_todo_create_reminder',
      description:
        'Create a one-time To-Do reminder for a user request such as “remind me in ten minutes”. Use an explicit ISO date-time with offset and a valid IANA timezone; ask the user when the intended date or time is unclear. The server queues reminders from a fixed Special Agent chat back to that same Special Agent. From any other chat, it queues Master. Master must be configured, started, and accessible as the trusted handoff source. Never choose a conversation, Agent ID, user ID, or tenant ID yourself. This is a reminder only; do not use it for Tasks or Work Orders.',
      schema: reminderInputSchema,
    },
  );
}
