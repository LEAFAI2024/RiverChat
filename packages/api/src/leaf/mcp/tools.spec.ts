import { z } from 'zod';
import type { AuthContext } from '../foundation/types';
import type { RemoteInput } from './tools';
import {
  authorizeWikiRemoteTool,
  createLeafRemoteTools,
  LeafRemoteClient,
  remoteDefinitions,
  remoteWriteNames,
  wikiToolActions,
} from './tools';
import wikiCatalog from './wiki.json';
import pmsCatalog from './pms.json';

const pmsEndpoint = 'https://pms.unit.test/pms/mcp/ai-tools';
const wikiEndpoint = 'https://wiki.unit.test/api/ai/sop/mcp';
const ownerAuthContext: AuthContext = {
  tenantId: 'unit-tenant',
  riverUserId: 'unit-river-user',
  leafUserId: '42',
  sessionId: 'unit-session',
};
const exactWorkOrder = JSON.stringify({
  item: {
    id_work_order: 1016,
    id_group: 764,
    title: 'Fixture inspection',
    status: 'pending',
    priority: 'normal',
    created_by_name: 'System',
    content: 'Inspect the fixture',
    entry_date: '2026-10-07 09:30:00',
    date: null,
    due_date: null,
  },
});

const fixtures: Array<[string, RemoteInput['arguments']]> = [
  ['get_ai_task_details', { ai_tasks_id: '17' }],
  ['update_ai_task', { ai_tasks_id: '17', status: 'inprogress' }],
  ['update_ai_subtask', { ai_subtasks_id: '21', parent_ai_tasks_id: '17', status: 'inprogress' }],
  ['get_users_by_group', { for_work_order_assignee: 1, limit: 200 }],
  ['get_main_category', {}],
  ['get_feedback_category', {}],
  ['create_category', { category: { category_name: 'Unit fixture category' } }],
  ['update_category', { id_category: 7, category: { category_name: 'Unit fixture update' } }],
  ['get_vendors_by_group', {}],
  ['get_vendor_users_by_vendor', { id_vendor: 9 }],
  ['get_work_orders', {}],
  ['create_work_order', { title: 'Unit fixture inspection' }],
  ['update_work_order', { id_work_order: '1016', title: 'Unit fixture update' }],
  ['get_work_order_assignees', { id_work_order: 1016 }],
  ['assign_work_order_assignees', { id_work_order: 1016, user_ids: [42] }],
  [
    'create_facility_booking',
    {
      id_item: 3,
      start_time: '2026-10-07 10:00:00',
      end_time: '2026-10-07 11:00:00',
    },
  ],
  ['update_facility_booking', { id_booking: '8', booking: { title: 'Unit fixture update' } }],
  ['sop_list_tree', {}],
  ['sop_read_file', { path: 'UnitFixture/readme.txt' }],
  ['sop_write_file', { path: 'UnitFixture/readme.txt', data: 'Unit fixture content' }],
  ['sop_create_file', { path: 'UnitFixture/new.txt' }],
  ['sop_create_folder', { dir: 'UnitFixture' }],
  ['sop_delete_file', { path: 'UnitFixture/readme.txt' }],
  ['sop_list_masters', {}],
  ['sop_create_master', { type: 'unit-fixture' }],
  ['sop_get_manifest', {}],
  ['sop_changes_since', {}],
  ['sop_smartio_list_forms', {}],
  ['sop_smartio_get_form', { thread_id: 'unit-thread', form_id: 'unit-form' }],
  [
    'sop_smartio_submit_form',
    { thread_id: 'unit-thread', form_id: 'unit-form', data: { inspection: 'Unit fixture' } },
  ],
  ['sop_smartio_list_submissions', {}],
  [
    'sop_smartio_get_submission',
    { thread_id: 'unit-thread', form_id: 'unit-form', submission_id: 'unit-submission' },
  ],
  ['sop_smartio_list_tasks', {}],
  ['sop_smartio_get_task', { task_id: 'unit-task' }],
  [
    'sop_smartio_update_form_layout',
    { thread_id: 'unit-thread', form_id: 'unit-form', layout_html: '<div>Unit fixture</div>' },
  ],
  ['sop_smartio_complete_task', { task_id: 'unit-task' }],
];

function toolName(remote: string): string {
  return remote.startsWith('sop_') ? `leaf_${remote}` : `leaf_pms_${remote}`;
}

function fixture(remote: string): RemoteInput {
  const entry = fixtures.find(([name]) => name === remote);
  if (!entry) throw new Error(`Missing explicit unit fixture: ${remote}`);
  return { groupId: '764', arguments: { ...entry[1] } };
}

const requestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.string(),
  method: z.literal('tools/call'),
  params: z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) }),
});

function request(init?: RequestInit) {
  return requestSchema.parse(JSON.parse(String(init?.body)));
}

interface HttpFixture {
  text: string;
  rawBody?: string;
  noBody?: boolean;
  status?: number;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  id?: string | number | null;
  jsonrpc?: string;
  error?: { code: number; message: string };
}

function mockHttp(...responses: HttpFixture[]) {
  let index = 0;
  const fetchMock = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const rpc = request(init);
    const response = responses[index++];
    if (!response) throw new Error(`Unexpected external HTTP call: ${rpc.params.name}`);
    return new Response(
      response.noBody
        ? null
        : (response.rawBody ??
          JSON.stringify({
            jsonrpc: response.jsonrpc ?? '2.0',
            id: response.id === undefined ? rpc.id : response.id,
            ...(response.error ? { error: response.error } : {}),
            result: {
              ...(response.isError === undefined ? {} : { isError: response.isError }),
              ...(response.structuredContent === undefined
                ? {}
                : { structuredContent: response.structuredContent }),
              content: [{ type: 'text', text: response.text }],
            },
          })),
      {
        status: response.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  });
  return Object.assign(fetchMock, { preconnect: jest.fn() });
}

function client(fetchMock: ReturnType<typeof mockHttp>, token?: string, wikiApiToken?: string) {
  return new LeafRemoteClient(
    pmsEndpoint,
    wikiEndpoint,
    () => token,
    fetchMock,
    () => wikiApiToken,
  );
}

function sent(fetchMock: ReturnType<typeof mockHttp>) {
  return fetchMock.mock.calls.map(([, init]) => request(init).params);
}

const requiredFields = [
  ...pmsCatalog.filter((entry) => entry.name !== 'get_ai_tasks'),
  ...wikiCatalog.filter(
    (entry) =>
      ![
        'sop_list_errors',
        'sop_get_error',
        'sop_resolve_error',
        'sop_smartio_crop_to_form',
      ].includes(entry.name),
  ),
].flatMap((entry) => {
  const required = 'required' in entry.inputSchema ? entry.inputSchema.required : [];
  if (!required) return [];
  return required
    .filter((field) => field !== 'id_group' && field !== 'group_id')
    .filter((field) => !(entry.name === 'create_facility_booking' && field === 'id_user'))
    .map((field) => ({ remote: entry.name, field }));
});

