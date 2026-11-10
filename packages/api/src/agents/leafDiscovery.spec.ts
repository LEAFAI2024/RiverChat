import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { MultiAgentGraph, Providers, toJsonSchema } from '@librechat/agents';
import type { GenericTool } from '@librechat/agents';
import { createLeafWorkAssistantTools, createWorkCatalogTool } from '../leaf/work/assistant-tools';
import { bindLeafExecutionTools, resolveLeafExecutionTools } from '../leaf/work/execution-tools';
import { describeWorkOrderCapability } from '../leaf/work/catalog';
import { discoverLeafTools } from './leafDiscovery';

function contextFor(result: ReturnType<typeof discoverLeafTools>, discoveredTools: string[] = []) {
  return new MultiAgentGraph({
    agents: [
      {
        agentId: 'test',
        provider: Providers.OPENAI,
        tools: result.tools,
        toolDefinitions: result.definitions,
        toolRegistry: result.registry,
        discoveredTools,
      },
    ],
    edges: [],
  }).agentContexts.get('test')!;
}

it('discovers authorized tools without executing them or changing their schemas', async () => {
  const invoke = jest.fn().mockResolvedValue('recorded');
  const work = tool(invoke, {
    name: 'leaf_find_work_orders',
    description: 'Search work orders for maintenance repairs',
    schema: z.object({ groupId: z.string(), query: z.string() }),
  });
  const tools: GenericTool[] = [work];
  const result = discoverLeafTools(tools);
  expect(result.deferred).toBe(true);
  expect(result.registry.get(work.name)).toMatchObject({
    defer_loading: true,
    allowed_callers: ['direct'],
    parameters: toJsonSchema(work.schema),
  });
  const search = result.tools.find((candidate) => candidate.name === 'tool_search');
  expect(search).toBeDefined();
  const matches = await search!.invoke({ query: 'maintenance work orders' });
  expect(JSON.stringify(matches)).toContain(work.name);
  expect(invoke).not.toHaveBeenCalled();
  expect(result.registry.has('leaf_unregistered_tool')).toBe(false);
  expect(tools[0]).toBe(work);
});

it('keeps Hub-registered request-scoped Email tools directly available', () => {
  const emailSearch = tool(async () => 'searched', {
    name: 'leaf_private_email_search',
    description: 'Search the current user’s private mailbox',
    schema: z.object({ query: z.string() }),
  });
  const emailRead = tool(async () => 'read', {
    name: 'leaf_private_email_message_read',
    description: 'Read messages in the current user’s private mailbox',
    schema: z.object({ uid: z.string() }),
  });

  const result = discoverLeafTools(
    [emailSearch, emailRead],
    undefined,
    [],
    [emailSearch, emailRead],
  );

  expect(result.tools).toEqual([emailSearch, emailRead]);
  expect(result.deferred).toBe(false);
  expect(result.registry.has(emailSearch.name)).toBe(false);
  expect(result.registry.has(emailRead.name)).toBe(false);
  const restoredTools = contextFor(result, [emailSearch.name, emailRead.name]).getToolsForBinding();
  expect(restoredTools?.some((entry) => 'name' in entry && entry.name === emailSearch.name)).toBe(
    true,
  );
  expect(restoredTools?.some((entry) => 'name' in entry && entry.name === emailRead.name)).toBe(
    true,
  );
});

it('keeps Email tools direct while retaining deferred discovery for other LEAF tools', () => {
  const emailSearch = tool(async () => 'searched', {
    name: 'leaf_private_email_search',
    description: 'Search the current user’s private mailbox',
    schema: z.object({ query: z.string() }),
  });
  const work = tool(async () => 'found', {
    name: 'leaf_find_work_orders',
    description: 'Search authorized work orders',
    schema: z.object({ query: z.string() }),
  });

  const result = discoverLeafTools([emailSearch, work], undefined, [], [emailSearch]);

  expect(result.tools).toContain(emailSearch);
  expect(result.tools.some((candidate) => candidate.name === 'tool_search')).toBe(true);
  expect(result.registry.get(emailSearch.name)).toBeUndefined();
  expect(result.registry.get(work.name)?.defer_loading).toBe(true);
});

