import { configSchema } from 'librechat-data-provider';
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
    basename: 'report.txt',
    type: 'file',
    size: 10,
    mime_type: 'text/plain',
    last_modified: 1794950058380,
  };
  const fetcher = jest.fn(async (url: URL) => {
    if (url.pathname === '/api/auth/me')
      return Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      });
    if (url.pathname === '/api/files/search')
      return Response.json({
        results: [
          { storage: 'Documents', path: '/764/report.txt', name: 'report.txt', type: 'file' },
        ],
        total: 1,
        truncated: false,
      });
    if (url.searchParams.get('action') === 'preview')
      return new Response('abcdefghij', { headers: { 'content-type': 'text/plain' } });
    if (url.pathname === '/api/files/manager' && url.searchParams.get('action') === 'index') {
      const path = url.searchParams.get('path');
      if (path === 'Documents://764/reports')
        return Response.json({ dirname: 'Documents://764/reports', files: [] });
      return Response.json({ dirname: 'Documents://764', files: [entry] });
    }
    throw new Error('UNEXPECTED_PROVIDER_REQUEST');
  });
  const deps: FilexDependencies = {
    getConfig: jest.fn().mockResolvedValue(config),
    resolvePrincipal: jest.fn().mockResolvedValue({
      tenantId: 'tenant',
      riverUserId: 'employee',
      email: 'employee@leaf.com.my',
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

it('exposes the FileX read tools and resolves the configured project endpoint directly', async () => {
  const t = setup();
  const tools = createFilexAssistantTools(t.read, 64000);
  expect(tools.map(({ name }) => name)).toEqual([
    'leaf_filex_list',
    'leaf_filex_search',
    'leaf_filex_info',
    'leaf_filex_read',
    'leaf_filex_open_folder',
  ]);
  expect(tools[0].description).toContain('markdownLink');
  expect(tools[1].description).toContain('markdownLink');
  const listing = JSON.parse(String(await tools[0].invoke({ groupId: '764', path: '' })));
  expect(listing.data).toEqual(
    expect.objectContaining({
      groupId: '764',
      entries: [expect.objectContaining({ path: 'report.txt' })],
    }),
  );
  expect(listing.data.entries[0].openUrl).toBe(
    '/files/open?projectId=764&resourceId=company%3A1&path=report.txt&fileName=report.txt',
  );
  expect(listing.data.entries[0].markdownLink).toBe(
    '[report.txt](</files/open?projectId=764&resourceId=company%3A1&path=report.txt&fileName=report.txt>)',
  );
  const folder = JSON.parse(String(await tools[4].invoke({ groupId: '764', path: '' })));
  expect(folder.data.openUrl).toBe(
    '/files/open?projectId=764&resourceId=company%3A1&path=&fileName=Documents&kind=folder',
  );
  expect(folder.data.markdownLink).toBe(
    '[Documents](</files/open?projectId=764&resourceId=company%3A1&path=&fileName=Documents&kind=folder>)',
  );
  const nested = await t.read('open_folder', { groupId: '764', path: 'reports' });
  expect(nested).toEqual(
    expect.objectContaining({
      path: 'reports',
      type: 'dir',
      openUrl:
        '/files/open?projectId=764&resourceId=company%3A1&path=reports&fileName=reports&kind=folder',
    }),
  );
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
      entries: [
        expect.objectContaining({
          path: 'report.txt',
          markdownLink:
            '[report.txt](</files/open?projectId=764&resourceId=company%3A1&path=report.txt&fileName=report.txt>)',
        }),
      ],
    }),
  );
  const call = t.fetcher.mock.calls.find(([url]) => url.pathname === '/api/files/search');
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

it('rejects a native directory response outside the requested root', async () => {
  const t = setup();
  t.fetcher
    .mockResolvedValueOnce(
      Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      }),
    )
    .mockResolvedValueOnce(Response.json({ dirname: 'Documents://315', files: [] }));
  await expect(t.read('list', { groupId: '764', path: '' })).rejects.toThrow();
  expect(t.fetcher).toHaveBeenCalledTimes(2);
});

it('rejects an upstream cross-company search result without returning it', async () => {
  const t = setup();
  t.fetcher
    .mockImplementationOnce(async () =>
      Response.json({ user: { email: 'employee@leaf.com.my' }, realm: 'hillcrest' }),
    )
    .mockImplementationOnce(async () =>
      Response.json({
        results: [
          { storage: 'Documents', path: '/315/report.txt', name: 'report.txt', type: 'file' },
        ],
        total: 1,
        truncated: false,
      }),
    );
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
    if (url.searchParams.get('action') === 'index')
      return Response.json({ dirname: 'Documents://764', files: [t.entry] });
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
    url.searchParams.get('action') === 'preview'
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
    url.searchParams.get('action') === 'preview'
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

it('preserves provider failure rather than returning an empty successful search', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.pathname === '/api/files/search'
      ? new Response('private-error', { status: 403 })
      : original(url),
  );
  const tools = createFilexAssistantTools(t.read, 64000);
  expect(await tools[1].invoke({ groupId: '764', query: 'report' })).toBe(
    '{"success":false,"code":"FILEX_READ_FAILED"}',
  );
});

