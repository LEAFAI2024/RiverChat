import { configSchema, Permissions, PermissionTypes } from 'librechat-data-provider';
import type { FilexActorRequest, FilexDependencies } from '../filex';
import { createFilexAssistantReader, createFilexAssistantTools } from './tools';

function setup() {
  const config = configSchema.shape.filex.parse({
    allowedAddresses: ['127.0.0.1:443'],
    resources: [
      {
        id: 'company',
        revision: 1,
        tenantId: 'tenant',
        groupId: '764',
        serverUrl: 'https://127.0.0.1',
        realm: 'hillcrest',
        rootPath: 'Documents://764',
        displayName: 'Documents',
      },
    ],
  });
  const req = {
    user: { _id: 'employee', tenantId: 'tenant', role: 'USER' },
  } as unknown as FilexActorRequest;
  const entry = {
    path: 'Documents://764/report.txt',
    name: 'report.txt',
    type: 'file',
    size: 10,
    mime: 'text/plain',
  };
  const fetcher = jest.fn(async (url: URL) => {
    if (url.pathname === '/api/auth/me')
      return Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      });
    if (url.pathname === '/api/ai/root')
      return Response.json({ confined: true, root: 'Documents://764' });
    if (url.pathname === '/api/ai/info') return Response.json({ entry });
    if (url.pathname === '/api/ai/download')
      return new Response('abcdefghij', { headers: { 'content-type': 'text/plain' } });
    return Response.json({ entries: [entry] });
  });
  const deps: FilexDependencies = {
    getConfig: jest.fn().mockResolvedValue(config),
    resolvePrincipal: jest.fn().mockResolvedValue({
      tenantId: 'tenant',
      riverUserId: 'employee',
      email: 'employee@leaf.com.my',
    }),
    getRoleByName: jest.fn().mockResolvedValue({
      permissions: {
        [PermissionTypes.NEXTCLOUD_FILES]: { [Permissions.READ]: true, [Permissions.USE]: true },
      },
    }),
    authorizeFilexRole: jest.fn().mockResolvedValue(true),
    isFilexProjectEnabled: jest.fn().mockResolvedValue(true),
    isProjectMember: jest.fn().mockResolvedValue(true),
    logError: jest.fn(),
    fetcher: Object.assign(
      (input: Parameters<typeof fetch>[0]) => {
        if (typeof input === 'string') return fetcher(new URL(input));
        return fetcher(input instanceof URL ? input : new URL(input.url));
      },
      { preconnect: jest.fn() },
    ),
  };
  return { deps, req, config, entry, fetcher, read: createFilexAssistantReader(deps, () => req) };
}

it('exposes only the four FileX read tools and resolves the configured project endpoint directly', async () => {
  const t = setup();
  const tools = createFilexAssistantTools(t.read, 64000);
  expect(tools.map(({ name }) => name)).toEqual([
    'leaf_filex_list',
    'leaf_filex_search',
    'leaf_filex_info',
    'leaf_filex_read',
  ]);
  const listing = JSON.parse(String(await tools[0].invoke({ groupId: '764', path: '' })));
  expect(listing.data).toEqual(
    expect.objectContaining({
      groupId: '764',
      entries: [expect.objectContaining({ path: 'report.txt' })],
    }),
  );
  expect(JSON.stringify(listing)).not.toContain('company:1');
});

it('searches the native API with the proxy identity, validates confinement and returns relative references', async () => {
  const t = setup();
  const result = await t.read('search', {
    groupId: '764',
    path: '',
    query: 'report',
  });
  expect(result).toEqual(
    expect.objectContaining({
      returnedCount: 1,
      entries: [expect.objectContaining({ path: 'report.txt' })],
    }),
  );
  const call = t.fetcher.mock.calls.find(([url]) => url.pathname === '/api/ai/search');
  expect(call?.[0].searchParams.get('q')).toBe('report');
  expect(JSON.stringify(result)).not.toContain('employee@leaf.com.my');
});