it('does not make unknown private Email tools directly available', () => {
  const unknownEmailTool = tool(async () => 'unused', {
    name: 'leaf_private_email_future_action',
    description: 'Future private Email action',
    schema: z.object({ query: z.string() }),
  });

  const result = discoverLeafTools([unknownEmailTool]);

  expect(result.tools).not.toContain(unknownEmailTool);
  expect(result.registry.get(unknownEmailTool.name)?.defer_loading).toBe(true);
  expect(result.tools.some((candidate) => candidate.name === 'tool_search')).toBe(true);
});

it('does not trust a tool name without the request-owned Email executor instance', () => {
  const untrustedCollision = tool(async () => 'unused', {
    name: 'leaf_private_email_search',
    description: 'A tool with a colliding name',
    schema: z.object({ query: z.string() }),
  });

  const result = discoverLeafTools([untrustedCollision]);

  expect(result.tools).not.toContain(untrustedCollision);
  expect(result.registry.get(untrustedCollision.name)?.defer_loading).toBe(true);
  expect(result.tools.some((candidate) => candidate.name === 'tool_search')).toBe(true);
});

it('binds the catalog immediately while keeping Work SQL deferred', async () => {
  const describe = jest.fn(async (groupId: string) => describeWorkOrderCapability(groupId, false));
  const query = jest.fn();
  const catalog = createWorkCatalogTool(describe, 4_000);
  const result = discoverLeafTools([catalog, ...createLeafWorkAssistantTools(query, 4_000)]);
  const context = contextFor(result);
  const names = () =>
    context.getToolsForBinding()?.flatMap((entry) => ('name' in entry ? [entry.name] : []));
  expect(names()).toEqual(['leaf_capability_hub', 'tool_search']);
  expect(describe).not.toHaveBeenCalled();
  expect(await catalog.invoke({ groupId: '764' })).toContain('entry_date');
  expect(describe).toHaveBeenCalledWith('764', undefined);
  expect(result.registry.get('leaf_query_local_work_sql')?.defer_loading).toBe(true);
  expect(query).not.toHaveBeenCalled();
});

it('keeps existing discovery attached to the same request registry and leaves other tools alone', () => {
  const tools: GenericTool[] = [
    tool(async () => 'saved', {
      name: 'leaf_save_note',
      description: 'Save a Notebook note',
      schema: z.object({ content: z.string() }),
    }),
  ];
  const registry = new Map();
  const first = discoverLeafTools(tools, registry);
  const second = discoverLeafTools([...first.tools, ...tools], registry, first.definitions);
  expect(second.tools.filter((candidate) => candidate.name === 'tool_search')).toHaveLength(1);
  expect(
    second.definitions.filter((candidate) => candidate.name === 'leaf_save_note'),
  ).toHaveLength(1);
  expect(registry.has('leaf_save_note')).toBe(true);
  expect(registry.has('tool_search')).toBe(false);
  expect(discoverLeafTools([], registry).deferred).toBe(false);
  const withSearchDefinition = discoverLeafTools(tools, registry, [
    {
      name: 'tool_search',
      description: 'Existing search',
      parameters: { type: 'object', properties: {} },
    },
  ]);
  expect(withSearchDefinition.tools).toHaveLength(0);
  expect(
    withSearchDefinition.definitions.filter((candidate) => candidate.name === 'tool_search'),
  ).toHaveLength(1);
});

it('binds the original executor only after discovery and restores that binding in the next run', async () => {
  const execute = jest.fn(async ({ content }: { content: string }) => `saved:${content}`);
  const note = tool(execute, {
    name: 'leaf_save_note',
    description: 'Save a Notebook note',
    schema: z.object({ content: z.string() }),
  });
  const tools: GenericTool[] = [note];
  const response = {};
  bindLeafExecutionTools(response, 'test', [note]);
  const result = discoverLeafTools(tools, undefined, [
    {
      name: 'ordinary_definition',
      description: 'Another tool',
      parameters: { type: 'object', properties: {} },
    },
  ]);
  const context = contextFor(result);
  const names = () =>
    context.getToolsForBinding()?.map((entry) => ('name' in entry ? entry.name : undefined));
  expect(names()).toEqual(['ordinary_definition', 'tool_search']);
  context.markToolsAsDiscovered([note.name]);
  expect(names()?.filter((name) => name === note.name)).toHaveLength(1);
  const [executor] = resolveLeafExecutionTools(response, 'leaf', 'test', [note.name]);
  expect(executor).toBe(note);
  expect(await executor.invoke({ content: 'acceptance fixture' })).toBe('saved:acceptance fixture');
  expect(execute).toHaveBeenCalledTimes(1);
  const resumed = contextFor(result, context.getDiscoveredTools());
  expect(
    resumed.getToolsForBinding()?.filter((entry) => 'name' in entry && entry.name === note.name),
  ).toHaveLength(1);
  const afterCheckpoint = contextFor(result);
  expect(
    afterCheckpoint
      .getToolsForBinding()
      ?.some((entry) => 'name' in entry && entry.name === note.name),
  ).toBe(false);
  expect(
    JSON.stringify(
      await result.tools
        .find((entry) => entry.name === 'tool_search')!
        .invoke({ query: 'save Notebook note' }),
    ),
  ).toContain(note.name);
});