describe('additional PMS and Wiki tool definitions', () => {
  test('maps every Wiki tool to an independent CRUD role action', () => {
    const expected = new Map([
      ['sop_list_tree', 'READ'],
      ['sop_read_file', 'READ'],
      ['sop_write_file', 'UPDATE'],
      ['sop_create_file', 'CREATE'],
      ['sop_create_folder', 'CREATE'],
      ['sop_delete_file', 'DELETE'],
      ['sop_list_masters', 'READ'],
      ['sop_create_master', 'CREATE'],
      ['sop_list_errors', 'READ'],
      ['sop_get_error', 'READ'],
      ['sop_get_manifest', 'READ'],
      ['sop_changes_since', 'READ'],
      ['sop_resolve_error', 'UPDATE'],
      ['sop_smartio_crop_to_form', 'CREATE'],
      ['sop_smartio_list_forms', 'READ'],
      ['sop_smartio_get_form', 'READ'],
      ['sop_smartio_submit_form', 'CREATE'],
      ['sop_smartio_list_submissions', 'READ'],
      ['sop_smartio_get_submission', 'READ'],
      ['sop_smartio_list_tasks', 'READ'],
      ['sop_smartio_get_task', 'READ'],
      ['sop_smartio_update_form_layout', 'UPDATE'],
      ['sop_smartio_complete_task', 'UPDATE'],
    ]);
    expect(wikiToolActions).toEqual(Object.fromEntries(expected));
    expect(Object.keys(wikiToolActions)).toHaveLength(wikiCatalog.length);
    for (const [remote, action] of expected) {
      const exposed = ![
        'sop_list_errors',
        'sop_get_error',
        'sop_resolve_error',
        'sop_smartio_crop_to_form',
      ].includes(remote);
      expect(remoteWriteNames.includes(toolName(remote))).toBe(exposed && action !== 'READ');
    }
  });

  test('authorizes Wiki tools only against LEAF_WIKI and fails closed for unknown tools', async () => {
    const authorize = jest.fn().mockResolvedValue(undefined);
    await authorizeWikiRemoteTool(authorize, 'sop_read_file');
    expect(authorize).toHaveBeenCalledWith('LEAF_WIKI', 'READ');
    await authorizeWikiRemoteTool(authorize, 'sop_delete_file');
    expect(authorize).toHaveBeenLastCalledWith('LEAF_WIKI', 'DELETE');
    await expect(authorizeWikiRemoteTool(authorize, 'get_work_orders')).rejects.toMatchObject({
      code: 'WIKI_TOOL_FEATURE_POLICY_REQUIRED',
    });
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  test('publishes only scoped definitions while retaining the official catalogs', () => {
    expect(pmsCatalog).toHaveLength(18);
    expect(wikiCatalog).toHaveLength(23);
    expect(remoteDefinitions).toHaveLength(37);
    expect(new Set(remoteDefinitions.map(({ name }) => name)).size).toBe(37);
    expect(remoteDefinitions.filter(({ wiki }) => wiki)).toHaveLength(20);
    expect(remoteDefinitions.filter(({ wiki }) => !wiki)).toHaveLength(17);
    expect(new Set(remoteDefinitions.map(({ remote }) => remote))).toEqual(
      new Set([...fixtures.map(([remote]) => remote), 'sop_smartio_list_library_artifacts']),
    );
    expect(
      createLeafRemoteTools(async () => {
        throw new Error('Definition-only test');
      }).map(({ name }) => name),
    ).toEqual(remoteDefinitions.map(({ name }) => name));
  });

  test('creates tools from a selected source definition set', () => {
    const wiki = remoteDefinitions.filter((definition) => definition.wiki);
    const pms = remoteDefinitions.filter((definition) => !definition.wiki);
    const invoke = jest.fn();
    expect(createLeafRemoteTools(invoke, wiki).map((tool) => tool.name)).toEqual(
      wiki.map((definition) => definition.name),
    );
    expect(createLeafRemoteTools(invoke, pms).map((tool) => tool.name)).toEqual(
      pms.map((definition) => definition.name),
    );
    expect(createLeafRemoteTools(invoke, [])).toHaveLength(0);
  });

  test('uses Wiki without a PMS endpoint and blocks PMS calls before transport', async () => {
    const fetchMock = mockHttp({ text: '[]' });
    const remote = new LeafRemoteClient(undefined, wikiEndpoint, () => 'unit-token', fetchMock);
    await remote.call('leaf_sop_list_tree', fixture('sop_list_tree'), ownerAuthContext);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(wikiEndpoint);
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer unit-token',
    });
    await expect(
      remote.call('leaf_pms_get_main_category', fixture('get_main_category'), ownerAuthContext),
    ).rejects.toMatchObject({ code: 'MCP_ENDPOINT_NOT_CONFIGURED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('uses PMS without a Wiki endpoint or Wiki credentials', async () => {
    const fetchMock = mockHttp({ text: '[]' });
    const remote = new LeafRemoteClient(pmsEndpoint, undefined, () => 'unit-token', fetchMock);
    await remote.call('leaf_pms_get_main_category', fixture('get_main_category'), ownerAuthContext);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(pmsEndpoint);
    expect(fetchMock.mock.calls[0][1]?.headers).not.toHaveProperty('Authorization');
    await expect(
      remote.call('leaf_sop_list_tree', fixture('sop_list_tree'), ownerAuthContext),
    ).rejects.toMatchObject({ code: 'MCP_ENDPOINT_NOT_CONFIGURED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('rejects invalid configured endpoints and never calls an unconfigured source', async () => {
    const fetchMock = mockHttp();
    expect(
      () =>
        new LeafRemoteClient(
          'http://pms.unit.test/pms/mcp/ai-tools',
          undefined,
          () => undefined,
          fetchMock,
        ),
    ).toThrow('INVALID_MCP_ENDPOINT');
    expect(
      () =>
        new LeafRemoteClient(undefined, 'https://wiki.unit.test/wrong', () => undefined, fetchMock),
    ).toThrow('INVALID_MCP_ENDPOINT');
    const remote = new LeafRemoteClient(undefined, undefined, () => undefined, fetchMock);
    await expect(
      remote.call('leaf_sop_list_tree', fixture('sop_list_tree'), ownerAuthContext),
    ).rejects.toMatchObject({ code: 'MCP_ENDPOINT_NOT_CONFIGURED' });
    await expect(
      remote.call('leaf_pms_get_main_category', fixture('get_main_category'), ownerAuthContext),
    ).rejects.toMatchObject({ code: 'MCP_ENDPOINT_NOT_CONFIGURED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each(['sop_list_errors', 'sop_get_error', 'sop_resolve_error', 'sop_smartio_crop_to_form'])(
    '%s is not registered when the current bridge cannot scope it',
    (remote) => {
      expect(remoteDefinitions.some((definition) => definition.remote === remote)).toBe(false);
      expect(remoteWriteNames).not.toContain(toolName(remote));
    },
  );

  test.each(fixtures)('%s accepts its explicit required-field fixture', (remote, args) => {
    const definition = remoteDefinitions.find(({ name }) => name === toolName(remote));
    expect(definition).toBeDefined();
    expect(definition?.schema.safeParse({ groupId: '764', arguments: args }).success).toBe(true);
    if (definition?.wiki) expect(definition.permission).toBeUndefined();
    else expect(definition?.permission?.capability).toBe(definition?.mutation ? 'execute' : 'read');
    expect(remoteWriteNames.includes(toolName(remote))).toBe(definition?.mutation);
  });

  test.each(['get_users_by_group', 'sop_read_file'] as const)(
    '%s requires an explicit authorized Group context and does not default one',
    (remote) => {
      const definition = remoteDefinitions.find(({ name }) => name === toolName(remote));
      if (!definition) throw new Error(`Missing ${remote} definition`);
      const args = fixture(remote).arguments;
      expect(definition.schema.safeParse({ arguments: args }).success).toBe(false);
      expect(definition.schema.safeParse({ groupId: '0', arguments: args }).success).toBe(false);
    },
  );

  test.each([
    ['get_users_by_group', 'id_group', 764],
    ['get_work_orders', 'id_group', 764],
    ['create_work_order', 'ai_subtasks_id', 17],
    ['assign_work_order_assignees', 'by_id_user', 42],
    ['create_facility_booking', 'id_user', 42],
    ['sop_read_file', 'group_id', 764],
    ['sop_smartio_submit_form', 'user_id', '42'],
    ['sop_smartio_submit_form', 'group_id', '764'],
  ] as const)('%s does not expose assistant-supplied identity field %s', (remote, field, value) => {
    const definition = remoteDefinitions.find(({ name }) => name === toolName(remote));
    if (!definition) throw new Error(`Missing ${remote} definition`);
    const args = { ...fixture(remote).arguments, [field]: value };
    expect(definition.schema.safeParse({ groupId: '764', arguments: args }).success).toBe(false);
  });

  test.each(['create_category', 'update_category'] as const)(
    '%s does not expose nested assistant-supplied Group identity',
    (remote) => {
      const definition = remoteDefinitions.find(({ name }) => name === toolName(remote));
      if (!definition) throw new Error(`Missing ${remote} definition`);
      const args = {
        ...fixture(remote).arguments,
        category: { category_name: 'Unit fixture', id_group: 764 },
      };
      expect(definition.schema.safeParse({ groupId: '764', arguments: args }).success).toBe(false);
    },
  );

  test.each(requiredFields)(
    '$remote rejects missing $field before HTTP',
    async ({ remote, field }) => {
      const input = fixture(remote);
      delete input.arguments[field];
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock, 'unit-fixture-token').call(toolName(remote), input, ownerAuthContext),
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each(requiredFields)(
    '$remote rejects null $field before HTTP',
    async ({ remote, field }) => {
      const input = fixture(remote);
      input.arguments[field] = null;
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock, 'unit-fixture-token').call(toolName(remote), input, ownerAuthContext),
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('Wiki missing credential guards', () => {
  test.each(fixtures.filter(([remote]) => remote.startsWith('sop_')))(
    '%s refuses a missing token without any HTTP',
    async (remote) => {
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock).call(toolName(remote), fixture(remote), ownerAuthContext),
      ).rejects.toThrow('WIKI_MCP_TOKEN_NOT_CONFIGURED');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test('returns explicit failure through the actual tool wrapper without HTTP', async () => {
    const fetchMock = mockHttp();
    const remoteClient = client(fetchMock);
    const tools = createLeafRemoteTools((name, input) =>
      remoteClient.call(name, input, ownerAuthContext),
    );
    const write = tools.find(({ name }) => name === 'leaf_sop_write_file');
    if (!write) throw new Error('Missing Wiki write definition');
    expect(JSON.parse(await write.invoke(fixture('sop_write_file')))).toEqual({
      success: false,
      code: 'WIKI_MCP_TOKEN_NOT_CONFIGURED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('also refuses an empty token before HTTP', async () => {
    const fetchMock = mockHttp();
    await expect(
      client(fetchMock, '').call('leaf_sop_list_tree', fixture('sop_list_tree'), ownerAuthContext),
    ).rejects.toThrow('WIKI_MCP_TOKEN_NOT_CONFIGURED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('lists current-Group library forms and returns only safe metadata', async () => {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = new URL(String(url));
      expect(parsed.pathname).toBe('/api/ai/sop/smart-io/artifacts');
      expect(parsed.searchParams.get('group_id')).toBe('764');
      expect(parsed.searchParams.get('group_match')).toBe('assigned_or_shared');
      expect(init?.method).toBe('GET');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer wiki-api-token');
      expect(new Headers(init?.headers).get('token')).toBeNull();
      return new Response(
        JSON.stringify({
          ok: true,
          status: 200,
          artifacts: [
            {
              id: 11,
              name: 'Vendor Staff Registration Form',
              group_id: null,
              visible_to_groups: ['764'],
              description: 'Vendor contact details',
              form_type: 'registration',
              fields: [
                {
                  name: 'company',
                  label: 'Registered company name',
                  type: 'text',
                  required: true,
                  help_text: 'Enter the registered business name',
                  internal_id: 'must-not-leak',
                },
                { field_name: 'contact', display_name: 'Contact person', input_type: 'text' },
              ],
              source_thread_id: 'thread-1',
              source_form_id: 'form-1',
              owner_email: 'private@example.invalid',
              share_token: 'never-return-this',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as jest.MockedFunction<typeof fetch>;
    const remoteClient = new LeafRemoteClient(
      pmsEndpoint,
      wikiEndpoint,
      () => 'wiki-mcp-token',
      fetchMock,
      () => 'wiki-api-token',
    );
    const result = await remoteClient.call(
      'leaf_sop_smartio_list_library_artifacts',
      { groupId: '764', arguments: {} },
      ownerAuthContext,
    );
    expect(result).toMatchObject({
      sourceCompleteness: 'unknown',
      result: [
        {
          id: '11',
          name: 'Vendor Staff Registration Form',
          fieldCount: 2,
          fields: [
            {
              name: 'company',
              label: 'Registered company name',
              type: 'text',
              required: true,
              description: 'Enter the registered business name',
            },
            { name: 'contact', label: 'Contact person', type: 'text' },
          ],
          sourceThreadId: 'thread-1',
          sourceFormId: 'form-1',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('private@example.invalid');
    expect(JSON.stringify(result)).not.toContain('never-return-this');
    expect(JSON.stringify(result)).not.toContain('must-not-leak');
  });

  test('fails closed without the Wiki REST token and on an out-of-scope artifact', async () => {
    const unusedFetch = jest.fn() as unknown as jest.MockedFunction<typeof fetch>;
    const noToken = new LeafRemoteClient(pmsEndpoint, wikiEndpoint, () => undefined, unusedFetch);
    await expect(
      noToken.call(
        'leaf_sop_smartio_list_library_artifacts',
        { groupId: '764', arguments: {} },
        ownerAuthContext,
      ),
    ).rejects.toMatchObject({ code: 'WIKI_API_TOKEN_NOT_CONFIGURED' });
    expect(unusedFetch).not.toHaveBeenCalled();

    const outOfScope = new LeafRemoteClient(
      pmsEndpoint,
      wikiEndpoint,
      () => undefined,
      jest.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: true,
              artifacts: [{ id: 1, name: 'Other group form', group_id: 765 }],
            }),
            { status: 200 },
          ),
      ) as unknown as jest.MockedFunction<typeof fetch>,
      () => 'wiki-api-token',
    );
    await expect(
      outOfScope.call(
        'leaf_sop_smartio_list_library_artifacts',
        { groupId: '764', arguments: {} },
        ownerAuthContext,
      ),
    ).rejects.toMatchObject({ code: 'WIKI_RESOURCE_SCOPE_NOT_VERIFIED' });
  });
});

describe('Wiki mocked-source contract scope guards with an explicit unit-only token', () => {
  test.each(['sop_write_file', 'sop_create_file', 'sop_delete_file'])(
    '%s rejects assistant-supplied Group identity with zero HTTP',
    async (remote) => {
      const input = fixture(remote);
      input.arguments.group_id = 765;
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock, 'unit-fixture-token').call(toolName(remote), input, ownerAuthContext),
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each(['sop_smartio_list_forms', 'sop_smartio_list_submissions'])(
    '%s uses the authorized string Group without forcing a limit',
    async (remote) => {
      const fetchMock = mockHttp({ text: '[]' });
      await client(fetchMock, 'unit-fixture-token').call(
        toolName(remote),
        fixture(remote),
        ownerAuthContext,
      );
      expect(sent(fetchMock)).toEqual([{ name: remote, arguments: { group_id: '764' } }]);
    },
  );

  test('lists unfiltered tasks but only returns tasks linked to forms in the authorized Group', async () => {
    const ownTask = {
      task_id: 'unit-task',
      thread_id: 'unit-thread',
      form_id: 'unit-form',
      status: 'open',
      description: 'Update the inspection form',
    };
    const fetchMock = mockHttp(
      { text: JSON.stringify([formOwnerRow]) },
      {
        text: JSON.stringify([
          ownTask,
          {
            task_id: 'foreign-task',
            thread_id: 'foreign-thread',
            form_id: 'foreign-form',
            status: 'open',
          },
        ]),
        structuredContent: {
          tasks: [
            ownTask,
            {
              task_id: 'foreign-task',
              thread_id: 'foreign-thread',
              form_id: 'foreign-form',
              status: 'open',
            },
          ],
        },
      },
    );

    const result = await client(fetchMock, 'unit-fixture-token').call(
      toolName('sop_smartio_list_tasks'),
      fixture('sop_smartio_list_tasks'),
      ownerAuthContext,
    );

    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
      { name: 'sop_smartio_list_tasks', arguments: {} },
    ]);
    expect(result).toMatchObject({
      sourceTool: 'sop_smartio_list_tasks',
      groupId: '764',
      sourceCompleteness: 'unknown',
      result: { content: [{ type: 'text', text: JSON.stringify([ownTask]) }] },
    });
    expect(JSON.stringify(result)).not.toContain('foreign-task');
  });

  test('does not return task results when the Group form inventory may be truncated', async () => {
    const forms = Array.from({ length: 500 }, (_, index) => ({
      thread_id: `unit-thread-${index}`,
      form_id: `unit-form-${index}`,
      group_id: '764',
    }));
    const fetchMock = mockHttp({ text: JSON.stringify(forms) });

    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_list_tasks'),
        fixture('sop_smartio_list_tasks'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
    ]);
  });

  test.each([
    { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '765' },
    { thread_id: 'unit-thread', form_id: 'unit-form' },
    { form_id: 'unit-form', group_id: '764' },
    { thread_id: 'unit-thread', group_id: '764' },
  ])('list_forms rejects a row without verified Group-owned form identity: %j', async (row) => {
    const fetchMock = mockHttp({ text: JSON.stringify(row) });
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_list_forms'),
        fixture('sop_smartio_list_forms'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764' } },
    ]);
  });

  test.each([{ thread_id: 'unit-thread' }, { form_id: 'unit-form' }])(
    'list_submissions rejects an incomplete form pair before HTTP: %j',
    async (pair) => {
      const input = fixture('sop_smartio_list_submissions');
      Object.assign(input.arguments, pair);
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_list_submissions'),
          input,
          ownerAuthContext,
        ),
      ).rejects.toThrow('MCP_ARGUMENTS_INVALID');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each([
    { thread_id: ['unit-thread'], form_id: 'unit-form' },
    { thread_id: 'unit-thread', form_id: { value: 'unit-form' } },
  ])('list_submissions rejects malformed form identifiers before HTTP: %j', async (pair) => {
    const input = fixture('sop_smartio_list_submissions');
    Object.assign(input.arguments, pair);
    const fetchMock = mockHttp();
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_list_submissions'),
        input,
        ownerAuthContext,
      ),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('single-form submissions require exact owner metadata before reading submissions', async () => {
    const input = fixture('sop_smartio_list_submissions');
    Object.assign(input.arguments, { thread_id: 'unit-thread', form_id: 'unit-form' });
    const fetchMock = mockHttp(
      { text: JSON.stringify(formOwnerRow) },
      {
        text: JSON.stringify({
          thread_id: 'unit-thread',
          form_id: 'unit-form',
          group_id: '764',
          submission_id: 'unit-submission',
        }),
      },
    );
    await client(fetchMock, 'unit-fixture-token').call(
      toolName('sop_smartio_list_submissions'),
      input,
      ownerAuthContext,
    );
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
      {
        name: 'sop_smartio_list_submissions',
        arguments: { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '764' },
      },
    ]);
  });

  test.each([
    {
      forms: [
        { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '764' },
        { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '764' },
      ],
    },
    { forms: [{ thread_id: 'unit-thread', form_id: 'unit-form' }] },
    { forms: [{ thread_id: ['unit-thread'], form_id: 'unit-form', group_id: '764' }] },
  ])(
    'single-form submissions reject duplicate or incomplete mocked form metadata: %j',
    async ({ forms }) => {
      const input = fixture('sop_smartio_list_submissions');
      Object.assign(input.arguments, { thread_id: 'unit-thread', form_id: 'unit-form' });
      const fetchMock = mockHttp({ text: JSON.stringify(forms) });
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_list_submissions'),
          input,
          ownerAuthContext,
        ),
      ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      expect(sent(fetchMock)).toHaveLength(1);
    },
  );

  test('single-form submissions deny foreign-owned forms regardless of undocumented share metadata', async () => {
    const input = fixture('sop_smartio_list_submissions');
    Object.assign(input.arguments, { thread_id: 'unit-thread', form_id: 'unit-form' });
    for (const sourceForm of [
      { ...formOwnerRow, group_id: '765', shared_with_groups: ['764'] },
      { ...formOwnerRow, group_id: '765', shared_with_groups: ['764', { id: '764' }] },
      { ...formOwnerRow, group_id: '765', shared_with_groups: ['766'] },
      { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '765' },
    ]) {
      const deniedFetch = mockHttp({ text: JSON.stringify(sourceForm) });
      await expect(
        client(deniedFetch, 'unit-fixture-token').call(
          toolName('sop_smartio_list_submissions'),
          input,
          ownerAuthContext,
        ),
      ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      expect(sent(deniedFetch)).toEqual([
        { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
      ]);
    }
  });

  test.each([
    { thread_id: 'other-thread', form_id: 'unit-form', group_id: '764' },
    { thread_id: 'unit-thread', form_id: ['unit-form'], group_id: '764' },
    { thread_id: 'unit-thread', form_id: 'unit-form' },
  ])(
    'single-form submissions fail closed on mismatched or missing submission metadata: %j',
    async (row) => {
      const input = fixture('sop_smartio_list_submissions');
      Object.assign(input.arguments, { thread_id: 'unit-thread', form_id: 'unit-form' });
      const fetchMock = mockHttp(
        { text: JSON.stringify(formOwnerRow) },
        { text: JSON.stringify(row) },
      );
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_list_submissions'),
          input,
          ownerAuthContext,
        ),
      ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      expect(sent(fetchMock)).toHaveLength(2);
    },
  );

  test('aggregate submissions verify every exact pair against owner metadata', async () => {
    const fetchMock = mockHttp(
      {
        text: JSON.stringify([
          {
            thread_id: 'unit-thread',
            form_id: 'unit-form',
            group_id: '764',
            form_group_id: '764',
          },
          {
            thread_id: 'shared-thread',
            form_id: 'shared-form',
            group_id: '764',
            form_group_id: '764',
          },
        ]),
      },
      {
        text: JSON.stringify([
          formOwnerRow,
          {
            thread_id: 'shared-thread',
            form_id: 'shared-form',
            group_id: '764',
          },
        ]),
      },
    );
    const result = await client(fetchMock, 'unit-fixture-token').call(
      toolName('sop_smartio_list_submissions'),
      fixture('sop_smartio_list_submissions'),
      ownerAuthContext,
    );
    expect(sent(fetchMock).map(({ name }) => name)).toEqual([
      'sop_smartio_list_submissions',
      'sop_smartio_list_forms',
    ]);
    expect(result).toMatchObject({ sourceTool: 'sop_smartio_list_submissions', groupId: '764' });
  });

  test.each([
    { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '764', form_group_id: '765' },
    { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '764' },
  ])('aggregate submissions reject missing or conflicting form owner metadata: %j', async (row) => {
    const fetchMock = mockHttp({ text: JSON.stringify(row) });
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_list_submissions'),
        fixture('sop_smartio_list_submissions'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_list_submissions', arguments: { group_id: '764' } },
    ]);
  });

  test.each([
    {
      submissions: [
        {
          thread_id: 'foreign-thread',
          form_id: 'foreign-form',
          group_id: '764',
          form_group_id: '764',
        },
      ],
      forms: [
        {
          thread_id: 'foreign-thread',
          form_id: 'foreign-form',
          group_id: '765',
          shared_with_groups: [],
        },
      ],
    },
    {
      submissions: [
        {
          thread_id: 'foreign-thread',
          form_id: 'foreign-form',
          group_id: '764',
          form_group_id: '764',
        },
      ],
      forms: [
        {
          thread_id: 'foreign-thread',
          form_id: 'foreign-form',
          group_id: '765',
          shared_with_groups: ['764', { id: '764' }],
        },
      ],
    },
    {
      submissions: [
        {
          thread_id: 'missing-thread',
          form_id: 'missing-form',
          group_id: '764',
          form_group_id: '764',
        },
      ],
      forms: [],
    },
  ])(
    'aggregate submissions deny foreign, unlisted, or malformed-share metadata: %j',
    async ({ submissions, forms }) => {
      const fetchMock = mockHttp(
        { text: JSON.stringify(submissions) },
        { text: JSON.stringify(forms) },
      );
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_list_submissions'),
          fixture('sop_smartio_list_submissions'),
          ownerAuthContext,
        ),
      ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      expect(sent(fetchMock).map(({ name }) => name)).toEqual([
        'sop_smartio_list_submissions',
        'sop_smartio_list_forms',
      ]);
    },
  );

  test.each(['single', 'aggregate'])(
    '%s submissions fail closed when list_forms reaches its undocumented completeness limit',
    async (mode) => {
      const forms = Array.from({ length: 500 }, (_, index) => ({
        thread_id: `thread-${index}`,
        form_id: `form-${index}`,
        group_id: '764',
      }));
      if (mode === 'single') {
        forms[0] = { thread_id: 'unit-thread', form_id: 'unit-form', group_id: '764' };
      }
      const responses =
        mode === 'single'
          ? [{ text: JSON.stringify(forms) }]
          : [
              {
                text: JSON.stringify({
                  thread_id: 'unit-thread',
                  form_id: 'unit-form',
                  group_id: '764',
                }),
              },
              { text: JSON.stringify(forms) },
            ];
      const input = fixture('sop_smartio_list_submissions');
      if (mode === 'single') {
        Object.assign(input.arguments, { thread_id: 'unit-thread', form_id: 'unit-form' });
      }
      const fetchMock = mockHttp(...responses);
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_list_submissions'),
          input,
          ownerAuthContext,
        ),
      ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    },
  );

  test.each([
    { thread_id: 'thread-without-form', group_id: '764' },
    { thread_id: ['malformed-thread'], form_id: 'form', group_id: '764' },
    { thread_id: 'thread', form_id: { value: 'malformed-form' }, group_id: '764' },
    { thread_id: 'thread', form_id: 'form' },
  ])('aggregate submissions fail closed on a missing or malformed pair/scope: %j', async (row) => {
    const fetchMock = mockHttp({ text: JSON.stringify(row) });
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_list_submissions'),
        fixture('sop_smartio_list_submissions'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toHaveLength(1);
  });

  const formOwnerRow = {
    thread_id: 'unit-thread',
    form_id: 'unit-form',
    group_id: '764',
    shared_with_groups: ['765'],
  };

  test('get_form rejects a mocked source payload whose exact pair differs from the request', async () => {
    const fetchMock = mockHttp(
      { text: JSON.stringify(formOwnerRow) },
      { text: JSON.stringify({ thread_id: 'other-thread', form_id: 'unit-form' }) },
    );
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_get_form'),
        fixture('sop_smartio_get_form'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
      {
        name: 'sop_smartio_get_form',
        arguments: { thread_id: 'unit-thread', form_id: 'unit-form' },
      },
    ]);
  });

  test('library artifacts preserve source forms with more than 100 fields and options', async () => {
    const fields = Array.from({ length: 501 }, (_, index) => ({
      name: `field-${index}`,
      label: `Field ${index}`,
      ...(index === 500
        ? { options: Array.from({ length: 501 }, (_, option) => `Option ${option}`) }
        : {}),
    }));
    const fetchMock = Object.assign(
      jest.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: true,
              artifacts: [
                {
                  id: 'large-form',
                  name: 'Large source form',
                  group_id: '764',
                  fields,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
      { preconnect: jest.fn() },
    );

    const result = await client(fetchMock, 'unit-fixture-token', 'unit-api-token').call(
      'leaf_sop_smartio_list_library_artifacts',
      { groupId: '764', arguments: {} },
      ownerAuthContext,
    );
    const parsed = result as {
      groupId: string;
      sourceCompleteness: string;
      result: Array<{
        fieldCount: number;
        fields: Array<{ name?: string; options?: string[] }>;
      }>;
    };
    expect(parsed.groupId).toBe('764');
    expect(parsed.sourceCompleteness).toBe('unknown');
    expect(parsed.result[0]?.fieldCount).toBe(501);
    expect(parsed.result[0]?.fields).toHaveLength(501);
    expect(parsed.result[0]?.fields[0]?.name).toBe('field-0');
    expect(parsed.result[0]?.fields[500]?.options).toHaveLength(501);
  });

  test('get_submission rejects a foreign-owned form despite a matching submitter Group', async () => {
    const fetchMock = mockHttp(
      {
        text: JSON.stringify({
          thread_id: 'unit-thread',
          form_id: 'unit-form',
          submission_id: 'unit-submission',
          group_id: '764',
        }),
      },
      {
        text: JSON.stringify({ ...formOwnerRow, group_id: '765', shared_with_groups: ['764'] }),
      },
    );
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_get_submission'),
        fixture('sop_smartio_get_submission'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      {
        name: 'sop_smartio_get_submission',
        arguments: {
          thread_id: 'unit-thread',
          form_id: 'unit-form',
          submission_id: 'unit-submission',
        },
      },
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
    ]);
  });

  test('get_submission rejects a final source payload that changes its verified form pair', async () => {
    const submission = {
      thread_id: 'unit-thread',
      form_id: 'unit-form',
      submission_id: 'unit-submission',
      group_id: '764',
    };
    const fetchMock = mockHttp(
      { text: JSON.stringify(submission) },
      { text: JSON.stringify(formOwnerRow) },
      { text: JSON.stringify({ ...submission, form_id: 'other-form' }) },
    );
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_get_submission'),
        fixture('sop_smartio_get_submission'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock).map(({ name }) => name)).toEqual([
      'sop_smartio_get_submission',
      'sop_smartio_list_forms',
      'sop_smartio_get_submission',
    ]);
  });

  const formSchema = {
    type: 'object',
    properties: { inspection: { type: 'string' } },
    required: ['inspection'],
  };

  test.each(['sop_smartio_submit_form', 'sop_smartio_update_form_layout'])(
    '%s denies a shared-only Group before fetching or writing the form',
    async (remote) => {
      const input = fixture(remote);
      const fetchMock = mockHttp({
        text: JSON.stringify({
          ...formOwnerRow,
          group_id: '765',
          shared_with_groups: ['764'],
        }),
      });
      await expect(
        client(fetchMock, 'unit-fixture-token').call(toolName(remote), input, ownerAuthContext),
      ).rejects.toThrow('WIKI_FORM_OWNER_REQUIRED');
      expect(sent(fetchMock)).toEqual([
        { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
      ]);
    },
  );

  test.each([
    { ...formOwnerRow, thread_id: 'other-thread' },
    { ...formOwnerRow, form_id: 'other-form' },
    { ...formOwnerRow, thread_id: ['unit-thread'] },
    { ...formOwnerRow, form_id: ['unit-form'] },
    { ...formOwnerRow, thread_id: { value: 'unit-thread' } },
    { ...formOwnerRow, form_id: null },
    { ...formOwnerRow, form_id: '' },
    [formOwnerRow, formOwnerRow],
  ])('refuses a form write unless list_forms returns one exact pair: %j', async (sourceRows) => {
    const fetchMock = mockHttp({ text: JSON.stringify(sourceRows) });
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_update_form_layout'),
        fixture('sop_smartio_update_form_layout'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
    ]);
  });

  test.each([['764'], { value: '764' }, null, '', 0, 764.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects a non-primitive or invalid selected Group before HTTP: %j',
    async (malformedGroup) => {
      const input = fixture('sop_smartio_list_forms');
      Reflect.set(input, 'groupId', malformedGroup);
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_list_forms'),
          input,
          ownerAuthContext,
        ),
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each([['764'], { value: '764' }, null, '', 764.5, Number.MAX_SAFE_INTEGER + 1])(
    'does not coerce malformed owner Group identifiers: %j',
    async (malformedGroup) => {
      const fetchMock = mockHttp({
        text: JSON.stringify({ ...formOwnerRow, group_id: malformedGroup }),
      });
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_update_form_layout'),
          fixture('sop_smartio_update_form_layout'),
          ownerAuthContext,
        ),
      ).rejects.toThrow('WIKI_FORM_OWNER_REQUIRED');
      expect(sent(fetchMock)).toEqual([
        { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
      ]);
    },
  );

  test('complete_task denies a shared-only Group after resolving the exact task/form pair', async () => {
    const fetchMock = mockHttp(
      {
        text: JSON.stringify({
          task_id: 'unit-task',
          thread_id: 'unit-thread',
          form_id: 'unit-form',
        }),
      },
      {
        text: JSON.stringify({
          ...formOwnerRow,
          group_id: '765',
          shared_with_groups: ['764'],
        }),
      },
    );
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_complete_task'),
        fixture('sop_smartio_complete_task'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_FORM_OWNER_REQUIRED');
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_get_task', arguments: { task_id: 'unit-task' } },
      { name: 'sop_smartio_list_forms', arguments: { group_id: '764', limit: 500 } },
    ]);
  });

  test('complete_task refuses a source task with a different task id before form lookup', async () => {
    const fetchMock = mockHttp({
      text: JSON.stringify({
        task_id: 'other-task',
        thread_id: 'unit-thread',
        form_id: 'unit-form',
      }),
    });
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        toolName('sop_smartio_complete_task'),
        fixture('sop_smartio_complete_task'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      { name: 'sop_smartio_get_task', arguments: { task_id: 'unit-task' } },
    ]);
  });

  test.each([['unit-task'], { value: 'unit-task' }, null, '', 0, 1.5])(
    'complete_task rejects a malformed source task id before form lookup: %j',
    async (malformedTaskId) => {
      const fetchMock = mockHttp({
        text: JSON.stringify({
          task_id: malformedTaskId,
          thread_id: 'unit-thread',
          form_id: 'unit-form',
        }),
      });
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName('sop_smartio_complete_task'),
          fixture('sop_smartio_complete_task'),
          ownerAuthContext,
        ),
      ).rejects.toThrow('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      expect(sent(fetchMock)).toEqual([
        { name: 'sop_smartio_get_task', arguments: { task_id: 'unit-task' } },
      ]);
    },
  );

  test.each(['sop_smartio_submit_form', 'sop_smartio_update_form_layout'])(
    '%s permits the owner Group only after an exact form row and schema read',
    async (remote) => {
      const input = fixture(remote);
      const fetchMock = mockHttp(
        { text: JSON.stringify(formOwnerRow) },
        {
          text: JSON.stringify({
            thread_id: 'unit-thread',
            form_id: 'unit-form',
            schema: formSchema,
          }),
        },
        { text: '{"success":true}' },
      );
      await client(fetchMock, 'unit-fixture-token').call(toolName(remote), input, ownerAuthContext);
      expect(sent(fetchMock).map(({ name }) => name)).toEqual([
        'sop_smartio_list_forms',
        'sop_smartio_get_form',
        remote,
      ]);
      expect(sent(fetchMock)[0].arguments).toEqual({ group_id: '764', limit: 500 });
      if (remote === 'sop_smartio_submit_form') {
        expect(sent(fetchMock)[2].arguments).toMatchObject({
          group_id: '764',
          user_id: ownerAuthContext.leafUserId,
        });
      } else {
        expect(sent(fetchMock)[2].arguments).toMatchObject({
          thread_id: 'unit-thread',
          form_id: 'unit-form',
        });
      }
    },
  );

  test('complete_task permits the owner Group after exact task and form ownership checks', async () => {
    const fetchMock = mockHttp(
      {
        text: JSON.stringify({
          task_id: 'unit-task',
          thread_id: 'unit-thread',
          form_id: 'unit-form',
        }),
      },
      { text: JSON.stringify(formOwnerRow) },
      { text: '{"success":true}' },
    );
    await client(fetchMock, 'unit-fixture-token').call(
      toolName('sop_smartio_complete_task'),
      fixture('sop_smartio_complete_task'),
      ownerAuthContext,
    );
    expect(sent(fetchMock).map(({ name }) => name)).toEqual([
      'sop_smartio_get_task',
      'sop_smartio_list_forms',
      'sop_smartio_complete_task',
    ]);
  });

  test.each(['sop_list_errors', 'sop_get_error', 'sop_resolve_error', 'sop_smartio_crop_to_form'])(
    '%s refuses direct calls because it is not registered',
    async (remote) => {
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock, 'unit-fixture-token').call(
          toolName(remote),
          { groupId: '764', arguments: {} },
          ownerAuthContext,
        ),
      ).rejects.toThrow('MCP_TOOL_NOT_ALLOWED');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('PMS scope and ownership preflights', () => {
  test('assignment checks assignee scope after a valid exact Work Order source detail', async () => {
    const fetchMock = mockHttp({ text: exactWorkOrder }, { text: '[]' });
    await expect(
      client(fetchMock).call(
        toolName('assign_work_order_assignees'),
        { groupId: '764', arguments: { id_work_order: 1016, user_ids: [92], mode: 'replace' } },
        ownerAuthContext,
      ),
    ).rejects.toThrow('WORK_ASSIGNEE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      {
        name: 'get_work_orders',
        arguments: {
          id_group: 764,
          work_order_id: 1016,
          limit: 1,
          include_total: false,
          detail_level: 'full',
        },
      },
      {
        name: 'get_users_by_group',
        arguments: { id_group: 764, for_work_order_assignee: 1, limit: 200 },
      },
    ]);
  });
  test.each([
    { ai_tasks: { ai_tasks_id: 18, id_group: 764 } },
    { ai_tasks: { ai_tasks_id: 17, id_group: 765 }, ai_subtasks: [{ id_group: 764 }] },
    { ai_subtasks: [{ ai_tasks_id: 17, id_group: 764 }] },
  ])('rejects task details with missing or unrelated target identity', async (data) => {
    const fetchMock = mockHttp({ text: JSON.stringify(data) });
    await expect(
      client(fetchMock).call(
        toolName('get_ai_task_details'),
        fixture('get_ai_task_details'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
  });

  test('returns verified official task detail without substituting nested identity', async () => {
    const fetchMock = mockHttp({
      text: '{"ai_tasks":{"ai_tasks_id":17,"id_group":764},"ai_subtasks":[]}',
    });
    const result = await client(fetchMock).call(
      toolName('get_ai_task_details'),
      fixture('get_ai_task_details'),
      ownerAuthContext,
    );
    expect(result).toMatchObject({ sourceTool: 'get_ai_task_details', groupId: '764' });
  });

  test('preflights the exact Group Task before updating it', async () => {
    const fetchMock = mockHttp(
      { text: '{"ai_tasks":{"ai_tasks_id":17,"id_group":764}}' },
      { text: '{"ok":true,"updated_rows":1}' },
    );
    const input = fixture('update_ai_task');
    const result = await client(fetchMock).call(
      toolName('update_ai_task'),
      input,
      ownerAuthContext,
    );
    expect(result).toMatchObject({ sourceTool: 'update_ai_task', groupId: '764' });
    expect(sent(fetchMock).map(({ name }) => name)).toEqual([
      'get_ai_task_details',
      'update_ai_task',
    ]);
    expect(sent(fetchMock)[0]?.arguments).toMatchObject({ id_group: 764, ai_tasks_id: '17' });
  });

  test('requires parent Task context for local Subtask ownership verification', () => {
    const definition = remoteDefinitions.find((entry) => entry.remote === 'update_ai_subtask');
    if (!definition) throw new Error('Missing update_ai_subtask tool definition');

    const argumentsWithoutParent = { ai_subtasks_id: '21', status: 'inprogress' };
    expect(
      definition.schema.safeParse({ groupId: '764', arguments: argumentsWithoutParent }).success,
    ).toBe(false);
    expect(
      definition.schema.safeParse({
        groupId: '764',
        arguments: { ...argumentsWithoutParent, parent_ai_tasks_id: '17' },
      }).success,
    ).toBe(true);
  });

  test('preflights the parent relationship before updating a Subtask', async () => {
    const fetchMock = mockHttp(
      {
        text: JSON.stringify({
          ai_tasks: { ai_tasks_id: 17, id_group: 764 },
          subtasks: {
            items: [{ ai_subtasks_id: 21, ai_tasks_id: 17 }],
            total: 1,
            has_more: false,
            next_cursor: null,
          },
        }),
      },
      { text: '{"ok":true,"updated_rows":1}' },
    );
    const result = await client(fetchMock).call(
      toolName('update_ai_subtask'),
      fixture('update_ai_subtask'),
      ownerAuthContext,
    );
    expect(result).toMatchObject({ sourceTool: 'update_ai_subtask', groupId: '764' });
    expect(sent(fetchMock).map(({ name }) => name)).toEqual([
      'get_ai_task_details',
      'update_ai_subtask',
    ]);
    expect(sent(fetchMock)[1]?.arguments).not.toHaveProperty('parent_ai_tasks_id');
  });

  test('does not update a Subtask that is not attached to the supplied Task', async () => {
    const fetchMock = mockHttp({
      text: JSON.stringify({
        ai_tasks: { ai_tasks_id: 17, id_group: 764 },
        subtasks: {
          items: [{ ai_subtasks_id: 22, ai_tasks_id: 17 }],
          total: 1,
          has_more: false,
          next_cursor: null,
        },
      }),
    });
    await expect(
      client(fetchMock).call(
        toolName('update_ai_subtask'),
        fixture('update_ai_subtask'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('returns verified exact Work Order detail with the full source contract', async () => {
    const fetchMock = mockHttp({ text: exactWorkOrder });
    const input = fixture('get_work_orders');
    input.arguments.work_order_id = 1016;
    const result = await client(fetchMock).call(
      toolName('get_work_orders'),
      input,
      ownerAuthContext,
    );
    expect(result).toMatchObject({
      requestedGroupId: '764',
      requestedWorkOrderId: '1016',
      sourceGroupId: 764,
      sourceWorkOrderId: 1016,
      sourceIdentity: 'pms:764:1016',
      sourceTool: 'get_work_orders',
      sourcePayload: exactWorkOrder,
      sourceReadAt: expect.any(Date),
    });
    expect(sent(fetchMock)).toEqual([
      {
        name: 'get_work_orders',
        arguments: {
          id_group: 764,
          work_order_id: 1016,
          limit: 1,
          include_total: false,
          detail_level: 'full',
        },
      },
    ]);
  });
  test('rejects a subcategory without its main category before HTTP', async () => {
    const input = fixture('create_work_order');
    input.arguments.sub_id_category = 98;
    const fetchMock = mockHttp();
    await expect(
      client(fetchMock).call(toolName('create_work_order'), input, ownerAuthContext),
    ).rejects.toThrow('WORK_CATEGORY_PARENT_REQUIRED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    { id_main_category: 8, id_group: 765, subcategories: [] },
    { id_main_category: 9, id_group: 764, subcategories: [] },
  ])('rejects an unrelated main category without writing', async (category) => {
    const input = fixture('create_work_order');
    input.arguments.id_category = 8;
    const fetchMock = mockHttp({ text: JSON.stringify([category]) });
    await expect(
      client(fetchMock).call(toolName('create_work_order'), input, ownerAuthContext),
    ).rejects.toThrow('WORK_CATEGORY_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock).map((call) => call.name)).toEqual(['get_main_category']);
  });

  test.each([
    { id_sub_category: 98, id_main_category: 9, id_group: 0 },
    { id_sub_category: 98, id_main_category: 8, id_group: 765 },
    { id_sub_category: 99, id_main_category: 8, id_group: 0 },
  ])('rejects an unrelated subcategory without writing', async (child) => {
    const input = fixture('create_work_order');
    input.arguments.id_category = 8;
    input.arguments.sub_id_category = 98;
    const fetchMock = mockHttp({
      text: JSON.stringify([{ id_main_category: 8, id_group: 0, subcategories: [child] }]),
    });
    await expect(
      client(fetchMock).call(toolName('create_work_order'), input, ownerAuthContext),
    ).rejects.toThrow('WORK_SUBCATEGORY_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock).map((call) => call.name)).toEqual(['get_main_category']);
  });

  test.each([0, 764])(
    'permits a verified category relationship in Group %s',
    async (sourceGroup) => {
      const input = fixture('create_work_order');
      input.arguments.id_category = 8;
      input.arguments.sub_id_category = 98;
      const fetchMock = mockHttp(
        {
          text: JSON.stringify([
            {
              id_main_category: 8,
              id_group: sourceGroup,
              subcategories: [{ id_sub_category: 98, id_main_category: 8, id_group: sourceGroup }],
            },
          ]),
        },
        { text: '{"success":true}' },
      );
      await client(fetchMock).call(toolName('create_work_order'), input, ownerAuthContext);
      expect(sent(fetchMock).map((call) => call.name)).toEqual([
        'get_main_category',
        'create_work_order',
      ]);
    },
  );
  test.each(['', '0', '-1', '764.5', ' 764', '9007199254740992'])(
    'denies invalid authorized Group %j before HTTP',
    async (groupId) => {
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock).call(
          'leaf_pms_create_work_order',
          { ...fixture('create_work_order'), groupId },
          ownerAuthContext,
        ),
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test('denies an unregistered tool before HTTP', async () => {
    const fetchMock = mockHttp();
    await expect(
      client(fetchMock).call('leaf_pms_unregistered', fixture('get_work_orders'), ownerAuthContext),
    ).rejects.toThrow('MCP_TOOL_NOT_ALLOWED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    ['create_work_order', 765],
    ['create_category', 764],
    ['create_category', 765],
    ['update_category', 764],
    ['update_category', 765],
  ] as const)(
    '%s rejects assistant-supplied Group identity %i with zero HTTP and zero writes',
    async (remote, groupId) => {
      const input = fixture(remote);
      if (remote === 'create_work_order') input.arguments.id_group = groupId;
      else input.arguments.category = { category_name: 'Unit fixture', id_group: groupId };
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock).call(toolName(remote), input, ownerAuthContext),
      ).rejects.toThrow(
        remote === 'create_work_order' ? 'MCP_ARGUMENTS_INVALID' : 'GROUP_NOT_AUTHORIZED',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test('updates a WorkOrder after validating the confirmed exact-detail source contract', async () => {
    const fetchMock = mockHttp({ text: exactWorkOrder }, { text: '{"success":true}' });
    const result = await client(fetchMock).call(
      'leaf_pms_update_work_order',
      fixture('update_work_order'),
      ownerAuthContext,
    );
    expect(result).toMatchObject({ sourceTool: 'update_work_order', groupId: '764' });
    expect(sent(fetchMock)).toEqual([
      {
        name: 'get_work_orders',
        arguments: {
          id_group: 764,
          work_order_id: 1016,
          limit: 1,
          include_total: false,
          detail_level: 'full',
        },
      },
      {
        name: 'update_work_order',
        arguments: { id_work_order: '1016', title: 'Unit fixture update' },
      },
    ]);
  });

  test('looks up vendors in the current Group before requesting vendor contacts', async () => {
    const fetchMock = mockHttp({ text: '[{"id_vendor":9,"id_group":764}]' }, { text: '[]' });
    await client(fetchMock).call(
      'leaf_pms_get_vendor_users_by_vendor',
      fixture('get_vendor_users_by_vendor'),
      ownerAuthContext,
    );
    expect(sent(fetchMock)).toEqual([
      { name: 'get_vendors_by_group', arguments: { id_group: 764 } },
      { name: 'get_vendor_users_by_vendor', arguments: { id_vendor: 9 } },
    ]);
  });

  test('does not fetch contacts for a vendor absent from the Group lookup', async () => {
    const fetchMock = mockHttp({ text: '[{"id_vendor":10,"id_group":764}]' });
    await expect(
      client(fetchMock).call(
        'leaf_pms_get_vendor_users_by_vendor',
        fixture('get_vendor_users_by_vendor'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
    expect(sent(fetchMock)).toEqual([
      { name: 'get_vendors_by_group', arguments: { id_group: 764 } },
    ]);
  });

  test.each([{ id_vendor: 9, id_group: 765 }, { id_vendor: 9 }, { id_vendor: 9, id_group: null }])(
    'does not fetch vendor contacts without a verified Group: %j',
    async (vendor) => {
      const fetchMock = mockHttp({ text: JSON.stringify([vendor]) });
      await expect(
        client(fetchMock).call(
          'leaf_pms_get_vendor_users_by_vendor',
          fixture('get_vendor_users_by_vendor'),
          ownerAuthContext,
        ),
      ).rejects.toThrow('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      expect(sent(fetchMock)).toEqual([
        { name: 'get_vendors_by_group', arguments: { id_group: 764 } },
      ]);
    },
  );

  test('does not expose the unscoped AI task list to the assistant', () => {
    expect(remoteDefinitions.some((definition) => definition.remote === 'get_ai_tasks')).toBe(
      false,
    );
  });

  test.each(['get_work_orders', 'get_vendors_by_group'])(
    '%s does not force a limit when none was supplied',
    async (remote) => {
      const fetchMock = mockHttp({ text: '[]' });
      await client(fetchMock).call(toolName(remote), fixture(remote), ownerAuthContext);
      expect(sent(fetchMock)).toEqual([{ name: remote, arguments: { id_group: 764 } }]);
    },
  );

  test('preserves an explicitly requested WorkOrder limit', async () => {
    const fetchMock = mockHttp({ text: '[]' });
    const input = fixture('get_work_orders');
    input.arguments.limit = 3500;
    await client(fetchMock).call('leaf_pms_get_work_orders', input, ownerAuthContext);
    expect(sent(fetchMock)).toEqual([
      { name: 'get_work_orders', arguments: { id_group: 764, limit: 3500 } },
    ]);
  });

  test.each(['opaque-source-cursor', null])(
    'passes the published WorkOrder cursor value %p unchanged',
    async (cursor) => {
      const fetchMock = mockHttp({ text: '[]' });
      const input = fixture('get_work_orders');
      input.arguments.limit = 1;
      input.arguments.cursor = cursor;
      await client(fetchMock).call('leaf_pms_get_work_orders', input, ownerAuthContext);
      expect(sent(fetchMock)).toEqual([
        {
          name: 'get_work_orders',
          arguments: {
            id_group: 764,
            limit: 1,
            cursor,
          },
        },
      ]);
    },
  );

  test.each([1, true, {}, '', 'x'.repeat(4097)])(
    'rejects invalid WorkOrder cursor values %j',
    async (cursor) => {
      const fetchMock = mockHttp();
      const input = fixture('get_work_orders');
      input.arguments.cursor = cursor;
      await expect(
        client(fetchMock).call('leaf_pms_get_work_orders', input, ownerAuthContext),
      ).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test('injects the authenticated user into facility booking requests', async () => {
    const fetchMock = mockHttp(
      { text: '[{"id_item":3,"id_group":764}]' },
      { text: '{"success":true}' },
    );
    await client(fetchMock).call(
      'leaf_pms_create_facility_booking',
      fixture('create_facility_booking'),
      ownerAuthContext,
    );
    expect(sent(fetchMock)).toEqual([
      { name: 'get_eqp_items_by_group', arguments: { id_group: 764 } },
      {
        name: 'create_facility_booking',
        arguments: {
          id_user: 42,
          id_item: 3,
          start_time: '2026-10-07 10:00:00',
          end_time: '2026-10-07 11:00:00',
        },
      },
    ]);
  });

  test('refuses model-supplied facility booking user IDs before HTTP', async () => {
    const fetchMock = mockHttp();
    const input = fixture('create_facility_booking');
    input.arguments.id_user = 43;
    await expect(
      client(fetchMock).call('leaf_pms_create_facility_booking', input, ownerAuthContext),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each(['not-a-user-id', '9007199254740992', '0'])(
    'requires a valid authenticated user ID before booking: %s',
    async (leafUserId) => {
      const fetchMock = mockHttp();
      await expect(
        client(fetchMock).call(
          'leaf_pms_create_facility_booking',
          fixture('create_facility_booking'),
          { ...ownerAuthContext, leafUserId },
        ),
      ).rejects.toThrow('MCP_AUTHENTICATED_USER_INVALID');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['id_user', 42, 'MCP_ACTOR_MISMATCH'],
    ['id_group', 764, 'GROUP_NOT_AUTHORIZED'],
  ] as const)(
    'refuses assistant-supplied booking %s before HTTP, even when it matches the session',
    async (field, value, code) => {
      const fetchMock = mockHttp();
      const input = fixture('update_facility_booking');
      input.arguments.booking = { [field]: value };
      input.verification = { dateFrom: '2026-10-07', dateTo: '2026-10-08' };
      await expect(
        client(fetchMock).call('leaf_pms_update_facility_booking', input, ownerAuthContext),
      ).rejects.toThrow(code);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each<RemoteInput['verification']>([
    undefined,
    { dateFrom: '2026-10-08', dateTo: '2026-10-07' },
    { dateFrom: '2026-10-07', dateTo: '2026-10-07' },
  ])(
    'requires an increasing booking verification window before lookup: %j',
    async (verification) => {
      const fetchMock = mockHttp();
      const input = { ...fixture('update_facility_booking'), verification };
      await expect(
        client(fetchMock).call('leaf_pms_update_facility_booking', input, ownerAuthContext),
      ).rejects.toThrow('BOOKING_VERIFICATION_WINDOW_REQUIRED');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each([undefined, null, '', '   '])(
    'refuses a missing or blank category name: %j',
    async (category_name) => {
      const fetchMock = mockHttp();
      const input = fixture('create_category');
      input.arguments.category = { category_name };
      await expect(
        client(fetchMock).call('leaf_pms_create_category', input, ownerAuthContext),
      ).rejects.toThrow(
        typeof category_name === 'string' && !category_name.trim()
          ? 'MISSING_REQUIRED_FIELD'
          : 'MCP_ARGUMENTS_INVALID',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('PMS write failures and RPC envelopes', () => {
  test.each(['Error: denied', '  Failed: denied', 'Unable to read source'])(
    'rejects a later standalone read failure line: %s',
    async (failure) => {
      const fetchMock = mockHttp({ text: `Vendor lookup status\r\n${failure}` });
      const remoteClient = client(fetchMock);
      const read = createLeafRemoteTools((name, input) =>
        remoteClient.call(name, input, ownerAuthContext),
      ).find(({ name }) => name === 'leaf_pms_get_vendors_by_group');
      if (!read) throw new Error('Missing PMS read definition');
      expect(JSON.parse(await read.invoke(fixture('get_vendors_by_group')))).toEqual({
        success: false,
        code: 'MCP_SOURCE_FAILED',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  test('does not classify error words inside ordinary read fields as source failure', async () => {
    const fetchMock = mockHttp({ text: 'Vendor: Test\nAddress: Error: Road\nName: Failed Motors' });
    await expect(
      client(fetchMock).call(
        'leaf_pms_get_vendors_by_group',
        fixture('get_vendors_by_group'),
        ownerAuthContext,
      ),
    ).resolves.toBeDefined();
  });

  test.each<HttpFixture>([
    { isError: true, text: '{"success":true}' },
    { text: '{"success":false,"error":"Unit fixture rejected write"}' },
    { text: '{"ok":false,"error":"Unit fixture rejected write"}' },
    { text: 'Error: Unit fixture rejected write' },
    { text: 'Failed: Unit fixture rejected write' },
    { text: 'Unable to write unit fixture' },
    { text: 'Write status\nError: Unit fixture rejected write' },
    { text: 'Write status\r\n  Failed: Unit fixture rejected write' },
    { text: 'Write status\nUnable to write unit fixture' },
    { text: '{"success":true}', error: { code: -32000, message: 'Unit fixture RPC failure' } },
    { text: '', status: 500 },
    { text: '', status: 204, noBody: true },
    { text: '', rawBody: 'not valid JSON' },
    { text: '', jsonrpc: '1.0' },
    { text: '', id: 'unrelated-request' },
  ])('reports uncertain outcomes for unsuccessful external writes: %j', async (response) => {
    const fetchMock = mockHttp(response);
    await expect(
      client(fetchMock).call(
        'leaf_pms_create_work_order',
        fixture('create_work_order'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_WRITE_OUTCOME_UNKNOWN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test.each(['isError', 'JSON success false'])(
    'tool wrapper exposes %s as failure',
    async (kind) => {
      const fetchMock = mockHttp(
        kind === 'isError'
          ? { text: '{"success":true}', isError: true }
          : { text: '{"success":false}' },
      );
      const remoteClient = client(fetchMock);
      const write = createLeafRemoteTools((name, input) =>
        remoteClient.call(name, input, ownerAuthContext),
      ).find(({ name }) => name === 'leaf_pms_create_work_order');
      if (!write) throw new Error('Missing PMS write definition');
      expect(JSON.parse(await write.invoke(fixture('create_work_order')))).toEqual({
        success: false,
        write_outcome: 'unknown',
        code: 'MCP_WRITE_OUTCOME_UNKNOWN',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  test.each<HttpFixture>([
    { text: exactWorkOrder, id: 'unrelated-request' },
    { text: exactWorkOrder, id: null },
    { text: exactWorkOrder, id: 123 },
    { text: exactWorkOrder, jsonrpc: '1.0' },
  ])('rejects an invalid exact Work Order reader envelope: %j', async (response) => {
    const fetchMock = mockHttp(response);
    const input = fixture('get_work_orders');
    input.arguments.work_order_id = 1016;
    await expect(
      client(fetchMock).call('leaf_pms_get_work_orders', input, ownerAuthContext),
    ).rejects.toThrow('INVALID_WORK_ENVELOPE');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent(fetchMock)).toEqual([
      {
        name: 'get_work_orders',
        arguments: {
          id_group: 764,
          work_order_id: 1016,
          limit: 1,
          include_total: false,
          detail_level: 'full',
        },
      },
    ]);
  });

  test('assigns after validating the confirmed exact Work Order source contract', async () => {
    const fetchMock = mockHttp(
      { text: exactWorkOrder },
      { text: '[{"id_user":42,"id_group":764}]' },
      { text: '{"success":true}' },
    );
    const result = await client(fetchMock).call(
      'leaf_pms_assign_work_order_assignees',
      { groupId: '764', arguments: { id_work_order: 1016, user_ids: [42], mode: 'replace' } },
      ownerAuthContext,
    );
    expect(result).toMatchObject({ sourceTool: 'assign_work_order_assignees', groupId: '764' });
    expect(sent(fetchMock)).toEqual([
      {
        name: 'get_work_orders',
        arguments: {
          id_group: 764,
          work_order_id: 1016,
          limit: 1,
          include_total: false,
          detail_level: 'full',
        },
      },
      {
        name: 'get_users_by_group',
        arguments: { id_group: 764, for_work_order_assignee: 1, limit: 200 },
      },
      {
        name: 'assign_work_order_assignees',
        arguments: {
          id_work_order: 1016,
          user_ids: [42],
          mode: 'replace',
          by_id_user: 42,
        },
      },
    ]);
  });

  test('does not retry a write when the HTTP transport fails', async () => {
    const fetchMock = mockHttp();
    fetchMock.mockRejectedValue(new Error('Unit fixture transport failure'));
    await expect(
      client(fetchMock).call(
        'leaf_pms_create_work_order',
        fixture('create_work_order'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_WRITE_OUTCOME_UNKNOWN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('marks an ambiguous Wiki write transport failure as outcome unknown without retrying', async () => {
    const fetchMock = mockHttp();
    fetchMock.mockRejectedValue(new Error('Unit fixture transport failure'));
    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        'leaf_sop_write_file',
        fixture('sop_write_file'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_WRITE_OUTCOME_UNKNOWN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('marks a Wiki write body-stream failure as outcome unknown without retrying', async () => {
    const fetchMock = mockHttp();
    fetchMock.mockImplementation(async (_url, init) => {
      request(init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error('Unit fixture response stream failure'));
        },
      });
      return new Response(body, { status: 200 });
    });

    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        'leaf_sop_write_file',
        fixture('sop_write_file'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_WRITE_OUTCOME_UNKNOWN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('marks an oversized write response as outcome unknown without retrying', async () => {
    const fetchMock = mockHttp();
    fetchMock.mockImplementation(async (_url, init) => {
      request(init);
      return new Response(new Uint8Array(1024 * 1024 + 1), { status: 200 });
    });

    await expect(
      client(fetchMock).call(
        'leaf_pms_create_work_order',
        fixture('create_work_order'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_WRITE_OUTCOME_UNKNOWN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('marks a Wiki read body-stream failure as transport failed without retrying', async () => {
    const fetchMock = mockHttp();
    fetchMock.mockImplementation(async (_url, init) => {
      request(init);
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error('Unit fixture response stream failure'));
        },
      });
      return new Response(body, { status: 200 });
    });

    await expect(
      client(fetchMock, 'unit-fixture-token').call(
        'leaf_sop_list_tree',
        fixture('sop_list_tree'),
        ownerAuthContext,
      ),
    ).rejects.toThrow('MCP_TRANSPORT_FAILED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
