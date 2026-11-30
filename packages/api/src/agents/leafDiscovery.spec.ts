import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { MultiAgentGraph, Providers, toJsonSchema } from '@librechat/agents';
import type { GenericTool } from '@librechat/agents';
import {
  createCapabilityInvokeTool,
  createLeafWorkAssistantTools,
  createWorkCatalogTool,
} from '../leaf/work/assistant-tools';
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

function toolNamesForBinding(context: ReturnType<typeof contextFor>): string[] {
  const entries = context.getToolsForBinding() as unknown[] | undefined;
  return (
    entries?.flatMap((entry: unknown) => {
      if (entry === null || typeof entry !== 'object' || !('name' in entry)) return [];
      const name = (entry as { name?: unknown }).name;
      return typeof name === 'string' ? [name] : [];
    }) ?? []
  );
}

it('exposes the business-card tool directly only when it is the authorized request-scoped instance', () => {
  const authorized = tool(async () => 'unused', {
    name: 'leaf_personal_contact_from_business_card',
    description: 'Save a personal contact from a business card',
    schema: z.object({ name: z.string() }),
  });
  const direct = discoverLeafTools([authorized], undefined, [], [authorized]);
  expect(direct.tools).toContain(authorized);
  expect(direct.registry.get(authorized.name)?.defer_loading).not.toBe(true);
  const untrusted = discoverLeafTools([authorized], undefined, [], []);
  expect(untrusted.tools).not.toContain(authorized);
  expect(untrusted.registry.get(authorized.name)?.defer_loading).toBe(true);
});

it('exposes Calendar tools directly only when they are authorized request-scoped instances', () => {
  const names = [
    'leaf_calendar_list_appointments',
    'leaf_calendar_set_appointment',
    'leaf_calendar_update_appointment',
    'leaf_calendar_delete_appointment',
  ];
  const authorized = names.map((name) =>
    tool(async () => 'unused', {
      name,
      description: 'Calendar operation',
      schema: z.object({}),
    }),
  );
  const direct = discoverLeafTools(authorized, undefined, [], authorized);
  expect(direct.tools).toEqual(authorized);
  expect(direct.registry.size).toBe(0);

  const untrusted = discoverLeafTools(authorized, undefined, [], []);
  expect(untrusted.tools).toContainEqual(expect.objectContaining({ name: 'tool_search' }));
  expect(untrusted.tools).not.toContain(authorized[0]);
  for (const name of names) expect(untrusted.registry.get(name)?.defer_loading).toBe(true);
});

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

it('binds the catalog immediately while keeping Work SQL deferred', async () => {
  const describe = jest.fn(async (groupId: string, capabilityId?: string) =>
    capabilityId === 'list'
      ? { capabilities: [{ id: 'rc.work.work-order.query', revision: 1 }] }
      : describeWorkOrderCapability(groupId, false),
  );
  const query = jest.fn();
  const catalog = createWorkCatalogTool((capabilityId) => describe('764', capabilityId), 4_000);
  const result = discoverLeafTools(
    [catalog, ...createLeafWorkAssistantTools(query, 4_000)],
    undefined,
    [],
    [catalog],
  );
  const context = contextFor(result);
  const names = () => toolNamesForBinding(context);
  expect(names()).toEqual(['leaf_capability_hub', 'tool_search']);
  expect(describe).not.toHaveBeenCalled();
  expect(await catalog.invoke({})).toContain('rc.work.work-order.query');
  expect(describe).toHaveBeenCalledWith('764', 'list');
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
  const names = () => toolNamesForBinding(context);
  expect(names()).toEqual(['ordinary_definition', 'tool_search']);
  context.markToolsAsDiscovered([note.name]);
  expect(names()?.filter((name) => name === note.name)).toHaveLength(1);
  const [executor] = resolveLeafExecutionTools(response, 'leaf', 'test', [note.name]);
  expect(executor).toBe(note);
  expect(await executor.invoke({ content: 'acceptance fixture' })).toBe('saved:acceptance fixture');
  expect(execute).toHaveBeenCalledTimes(1);
  const resumed = contextFor(result, context.getDiscoveredTools());
  expect(toolNamesForBinding(resumed).filter((name) => name === note.name)).toHaveLength(1);
  const afterCheckpoint = contextFor(result);
  expect(toolNamesForBinding(afterCheckpoint)).not.toContain(note.name);
  expect(
    JSON.stringify(
      await result.tools
        .find((entry) => entry.name === 'tool_search')!
        .invoke({ query: 'save Notebook note' }),
    ),
  ).toContain(note.name);
});