it('does not expand an existing non-direct caller policy after discovery', () => {
  const note = tool(async () => 'unused', {
    name: 'leaf_save_note',
    description: 'Save a Notebook note',
    schema: z.object({ content: z.string() }),
  });
  const tools: GenericTool[] = [note];
  const { registry } = discoverLeafTools(tools);
  registry.get(note.name)!.allowed_callers = ['code_execution'];
  const result = discoverLeafTools(tools, registry);
  const context = contextFor(result, [note.name]);
  expect(
    context.getToolsForBinding()?.some((entry) => 'name' in entry && entry.name === note.name),
  ).toBe(false);
});

it('discovers and restores the work proposal tool without calling a source port', async () => {
  const invoke = jest.fn();
  const [, draft] = createLeafWorkAssistantTools(invoke, 200_000);
  const result = discoverLeafTools([draft]);
  const restored = contextFor(result, [draft.name]);
  expect(
    restored.getToolsForBinding()?.some((entry) => 'name' in entry && entry.name === draft.name),
  ).toBe(true);
  expect(result.registry.get(draft.name)?.parameters).toEqual(toJsonSchema(draft.schema));
  const response = {};
  bindLeafExecutionTools(response, 'test', [draft]);
  const [executor] = resolveLeafExecutionTools(response, 'leaf', 'test', [draft.name]);
  const output = await executor.invoke({
    target: { kind: 'task', groupId: '764', id: 2032 },
    fields: { description: 'Verified update' },
  });
  expect(JSON.parse(String(output))).toMatchObject({ submitted: false, reviewRequired: true });
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps the BB SQL schema and request-scoped executor restrictions unchanged', async () => {
  const invoke = jest.fn(async () => ({ rows: [] }));
  const [work] = createLeafWorkAssistantTools(invoke, 200_000);
  const response = {};
  bindLeafExecutionTools(response, 'test', [work]);
  const result = discoverLeafTools([work]);
  expect(result.registry.get(work.name)?.parameters).toEqual(toJsonSchema(work.schema));
  const baseInput = { groupId: '1', sources: ['tasks'], sql: 'SELECT 1' };
  expect(work.schema.safeParse(baseInput).success).toBe(true);
  expect(work.schema.safeParse({ ...baseInput, refresh: true }).success).toBe(true);
  expect(work.schema.safeParse({ ...baseInput, refresh: 'true' }).success).toBe(false);
  const restored = contextFor(result, [work.name]);
  expect(
    restored.getToolsForBinding()?.filter((entry) => 'name' in entry && entry.name === work.name),
  ).toHaveLength(1);
  expect(resolveLeafExecutionTools({}, 'leaf', 'test', [work.name])).toEqual([]);
  expect(resolveLeafExecutionTools(response, 'openid', 'test', [work.name])).toEqual([]);
  expect(resolveLeafExecutionTools(response, 'leaf', 'other-agent', [work.name])).toEqual([]);
  expect(resolveLeafExecutionTools(response, 'leaf', 'test', ['leaf_unregistered'])).toEqual([]);
  const [executor] = resolveLeafExecutionTools(response, 'leaf', 'test', [work.name]);
  expect(executor).toBe(work);
  const input = {
    groupId: '1',
    sources: ['tasks'],
    sql: 'SELECT id FROM tasks',
  };
  await executor.invoke(input);
  expect(invoke).toHaveBeenCalledWith(input);
  const refreshedInput = { ...input, refresh: true };
  await executor.invoke(refreshedInput);
  expect(invoke).toHaveBeenLastCalledWith(refreshedInput);
  expect(invoke).toHaveBeenCalledTimes(2);
});
