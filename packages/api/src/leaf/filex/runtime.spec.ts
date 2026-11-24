import { configSchema } from 'librechat-data-provider';
import type { FilexOperationOutcome, FilexOperations } from './operations';
import type { FilexActorRequest, FilexDependencies } from '../filex';
import type { CapabilityResolver } from '../capabilities/catalog';
import { bindLeafExecutionTools, resolveLeafExecutionTools } from '../work/execution-tools';
import {
  createFilexCapabilityTools,
  isFilexCapabilityToolName,
  requireFilexConversationGroup,
} from './runtime';
import { discoverLeafTools } from '../../agents/leafDiscovery';
import { FoundationError } from '../foundation/types';

function setup() {
  const config = configSchema.shape.filex.parse({
    resources: [
      {
        id: 'company',
        revision: 1,
        tenantId: 'tenant',
        groupId: '764',
        serverUrl: 'https://files.example.com',
        realm: 'hillcrest',
        rootPath: 'Documents://764',
        displayName: 'Documents',
      },
    ],
  });
  const dependencies: FilexDependencies = {
    getConfig: jest.fn().mockResolvedValue(config),
    authorizeFilexRole: jest.fn().mockResolvedValue(true),
    isFilexProjectEnabled: jest.fn().mockResolvedValue(true),
    isProjectMember: jest.fn().mockResolvedValue(true),
    resolvePrincipal: jest.fn().mockResolvedValue({
      tenantId: 'tenant',
      riverUserId: 'employee',
      email: 'employee@leaf.com.my',
    }),
    logError: jest.fn(),
    fetcher: Object.assign(
      jest.fn(async () =>
        Response.json({
          user: { email: 'employee@leaf.com.my', role: 'viewer' },
          realm: 'hillcrest',
        }),
      ),
      { preconnect: jest.fn() },
    ),
  };
  const resolvers = new Map<string, CapabilityResolver>();
  const authorizeGroup = jest.fn().mockResolvedValue(undefined);
  const tools = createFilexCapabilityTools({
    dependencies,
    resolvers,
    authorizeGroup,
    request: { user: { _id: 'employee', role: 'USER' } } as unknown as FilexActorRequest,
    maxResultChars: 64000,
    parseDocument: jest.fn(),
  });
  return { dependencies, resolvers, authorizeGroup, tools };
}

it('recognizes only registered FileX read and action capabilities', () => {
  expect(isFilexCapabilityToolName('leaf_filex_read')).toBe(true);
  expect(isFilexCapabilityToolName('leaf_filex_create_file')).toBe(true);
  expect(isFilexCapabilityToolName('browser')).toBe(false);
  expect(isFilexCapabilityToolName('leaf_filex_unknown')).toBe(false);
  expect(isFilexCapabilityToolName(undefined)).toBe(false);
});

it('discovers five real schemas after verifying the authorized project', async () => {
  const t = setup();
  expect(t.resolvers.size).toBe(5);
  for (const resolve of t.resolvers.values()) {
    const descriptor = await resolve('764');
    expect(descriptor).toEqual(
      expect.objectContaining({
        groupId: '764',
        parameters: expect.any(Object),
        tool: expect.stringMatching(/^leaf_filex_/),
      }),
    );
    expect(JSON.stringify(descriptor)).not.toContain('backend-secret');
    expect(JSON.stringify(descriptor)).not.toMatch(/tokenEnv|serverUrl|Authorization/);
  }
  expect(t.dependencies.fetcher).not.toHaveBeenCalled();
});

