import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { TodoAgentExecution, TodoMethods, TodoRecord } from '@librechat/data-schemas';
import {
  createTodoReminderCapabilityResolver,
  createTodoReminderPort,
  createTodoReminderTool,
  todoReminderIdFromToolCall,
} from './assistant-tools';
import { todoReminderCreateCapabilityId } from '../leaf/capabilities/catalog';

const scope = { userId: '65a000000000000000000001', tenantId: 'tenant-a' };
const sourceConversationId = 'a3b09324-57a4-4e6d-8f19-49e68fd058bb';
const input = {
  title: 'Call the vendor',
  purpose: 'Ask for the updated quotation',
  nextWakeAt: '2030-10-20T09:00:00+08:00',
  timezone: 'Asia/Singapore',
};

describe('To-Do reminder Capability Hub tool', () => {
  it('registers a scoped API and local Agent implementation', async () => {
    const getWorkSessionId = jest.fn((groupId: string) => `session-${groupId}`);
    const authorize = jest.fn().mockResolvedValue(undefined);
    const resolver = createTodoReminderCapabilityResolver(getWorkSessionId, authorize);

    await expect(resolver('764')).resolves.toMatchObject({
      id: todoReminderCreateCapabilityId,
      revision: 1,
      source: 'riverchat_todo',
      tool: 'leaf_todo_create_reminder',
      authorization: {
        feature: PermissionTypes.LEAF_TODOS,
        permissions: [Permissions.USE, Permissions.CREATE],
      },
      implementations: [
        { sourceKind: 'local', runtime: 'riverchat_agent', toolName: 'leaf_todo_create_reminder' },
      ],
    });
    expect(getWorkSessionId).toHaveBeenCalledWith('764');
    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_TODOS, Permissions.CREATE);
  });

  it('creates one reminder in the server-selected fixed Special Agent conversation', async () => {
    const execution: TodoAgentExecution = {
      channel: 'chat',
      masterAgentId: 'master-agent',
      assignment: {
        conversationId: 'fixed-special-agent-chat',
        descriptionRevision: 0,
        agentId: 'purchase-agent',
      },
    };
    const record = {
      id: 'todo-created',
      title: input.title,
      purpose: input.purpose,
      nextWakeAt: new Date(input.nextWakeAt),
      timezone: input.timezone,
      wake: { target: 'window', conversationId: 'fixed-special-agent-chat' },
    } as unknown as TodoRecord;
    const createTodo = jest.fn().mockResolvedValue(record);
    const authorize = jest.fn().mockResolvedValue(undefined);
    const authorizeCapability = jest.fn().mockResolvedValue(undefined);
    const bindExecution = jest.fn().mockResolvedValue(execution);
    const port = createTodoReminderPort({
      methods: { createTodo } as unknown as Pick<TodoMethods, 'createTodo'>,
      scope,
      sourceConversationId,
      authorize,
      authorizeCapability,
      bindExecution,
      runStorage: async (operation) => operation(),
    });
    const reminderTool = createTodoReminderTool(port);
    const config = { toolCall: { id: 'reminder-call-1' } } as never;

    const result = await reminderTool.invoke(input, config);

    expect(reminderTool.name).toBe('leaf_todo_create_reminder');
    expect(authorizeCapability).toHaveBeenCalledWith();
    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_TODOS, Permissions.CREATE);
    expect(bindExecution).toHaveBeenCalledTimes(1);
    expect(createTodo).toHaveBeenCalledWith({
      id: todoReminderIdFromToolCall(scope, sourceConversationId, 'reminder-call-1'),
      scope,
      input: {
        ...input,
        wake: {
          target: 'window',
          conversationId: 'fixed-special-agent-chat',
          descriptionRevision: 0,
        },
      },
      execution,
    });
    expect(JSON.parse(String(result.content))).toMatchObject({
      success: true,
      id: record.id,
      wake: { target: 'window', conversationId: 'fixed-special-agent-chat' },
    });
  });

  it('routes all non-Special-Agent chats to Master and rejects model-supplied destinations', async () => {
    const execution: TodoAgentExecution = {
      channel: 'chat',
      masterAgentId: 'master-agent',
    };
    const createTodo = jest.fn().mockResolvedValue({
      id: 'todo-master',
      ...input,
      nextWakeAt: new Date(input.nextWakeAt),
      wake: { target: 'master' },
    });
    const port = createTodoReminderPort({
      methods: { createTodo } as unknown as Pick<TodoMethods, 'createTodo'>,
      scope,
      sourceConversationId,
      authorize: async () => undefined,
      authorizeCapability: async () => undefined,
      bindExecution: async () => execution,
      runStorage: async (operation) => operation(),
    });
    const reminderTool = createTodoReminderTool(port);

    await reminderTool.invoke(input, { toolCall: { id: 'master-call' } } as never);
    expect(createTodo).toHaveBeenCalledWith(
      expect.objectContaining({ input: { ...input, wake: { target: 'master' } }, execution }),
    );

    await expect(
      reminderTool.invoke(
        { ...input, conversationId: 'arbitrary-chat' } as never,
        { toolCall: { id: 'invalid-call' } } as never,
      ),
    ).rejects.toThrow('Unrecognized key');
    expect(createTodo).toHaveBeenCalledTimes(1);
  });

  it('scopes stable tool-call IDs to the authenticated user and originating chat', () => {
    const id = todoReminderIdFromToolCall(scope, sourceConversationId, 'same-call');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(todoReminderIdFromToolCall(scope, sourceConversationId, 'same-call')).toBe(id);
    expect(
      todoReminderIdFromToolCall({ userId: 'other-user' }, sourceConversationId, 'same-call'),
    ).not.toBe(id);
    expect(todoReminderIdFromToolCall(scope, 'other-chat', 'same-call')).not.toBe(id);
  });
});