it('exposes only request-bound Hub discovery and invoke instances directly', async () => {
  const describe = jest.fn(async (capabilityId?: string) => ({
    capabilities: capabilityId === 'list' ? [{ id: 'rc.matter.record.read', revision: 1 }] : [],
  }));
  const invoke = jest.fn(async () => ({ matterId: 'matter-1', version: 1 }));
  const catalog = createWorkCatalogTool(describe, 4_000);
  const dispatcher = createCapabilityInvokeTool(invoke, 4_000);
  const result = discoverLeafTools([catalog, dispatcher], undefined, [], [catalog, dispatcher]);
  expect(result.tools).toEqual([catalog, dispatcher]);
  expect(result.registry.size).toBe(0);
  expect(JSON.stringify(await catalog.invoke({}))).toContain('rc.matter.record.read');
  expect(describe).toHaveBeenCalledWith('list');
  expect(
    dispatcher.schema.safeParse({
      capabilityId: 'rc.matter.project.record.read',
      revision: 1,
      arguments: { matterId: 'matter-1' },
    }).success,
  ).toBe(true);
  expect(
    dispatcher.schema.safeParse({
      capabilityId: 'rc.matter.record.read',
      revision: 1,
      groupId: '764',
      arguments: {},
    }).success,
  ).toBe(false);
  expect(
    dispatcher.schema.safeParse({
      capabilityId: 'rc.matter.record.read',
      revision: 1,
      userId: 'model-controlled',
      arguments: {},
    }).success,
  ).toBe(false);
  expect(
    await dispatcher.invoke({
      capabilityId: 'rc.matter.record.read',
      revision: 1,
      arguments: { matterId: 'matter-1' },
    }),
  ).toContain('"success":true');
  expect(invoke).toHaveBeenCalledWith('rc.matter.record.read', 1, { matterId: 'matter-1' });

  const untrusted = discoverLeafTools([catalog, dispatcher]);
  expect(untrusted.tools).toContainEqual(expect.objectContaining({ name: 'tool_search' }));
  expect(untrusted.tools).not.toContain(catalog);
  expect(untrusted.tools).not.toContain(dispatcher);
});

it('keeps request-bound executors isolated by response and agent identity', async () => {
  const rootTool = tool(async () => 'root', {
    name: 'leaf_capability_invoke',
    description: 'Root dispatcher',
    schema: z.object({}),
  });
  const delegatedTool = tool(async () => 'delegated', {
    name: 'leaf_capability_invoke',
    description: 'Delegated dispatcher',
    schema: z.object({}),
  });
  const response = {};
  bindLeafExecutionTools(response, 'root-agent', [rootTool]);
  bindLeafExecutionTools(response, 'delegated-agent', [delegatedTool]);
  expect(resolveLeafExecutionTools(response, 'leaf', 'root-agent', [rootTool.name])).toEqual([
    rootTool,
  ]);
  expect(
    resolveLeafExecutionTools(response, 'leaf', 'delegated-agent', [delegatedTool.name]),
  ).toEqual([delegatedTool]);
  expect(resolveLeafExecutionTools(response, 'leaf', 'root-agent', ['leaf_unregistered'])).toEqual(
    [],
  );
  expect(resolveLeafExecutionTools({}, 'leaf', 'root-agent', [rootTool.name])).toEqual([]);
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
  expect(toolNamesForBinding(context)).not.toContain(note.name);
});

it('discovers and restores the work proposal tool without calling a source port', async () => {
  const invoke = jest.fn();
  const [, draft] = createLeafWorkAssistantTools(invoke, 200_000);
  const result = discoverLeafTools([draft]);
  const restored = contextFor(result, [draft.name]);
  expect(toolNamesForBinding(restored)).toContain(draft.name);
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
  expect(toolNamesForBinding(restored).filter((name) => name === work.name)).toHaveLength(1);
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