it('does not publish stale index hits or links', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.searchParams.get('action') === 'index'
      ? Response.json({ dirname: 'Documents://764', files: [] })
      : original(url),
  );
  await expect(t.read('search', { groupId: '764', query: 'report' })).rejects.toMatchObject({
    code: 'FILEX_SEARCH_ENTRY_UNAVAILABLE',
  });
});

it.each(['duplicate', 'wrong-name', 'nested', 'wrong-directory'])(
  'rejects invalid native listing: %s',
  async (mode) => {
    const t = setup();
    const original = t.fetcher.getMockImplementation()!;
    t.fetcher.mockImplementation(async (url) =>
      url.searchParams.get('action') === 'index'
        ? Response.json({
            dirname: mode === 'wrong-directory' ? 'Documents://764/other' : 'Documents://764',
            files:
              mode === 'duplicate'
                ? [t.entry, t.entry]
                : [
                    {
                      ...t.entry,
                      ...(mode === 'wrong-name' ? { basename: 'wrong.txt' } : {}),
                      ...(mode === 'nested' ? { path: 'Documents://764/nested/report.txt' } : {}),
                    },
                  ],
          })
        : original(url),
    );
    await expect(t.read('list', { groupId: '764' })).rejects.toThrow();
  },
);

it('bounds and orders recent modifications without claiming upload time', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.searchParams.get('action') === 'index'
      ? Response.json({
          dirname: 'Documents://764',
          files: [
            t.entry,
            {
              ...t.entry,
              basename: 'new.txt',
              path: 'Documents://764/new.txt',
              last_modified: t.entry.last_modified + 1000,
            },
          ],
        })
      : original(url),
  );
  await expect(
    t.read('list', { groupId: '764', sort: 'modified_desc', limit: 1 }),
  ).resolves.toMatchObject({
    entries: [{ path: 'new.txt' }],
    total: 2,
    truncated: true,
    timestampMeaning: 'last_modified_not_upload_time',
  });
});

it('refuses sorting by missing modification timestamps', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.searchParams.get('action') === 'index'
      ? Response.json({
          dirname: 'Documents://764',
          files: [{ ...t.entry, last_modified: undefined }],
        })
      : original(url),
  );
  await expect(t.read('list', { groupId: '764', sort: 'modified_desc' })).rejects.toMatchObject({
    code: 'FILEX_MODIFIED_TIME_UNAVAILABLE',
  });
});

it('limits concurrent parent verification and keeps output order', async () => {
  const t = setup();
  t.config.assistantSearchConcurrency = 2;
  const original = t.fetcher.getMockImplementation()!;
  let active = 0;
  let maximum = 0;
  t.fetcher.mockImplementation(async (url) => {
    if (url.pathname === '/api/files/search')
      return Response.json({
        results: Array.from({ length: 7 }, (_, i) => ({
          storage: 'Documents',
          path: `/764/f${i}/report.txt`,
          name: 'report.txt',
          type: 'file',
        })),
        total: 7,
        truncated: false,
      });
    if (url.searchParams.get('action') !== 'index') return original(url);
    active++;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    const parent = url.searchParams.get('path')!;
    return Response.json({
      dirname: parent,
      files: [{ ...t.entry, path: `${parent}/report.txt` }],
    });
  });
  await expect(t.read('search', { groupId: '764', query: 'report' })).resolves.toMatchObject({
    entries: Array.from({ length: 7 }, (_, i) => ({
      path: `f${i}/report.txt`,
      openUrl: `/files/open?projectId=764&resourceId=company%3A1&path=f${i}%2Freport.txt&fileName=report.txt`,
    })),
  });
  expect(maximum).toBe(2);
  expect(active).toBe(0);
});

it('does not describe malformed provider responses as invalid user requests', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.pathname === '/api/files/search'
      ? Response.json({ error: 'internal secret' })
      : original(url),
  );
  expect(
    await createFilexAssistantTools(t.read, 64000)[1].invoke({ groupId: '764', query: 'report' }),
  ).toBe('{"success":false,"code":"FILEX_PROVIDER_RESPONSE_INVALID"}');
});

it('returns no search metadata after late membership revocation', async () => {
  const t = setup();
  jest.mocked(t.deps.isProjectMember).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(t.read('search', { groupId: '764', query: 'report' })).rejects.toMatchObject({
    code: 'FILEX_ACCESS_DENIED',
  });
});

it('omits provider identities and signed thumbnails from assistant metadata', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (url) =>
    url.searchParams.get('action') === 'index'
      ? Response.json({
          dirname: 'Documents://764',
          files: [
            {
              ...t.entry,
              owner_name: 'private-person',
              thumb_url: 'https://private/?token=secret',
            },
          ],
        })
      : original(url),
  );
  const result = JSON.stringify(await t.read('list', { groupId: '764' }));
  expect(result).not.toContain('private-person');
  expect(result).not.toContain('secret');
});
