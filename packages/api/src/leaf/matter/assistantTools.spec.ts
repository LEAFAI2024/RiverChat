import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createMatterCapabilityRegistrations,
  matterCapabilityIds,
  registerMatterAssistantMcp,
  type MatterAssistantPort,
} from './assistantTools';
import { installRequestCapabilityScope } from '../capabilities/request';
import { FoundationError } from '../foundation/types';

const context = {
  owner: { tenantId: 'tenant', riverUserId: 'actor', leafUserId: 'leaf', sessionId: 'session' },
  scope: { type: 'community' as const, id: 'project', sourceInstance: 'leaf-instance' },
};
const matterId = '00000000-0000-4000-8000-000000000001';
const requestId = '00000000-0000-4000-8000-000000000002';

function createPort(overrides: Partial<MatterAssistantPort> = {}) {
  const port: MatterAssistantPort = {
    authorize: jest.fn().mockResolvedValue(undefined),
    resolve: jest.fn().mockResolvedValue(context),
    call: jest.fn().mockResolvedValue({ status: 200, body: { matterId, version: 1 } }),
    list: jest.fn().mockResolvedValue({
      status: 200,
      body: { items: [], nextCursor: null, total: 0, open: 0 },
    }),
    read: jest.fn().mockResolvedValue({
      status: 200,
      body: {
        id: matterId,
        displayNumber: 'M-000001',
        title: 'Review lift repair',
        status: 'open',
        version: 2,
        origin: 'ai_inferred',
        summary: null,
        intentSummary: 'Review the lift repair report',
        sourceRef: 'private://conversation/message',
        timeline: [
          {
            id: requestId,
            type: 'observation_recorded',
            sequence: 1,
            occurredAt: '2026-11-30T01:00:00.000Z',
            intentSummary: 'Review the lift repair report',
            metaScore: 4,
            importanceScore: 5,
            sourceKinds: ['riverchat_message'],
          },
        ],
      },
    }),
    ...overrides,
  };
  return port;
}