it('registers scoped write and status tools only when the runtime supplies the operation service', async () => {
  const t = setup();
  const outcome: FilexOperationOutcome = { status: 'pending', operationId: 7 };
  const operations: FilexOperations = {
    execute: jest.fn().mockResolvedValue(outcome),
    status: jest.fn().mockResolvedValue(outcome),
  };
  const invokeAction = jest.fn().mockResolvedValue(outcome);
  const tools = createFilexCapabilityTools({
    dependencies: t.dependencies,
    request: { user: { _id: 'employee', role: 'USER' } } as unknown as FilexActorRequest,
    authorizeGroup: t.authorizeGroup,
    resolvers: t.resolvers,
    maxResultChars: 64000,
    parseDocument: jest.fn(),
    operations,
    invokeAction,
  });
  expect(tools.map(({ name }) => name)).toEqual(
    expect.arrayContaining([
      'leaf_filex_copy',
      'leaf_filex_move',
      'leaf_filex_delete',
      'leaf_filex_create_folder',
      'leaf_filex_operation_status',
    ]),
  );
  const copy = tools.find(({ name }) => name === 'leaf_filex_copy')!;
  expect(
    JSON.parse(String(await copy.invoke({ groupId: '764', path: 'report.txt', target: '' }))),
  ).toEqual({
    success: true,
    data: outcome,
  });
  expect(invokeAction).toHaveBeenCalledWith('copy', {
    groupId: '764',
    path: 'report.txt',
    target: '',
  });
  await expect(t.resolvers.get('rc.filex.documents.copy')!('764')).resolves.toEqual(
    expect.objectContaining({
      id: 'rc.filex.documents.copy',
      verification: 'human_approval_and_provider_identity_acl_rechecked_on_invocation',
    }),
  );
});

it.each([undefined, [], ['764', '315'], ['315']])(
  'rejects non-single or different conversation scopes %j',
  (groups) => {
    expect(() =>
      requireFilexConversationGroup({ type: 'single', groupIds: groups }, '764'),
    ).toThrow(FoundationError);
  },
);

it('accepts only the current single conversation Group', () => {
  expect(() =>
    requireFilexConversationGroup({ type: 'single', groupIds: ['764'] }, '764'),
  ).not.toThrow();
});

it('rejects an all-group conversation even when it currently contains one Group', () => {
  expect(() =>
    requireFilexConversationGroup({ type: 'all-group', groupIds: ['764'] }, '764'),
  ).toThrow(FoundationError);
});

it('rejects a different Group at discovery rather than sharing an employee binding', async () => {
  const t = setup();
  const resolve = t.resolvers.get('rc.filex.documents.list')!;
  await expect(resolve('315')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(t.dependencies.fetcher).not.toHaveBeenCalled();
});

it('rechecks authority when a previously discovered tool is invoked', async () => {
  const t = setup();
  await t.resolvers.get('rc.filex.documents.list')!('764');
  t.authorizeGroup.mockRejectedValue(new FoundationError('PERMISSION_DENIED'));
  const result = await t.tools[0].invoke({ groupId: '764', path: '' });
  expect(JSON.parse(String(result))).toEqual({ success: false, code: 'PERMISSION_DENIED' });
  expect(t.dependencies.fetcher).not.toHaveBeenCalled();
});

it('withholds discovery when the authenticated FileX email is missing', async () => {
  const t = setup();
  jest.mocked(t.dependencies.resolvePrincipal).mockResolvedValue({
    tenantId: 'tenant',
    riverUserId: 'employee',
    email: '',
  });
  await expect(t.resolvers.get('rc.filex.documents.read')!('764')).rejects.toMatchObject({
    code: 'PERMISSION_DENIED',
  });
});

it('keeps all five tools discoverable with their request-bound execution callbacks', async () => {
  const t = setup();
  const response = {};
  bindLeafExecutionTools(response, 'assistant', t.tools);
  const discovery = discoverLeafTools(t.tools);
  const search = discovery.tools.find((tool) => tool.name === 'tool_search');
  expect(search).toBeDefined();
  for (const tool of t.tools) {
    expect(discovery.registry.get(tool.name)?.defer_loading).toBe(true);
    expect(JSON.stringify(await search!.invoke({ query: tool.name }))).toContain(tool.name);
    expect(resolveLeafExecutionTools(response, 'leaf', 'assistant', [tool.name])).toEqual([tool]);
  }
  t.authorizeGroup.mockRejectedValue(new FoundationError('PERMISSION_DENIED'));
  const [executor] = resolveLeafExecutionTools(response, 'leaf', 'assistant', ['leaf_filex_list']);
  expect(JSON.parse(String(await executor.invoke({ groupId: '764' })))).toEqual({
    success: false,
    code: 'PERMISSION_DENIED',
  });
  expect(resolveLeafExecutionTools(response, 'leaf', 'another-agent', ['leaf_filex_list'])).toEqual(
    [],
  );
  expect(t.dependencies.fetcher).not.toHaveBeenCalled();
});