it('refuses a nonmember before any provider request', async () => {
  const t = setup();
  jest.mocked(t.deps.isProjectMember).mockResolvedValue(false);
  await expect(t.read('list', { groupId: '764', path: '' })).rejects.toMatchObject({
    code: 'FILEX_ACCESS_DENIED',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('refuses another company instead of reusing the current binding', async () => {
  const t = setup();
  await expect(t.read('list', { groupId: '315', path: '' })).rejects.toMatchObject({
    code: 'FILEX_RESOURCE_UNASSIGNED',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('requires the real token ceiling, since AI REST does not use the UI root header', async () => {
  const t = setup();
  t.fetcher
    .mockResolvedValueOnce(
      Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      }),
    )
    .mockResolvedValueOnce(Response.json({ confined: false, root: '' }));
  await expect(t.read('list', { groupId: '764', path: '' })).rejects.toThrow();
  expect(t.fetcher).toHaveBeenCalledTimes(2);
});

it('rejects an upstream cross-company search result without returning it', async () => {
  const t = setup();
  t.entry.path = 'Documents://315/report.txt';
  await expect(t.read('search', { groupId: '764', path: '', query: 'report' })).rejects.toThrow(
    'FILEX_PATH_OUTSIDE_ROOT',
  );
});

it('paginates text with a source hash and never returns the full file implicitly', async () => {
  const t = setup();
  const result = await t.read('read', {
    groupId: '764',
    path: 'report.txt',
    offset: 2,
    limit: 4,
  });
  expect(result).toEqual(
    expect.objectContaining({
      content: 'cdef',
      nextOffset: 6,
      totalCharacters: 10,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      contentTrust: 'untrusted_document_data',
    }),
  );
});

it('does not return downloaded text after membership is revoked', async () => {
  const t = setup();
  jest.mocked(t.deps.isProjectMember).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(
    t.read('read', {
      groupId: '764',
      path: 'report.txt',
      offset: 0,
      limit: 4,
    }),
  ).rejects.toMatchObject({ code: 'FILEX_ACCESS_DENIED' });
});

it('does not put PDF bytes or base64 into a model response when no parser is installed', async () => {
  const t = setup();
  t.fetcher.mockImplementation(async (url) => {
    if (url.pathname === '/api/auth/me')
      return Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      });
    if (url.pathname === '/api/ai/root')
      return Response.json({ confined: true, root: 'Documents://764' });
    if (url.pathname === '/api/ai/info') return Response.json({ entry: t.entry });
    return new Response('%PDF-test', { headers: { 'content-type': 'application/pdf' } });
  });
  const tools = createFilexAssistantTools(t.read, 64000);
  expect(
    await tools[3].invoke({
      groupId: '764',
      path: 'report.txt',
      offset: 0,
      limit: 4,
    }),
  ).toBe(JSON.stringify({ success: false, code: 'FILEX_DOCUMENT_PARSER_REQUIRED' }));
});

it('uses the injected document parser for non-text formats and returns only the requested page', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.pathname === '/api/ai/download'
      ? new Response('%PDF-test', { headers: { 'content-type': 'application/pdf' } })
      : original(url),
  );
  const parse = jest.fn().mockResolvedValue('Parsed document text');
  const read = createFilexAssistantReader(t.deps, () => t.req, parse);
  expect(
    await read('read', {
      groupId: '764',
      path: 'report.txt',
      offset: 0,
      limit: 6,
    }),
  ).toEqual(expect.objectContaining({ content: 'Parsed', nextOffset: 6 }));
  expect(parse).toHaveBeenCalledWith(
    expect.objectContaining({ bytes: Buffer.from('%PDF-test'), mime: 'application/pdf' }),
  );
});

it('does not expose a PDF body mislabelled as UTF-8 text', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.pathname === '/api/ai/download'
      ? new Response('%PDF-1.4\nraw ASCII objects', { headers: { 'content-type': 'text/plain' } })
      : original(url),
  );
  const tools = createFilexAssistantTools(t.read, 64000);
  expect(
    await tools[3].invoke({
      groupId: '764',
      path: 'report.txt',
      offset: 0,
      limit: 4,
    }),
  ).toBe('{"success":false,"code":"FILEX_DOCUMENT_PARSER_REQUIRED"}');
});

it('rejects traversal and model-supplied auth fields', async () => {
  const t = setup();
  const tools = createFilexAssistantTools(t.read, 64000);
  await expect(tools[0].invoke({ groupId: '764', path: '../private' })).rejects.toThrow();
  await expect(tools[0].invoke({ groupId: '764', path: '', token: 'injected' })).rejects.toThrow();
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('returns a safe failure for provider exceptions and for oversized tool output', async () => {
  const failed = createFilexAssistantTools(async () => {
    throw new Error('server-only-credential');
  }, 256);
  expect(await failed[0].invoke({ groupId: '764' })).toBe(
    '{"success":false,"code":"FILEX_UNAVAILABLE"}',
  );
  const large = createFilexAssistantTools(async () => ({ content: 'x'.repeat(300) }), 256);
  expect(await large[0].invoke({ groupId: '764' })).toBe(
    '{"success":false,"code":"FILEX_RESULT_TOO_LARGE"}',
  );
});