async function withMatterMcp<T>(
  port: MatterAssistantPort,
  allowed: { read: boolean; create: boolean; update: boolean },
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const server = new McpServer({ name: 'riverchat-matter', version: '1.0.0' });
  registerMatterAssistantMcp(server, port, allowed);
  const client = new Client({ name: 'capability-hub-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    return await run(client);
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}

function textResult(result: unknown): string {
  if (
    !result ||
    typeof result !== 'object' ||
    !('content' in result) ||
    !Array.isArray(result.content)
  )
    throw new Error('MCP_TEXT_RESULT_MISSING');
  return result.content
    .flatMap((entry: unknown) => {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        'type' in entry &&
        entry.type === 'text' &&
        'text' in entry &&
        typeof entry.text === 'string'
      )
        return [entry.text];
      return [];
    })
    .join('\n');
}

it('exposes only source-authorized Matter detail and strips internal source locators', async () => {
  const port = createPort();
  await withMatterMcp(port, { read: true, create: true, update: true }, async (client) => {
    const result = await client.callTool({
      name: 'matter_read',
      arguments: { scope: 'project', matterId },
    });
    const text = textResult(result);
    expect(JSON.parse(text)).toMatchObject({
      id: matterId,
      origin: 'ai_inferred',
      timeline: [{ metaScore: 4, importanceScore: 5 }],
    });
    expect(text).not.toContain('private://');
  });
  expect(port.authorize).toHaveBeenCalledWith('read', 'project');
  expect(port.read).toHaveBeenCalledWith('project', matterId);
});

it('creates a manual Matter with an idempotency key and no fabricated source or scores', async () => {
  const port = createPort();
  await withMatterMcp(port, { read: true, create: true, update: false }, async (client) => {
    const result = await client.callTool({
      name: 'matter_create',
      arguments: {
        scope: 'personal',
        requestId,
        title: 'Record a reviewed repair issue',
        summary: 'Synthetic test record',
        intentSummary: 'Record a synthetic repair follow-up',
      },
    });
    expect(JSON.parse(textResult(result))).toEqual({ matterId, version: 1 });
  });
  expect(port.call).toHaveBeenCalledWith({
    method: 'POST',
    context,
    idempotencyKey: requestId,
    body: {
      title: 'Record a reviewed repair issue',
      summary: 'Synthetic test record',
      intentSummary: 'Record a synthetic repair follow-up',
    },
  });
  expect(port.authorize).toHaveBeenCalledWith('create', 'personal');
});

it('updates only editable fields with optimistic versioning and maps stale writes to a conflict', async () => {
  const port = createPort({
    call: jest.fn().mockResolvedValue({ status: 409, body: { error: 'MATTER_VERSION_CONFLICT' } }),
  });
  await withMatterMcp(port, { read: true, create: false, update: true }, async (client) => {
    const result = await client.callTool({
      name: 'matter_update',
      arguments: {
        scope: 'project',
        matterId,
        expectedVersion: 2,
        title: 'Clarify lift repair follow-up',
      },
    });
    expect(textResult(result)).toContain('MATTER_VERSION_CONFLICT');
    const invalid = await client.callTool({
      name: 'matter_update',
      arguments: {
        scope: 'project',
        matterId,
        expectedVersion: 2,
        importanceScore: 5,
      },
    });
    expect(invalid.isError).toBe(true);
  });
  expect(port.call).toHaveBeenCalledWith({
    method: 'PATCH',
    context,
    matterId,
    body: { expectedVersion: 2, title: 'Clarify lift repair follow-up' },
  });
});

it('keeps Matter source tools private and disables them when read access is denied', async () => {
  await withMatterMcp(
    createPort(),
    { read: true, create: false, update: false },
    async (client) => {
      const result = await client.listTools();
      expect(result.tools.map(({ name }) => name)).toEqual(['matter_list', 'matter_read']);
    },
  );
  await withMatterMcp(createPort(), { read: false, create: true, update: true }, async (client) => {
    await expect(
      client.callTool({ name: 'matter_list', arguments: { scope: 'project' } }),
    ).rejects.toMatchObject({ code: -32601 });
  });
});

it('registers each Matter operation under a scope-specific Hub capability', async () => {
  const port = createPort();
  const registrations = createMatterCapabilityRegistrations(port, {
    read: true,
    create: true,
    update: true,
  });
  expect(registrations.map(({ id, revision }) => [id, revision])).toEqual([
    [matterCapabilityIds.personal.list, 1],
    [matterCapabilityIds.personal.read, 1],
    [matterCapabilityIds.personal.create, 1],
    [matterCapabilityIds.personal.update, 1],
    [matterCapabilityIds.project.list, 1],
    [matterCapabilityIds.project.read, 1],
    [matterCapabilityIds.project.create, 1],
    [matterCapabilityIds.project.update, 1],
  ]);
  expect(registrations.map(({ authorization }) => authorization)).toEqual([
    ...['READ', 'READ', 'CREATE', 'UPDATE'].map((action) => ({
      feature: 'LEAF_MATTER',
      permissions: action === 'READ' ? ['READ'] : [action, 'READ'],
    })),
    ...['READ', 'READ', 'CREATE', 'UPDATE'].map((action) => ({
      feature: 'LEAF_MATTER',
      permissions: action === 'READ' ? ['READ'] : [action, 'READ'],
    })),
  ]);

  const [personalList, , , , projectList] = registrations;
  expect(() => personalList.schema.parse({ scope: 'project' })).toThrow();
  expect(() => projectList.schema.parse({ scope: 'personal' })).toThrow();
  expect(() => personalList.schema.parse({ scope: 'personal' })).not.toThrow();
  expect(() => projectList.schema.parse({ scope: 'project' })).not.toThrow();
  expect(personalList.schema.jsonSchema.$ref).toBe('#/definitions/');
  expect(() => personalList.schema.parse({ scope: 'personal', cursor: 'bad' })).toThrow();
  await expect(personalList.resolve({ groupId: '764' })).resolves.toMatchObject({
    tool: 'leaf_capability_invoke',
    implementations: [
      { sourceKind: 'local', runtime: 'riverchat_matter_mcp', toolName: 'matter_list' },
    ],
  });
  await expect(projectList.resolve({ groupId: '764' })).resolves.toMatchObject({
    tool: 'leaf_capability_invoke',
  });
  expect(port.authorize).toHaveBeenNthCalledWith(1, 'read', 'personal');
  expect(port.authorize).toHaveBeenNthCalledWith(2, 'read', 'project');

  const detail = registrations[5];
  await expect(
    detail.invoke({ groupId: '764' }, { scope: 'project', matterId }),
  ).resolves.toMatchObject({ id: matterId, timeline: [{ metaScore: 4, importanceScore: 5 }] });
  expect(port.read).toHaveBeenCalledWith('project', matterId);
  expect(() => detail.invoke({ groupId: '764' }, { scope: 'personal', matterId })).toThrow(
    'MATTER_INPUT_INVALID',
  );
});

it('resolves project Matter capabilities only when project authorization succeeds', async () => {
  const authorize = jest.fn(async (_action: string, scope: string) => {
    if (scope === 'personal') throw new Error('MATTER_ACCESS_DENIED');
  });
  const registrations = createMatterCapabilityRegistrations(createPort({ authorize }), {
    read: true,
    create: false,
    update: false,
  });
  const [personalList, , projectList] = registrations;

  await expect(personalList.resolve({ groupId: '764' })).rejects.toThrow('MATTER_ACCESS_DENIED');
  await expect(projectList.resolve({ groupId: '764' })).resolves.toMatchObject({
    tool: 'leaf_capability_invoke',
  });
  expect(authorize).toHaveBeenNthCalledWith(1, 'read', 'personal');
  expect(authorize).toHaveBeenNthCalledWith(2, 'read', 'project');
});

it('rechecks project Matter permission at invocation after discovery', async () => {
  let projectAllowed = true;
  const port = createPort({
    authorize: jest.fn(async (_action: string, scope: string) => {
      if (scope === 'project' && !projectAllowed) throw new FoundationError('GROUP_NOT_AUTHORIZED');
    }),
  });
  const locals = {};
  const requestScope = installRequestCapabilityScope(locals, (groupId) => {
    if (groupId !== '764') throw new FoundationError('GROUP_NOT_AUTHORIZED');
  });
  createMatterCapabilityRegistrations(port, { read: true, create: false, update: false }).forEach(
    requestScope.register,
  );

  await expect(requestScope.hub('764', matterCapabilityIds.project.read)).resolves.toMatchObject({
    id: matterCapabilityIds.project.read,
  });
  projectAllowed = false;

  await expect(
    requestScope.invoke('764', matterCapabilityIds.project.read, 1, {
      scope: 'project',
      matterId,
    }),
  ).rejects.toMatchObject({ code: 'GROUP_NOT_AUTHORIZED' });
  expect(port.read).not.toHaveBeenCalled();
  expect(port.list).not.toHaveBeenCalled();
});

it('registers and dispatches all scope-specific Matter capabilities through the request Hub', async () => {
  const port = createPort();
  const locals = {};
  const scope = installRequestCapabilityScope(locals, (groupId) => {
    if (groupId !== '764') throw new Error('GROUP_NOT_AUTHORIZED');
  });
  const registrations = createMatterCapabilityRegistrations(port, {
    read: true,
    create: true,
    update: true,
  });
  registrations.forEach(scope.register);

  await expect(scope.hub('764', 'list')).resolves.toEqual({
    capabilities: registrations.map(({ id, revision }) => ({ id, revision })),
  });
  await expect(
    scope.invoke('764', matterCapabilityIds.project.read, 1, { scope: 'project', matterId }),
  ).resolves.toMatchObject({ id: matterId, timeline: [{ metaScore: 4, importanceScore: 5 }] });
  expect(port.read).toHaveBeenCalledWith('project', matterId);
});

it('omits all Matter Hub registrations when read access is unavailable', () => {
  expect(
    createMatterCapabilityRegistrations(createPort(), {
      read: false,
      create: true,
      update: true,
    }),
  ).toEqual([]);
});
