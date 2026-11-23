import { configSchema } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import { createFilexNativeHandlers } from './native';

function setup(
  resources = [
    {
      id: 'hillcrest',
      revision: 1,
      tenantId: 'tenant',
      groupId: '764',
      serverUrl: 'https://127.0.0.1',
      realm: 'hillcrest',
      rootPath: 'Documents://764',
      displayName: 'Hillcrest',
    },
  ],
  permissions: string[] = [],
) {
  const config = configSchema.shape.filex.parse({
    allowedAddresses: ['127.0.0.1:443'],
    resources,
  });
  const fetcher = jest
    .fn()
    .mockImplementationOnce(async () =>
      Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
        permissions,
      }),
    )
    .mockResolvedValue(Response.json({ files: [] }));
  const membership = jest.fn().mockResolvedValue(true);
  const json = jest.fn();
  const send = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = {
    json,
    send,
    setHeader: jest.fn(),
    status,
  } as unknown as Response;
  const req = {
    user: { _id: 'employee', tenantId: 'tenant', role: 'USER', email: 'employee@leaf.com.my' },
    params: { '0': '764', '1': 'api/files/manager' },
    query: {
      projectId: '764',
      action: 'index',
      path: 'Documents://764',
      uiBase: '/api/filex/native/764',
    },
  } as unknown as Request;
  const handlers = createFilexNativeHandlers({
    resolvePrincipal: jest.fn().mockResolvedValue({
      tenantId: 'tenant',
      riverUserId: 'employee',
      email: 'employee@leaf.com.my',
    }),
    getConfig: async () => config,
    authorizeFilexRole: jest.fn().mockResolvedValue(true),
    isFilexProjectEnabled: jest.fn().mockResolvedValue(true),
    isProjectMember: membership,
    logError: jest.fn(),
    fetcher: Object.assign(fetcher, { preconnect: jest.fn() }),
  });
  return { req, res, json, send, status, fetcher, membership, handlers };
}

it('bootstraps the original UI without exposing a FileX identity or server origin', async () => {
  const t = setup();
  await t.handlers.session(t.req, t.res);
  expect(t.json).toHaveBeenCalledWith({
    status: 'ready',
    resourceId: 'hillcrest:1',
    groupId: '764',
    rootPath: 'Documents://764',
    displayName: 'Hillcrest',
    canShareLinks: false,
  });
  expect(JSON.stringify(t.json.mock.calls)).not.toContain('employee@leaf.com.my');
});

it('exposes public-link capability only when the authenticated FileX identity has permission', async () => {
  const t = setup(undefined, ['share.links']);
  t.req.query = { projectId: '764' };

  await t.handlers.session(t.req, t.res);

  expect(t.json).toHaveBeenCalledWith(
    expect.objectContaining({ status: 'ready', canShareLinks: true }),
  );
});

it('provides the native Share with AI action only for the authorized project resource', async () => {
  const t = setup();
  t.req.query = { resourceId: 'hillcrest:1' };

  await t.handlers.pluginActions(t.req, t.res);

  expect(t.json).toHaveBeenCalledWith({
    actions: [
      expect.objectContaining({
        plugin: 'riverchat',
        id: 'share-with-ai',
        key: 'plugin:riverchat/share-with-ai',
        applies: { kind: 'file', multi: false, min: 1, max: 1 },
        view: 'share-with-ai',
        view_placement: 'page',
        read_only_ok: true,
      }),
    ],
    views: [],
  });
  expect(t.fetcher).toHaveBeenCalledTimes(1);
  expect(t.membership).toHaveBeenCalled();
});

it('fails closed for a stale project resource when listing Share with AI actions', async () => {
  const t = setup();
  t.req.query = { resourceId: 'hillcrest:2' };

  await t.handlers.pluginActions(t.req, t.res);

  expect(t.status).toHaveBeenCalledWith(409);
  expect(t.json).toHaveBeenCalledWith({ success: false, error_code: 'FILEX_RESOURCE_CHANGED' });
});

it('creates a project-confined public link and supports FileX generated PINs', async () => {
  const t = setup(undefined, ['share.links']);
  t.req.method = 'POST';
  t.req.params = { '0': '764', '1': 'api/files/share' };
  t.req.query = { resourceId: 'hillcrest:1' };
  t.req.body = {
    path: 'brf://Documents/764/report.pdf',
    password: true,
    expires_in: 86400,
    max_downloads: 5,
  };
  t.fetcher.mockResolvedValueOnce(Response.json({ url: 'https://files.example.test/s/token' }));

  await t.handlers.write(t.req, t.res);

  const [input, init] = t.fetcher.mock.calls[1];
  expect(new URL(String(input)).pathname).toBe('/api/files/share');
  expect(init).toMatchObject({
    method: 'POST',
    headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
  });
  expect(JSON.parse(String(init.body))).toEqual({
    path: 'Documents://764/report.pdf',
    password: true,
    expires_in: 86400,
    max_downloads: 5,
  });
});

it('rejects unsafe share expiry values before calling FileX', async () => {
  const t = setup(undefined, ['share.links']);
  t.req.method = 'POST';
  t.req.params = { '0': '764', '1': 'api/files/share' };
  t.req.query = { resourceId: 'hillcrest:1' };
  t.req.body = {
    path: 'brf://Documents/764/report.pdf',
    expires_in: 3651 * 24 * 60 * 60,
  };

  await t.handlers.write(t.req, t.res);

  expect(t.res.status).toHaveBeenCalledWith(400);
  expect(t.fetcher).toHaveBeenCalledTimes(1);
});

it('lists and revokes public links only through their project-scoped endpoints', async () => {
  const id = '42';
  const listing = setup(undefined, ['share.links']);
  listing.req.method = 'GET';
  listing.req.params = { '0': '764', '1': 'api/files/share' };
  listing.req.query = {
    resourceId: 'hillcrest:1',
    path: 'brf://Documents/764/report.pdf',
  };
  listing.fetcher.mockResolvedValueOnce(Response.json({ links: [] }));

  await listing.handlers.read(listing.req, listing.res);

  const listUrl = new URL(String(listing.fetcher.mock.calls[1][0]));
  expect(listUrl.pathname).toBe('/api/files/share');
  expect(listUrl.searchParams.get('path')).toBe('Documents://764/report.pdf');

  const revoke = setup(undefined, ['share.links']);
  revoke.req.method = 'DELETE';
  revoke.req.params = { '0': '764', '1': `api/files/share/${id}` };
  revoke.req.query = { resourceId: 'hillcrest:1' };
  revoke.fetcher.mockResolvedValueOnce(Response.json({ success: true }));

  await revoke.handlers.write(revoke.req, revoke.res);

  expect(revoke.fetcher.mock.calls[1][1]).toMatchObject({ method: 'DELETE' });
});

it('rejects public-link reads and writes when the FileX identity lacks share.links', async () => {
  const listing = setup();
  listing.req.method = 'GET';
  listing.req.params = { '0': '764', '1': 'api/files/share' };
  listing.req.query = { resourceId: 'hillcrest:1', path: 'brf://Documents/764/report.pdf' };

  await listing.handlers.read(listing.req, listing.res);

  expect(listing.res.status).toHaveBeenCalledWith(403);
  expect(listing.fetcher).toHaveBeenCalledTimes(1);

  const create = setup();
  create.req.method = 'POST';
  create.req.params = { '0': '764', '1': 'api/files/share' };
  create.req.query = { resourceId: 'hillcrest:1' };
  create.req.body = { path: 'brf://Documents/764/report.pdf' };

  await create.handlers.write(create.req, create.res);

  expect(create.res.status).toHaveBeenCalledWith(403);
  expect(create.fetcher).toHaveBeenCalledTimes(1);

  const revoke = setup();
  revoke.req.method = 'DELETE';
  revoke.req.params = { '0': '764', '1': 'api/files/share/42' };
  revoke.req.query = { resourceId: 'hillcrest:1' };

  await revoke.handlers.write(revoke.req, revoke.res);

  expect(revoke.res.status).toHaveBeenCalledWith(403);
  expect(revoke.fetcher).toHaveBeenCalledTimes(1);
});

it('forwards the native folder ACL query for confined paths and returns only requested rights', async () => {
  const t = setup();
  t.req.query = { action: 'allowed', resourceId: 'hillcrest:1' };
  t.req.body = {
    permissions: ['files.create'],
    items: [{ path: 'brf://Documents/764' }, { path: 'brf://Documents/764/Documents' }],
  };
  t.fetcher.mockResolvedValueOnce(
    Response.json({ allowed: [[], ['files.create', 'files.delete']] }),
  );

  await t.handlers.write(t.req, t.res);

  const [, init] = t.fetcher.mock.calls[1];
  expect(JSON.parse(String(init.body))).toEqual({
    permissions: ['files.create'],
    items: [{ path: 'Documents://764' }, { path: 'Documents://764/Documents' }],
  });
  expect(JSON.parse(String(t.send.mock.calls[0][0]))).toEqual({ allowed: [[], ['files.create']] });
});

it('blocks a folder ACL query outside the project before forwarding it', async () => {
  const t = setup();
  t.req.query = { action: 'allowed', resourceId: 'hillcrest:1' };
  t.req.body = { permissions: ['files.create'], items: [{ path: 'Documents://765/private' }] };

  await t.handlers.write(t.req, t.res);

  expect(t.fetcher).toHaveBeenCalledTimes(1);
  expect(t.send).not.toHaveBeenCalled();
});

it('forwards a confined native move to a different folder', async () => {
  const t = setup();
  t.req.query = { action: 'move', resourceId: 'hillcrest:1' };
  t.req.body = {
    path: 'brf://Documents/764',
    item: 'brf://Documents/764/destination',
    items: [{ path: 'brf://Documents/764/report.txt' }],
  };

  await t.handlers.write(t.req, t.res);

  const [, init] = t.fetcher.mock.calls[1];
  expect(JSON.parse(String(init.body))).toEqual({
    path: 'Documents://764',
    item: 'Documents://764/destination',
    items: [{ path: 'Documents://764/report.txt' }],
  });
});

it.each([
  {
    path: 'Documents://764',
    item: 'Documents://764',
    items: [{ path: 'Documents://764' }],
  },
  {
    path: 'Documents://764',
    item: 'Documents://764/report.txt/',
    items: [{ path: 'Documents://764/report.txt' }],
  },
  {
    path: 'Documents://764',
    item: 'Documents://764/folder/child',
    items: [{ path: 'Documents://764/folder' }],
  },
  {
    path: 'Documents://764',
    item: 'Documents://765',
    items: [{ path: 'Documents://764/report.txt' }],
  },
])('refuses an unsafe native move before provider mutation', async (body) => {
  const t = setup();
  t.req.query = { action: 'move', resourceId: 'hillcrest:1' };
  t.req.body = body;

  await t.handlers.write(t.req, t.res);

  expect(t.fetcher).toHaveBeenCalledTimes(1);
  expect(t.send).not.toHaveBeenCalled();
});

it('rejects duplicate project endpoints without offering a connection choice', async () => {
  const t = setup([
    {
      id: 'hillcrest-a',
      revision: 1,
      tenantId: 'tenant',
      groupId: '764',
      serverUrl: 'https://files-a.example.test',
      realm: 'hillcrest',
      rootPath: 'Documents://764',
      displayName: 'Hillcrest',
    },
    {
      id: 'hillcrest-b',
      revision: 1,
      tenantId: 'tenant',
      groupId: '764',
      serverUrl: 'https://files-b.example.test',
      realm: 'hillcrest',
      rootPath: 'Documents://764',
      displayName: 'Hillcrest',
    },
  ]);
  await t.handlers.session(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(503);
  expect(t.json).toHaveBeenCalledWith({
    success: false,
    error_code: 'FILEX_PROJECT_CONFIGURATION_INVALID',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('uses the only project endpoint directly without a caller-selected resource ID', async () => {
  const t = setup();
  await t.handlers.read(t.req, t.res);
  expect(t.fetcher).toHaveBeenCalledTimes(2);
  expect(
    t.fetcher.mock.calls.every(([input]) => new URL(String(input)).origin === 'https://127.0.0.1'),
  ).toBe(true);
  expect(t.send).toHaveBeenCalledWith(Buffer.from('{"files":[]}'));
});

it('rejects an unassigned cross-project resource without contacting any FileX endpoint', async () => {
  const t = setup([
    {
      id: 'hillcrest',
      revision: 1,
      tenantId: 'tenant',
      groupId: '764',
      serverUrl: 'https://files-a.example.test',
      realm: 'hillcrest',
      rootPath: 'Documents://764',
      displayName: 'Hillcrest',
    },
    {
      id: 'other-project',
      revision: 1,
      tenantId: 'tenant',
      groupId: '315',
      serverUrl: 'https://files-b.example.test',
      realm: 'hillcrest',
      rootPath: 'Documents://315',
      displayName: 'Hillcrest',
    },
  ]);
  t.req.query.resourceId = 'other-project:1';
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(404);
  expect(t.send).not.toHaveBeenCalled();
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('fails closed for duplicate project endpoints before querying either FileX service', async () => {
  const t = setup([
    {
      id: 'hillcrest-a',
      revision: 1,
      tenantId: 'tenant',
      groupId: '764',
      serverUrl: 'https://files-a.example.test',
      realm: 'hillcrest',
      rootPath: 'Documents://764',
      displayName: 'Hillcrest',
    },
    {
      id: 'hillcrest-b',
      revision: 1,
      tenantId: 'tenant',
      groupId: '764',
      serverUrl: 'https://files-b.example.test',
      realm: 'hillcrest',
      rootPath: 'Documents://764',
      displayName: 'Hillcrest',
    },
  ]);
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(503);
  expect(t.send).not.toHaveBeenCalled();
  expect(t.fetcher).not.toHaveBeenCalled();
});

it.each([
  'api/admin/users',
  'api/tokens',
  'api/auth/logout',
  'api/ai/upload',
  'api/files/pdf/notice.pdf',
])('refuses non-reader endpoint %s before provider access', async (endpoint) => {
  const t = setup();
  t.req.params[1] = endpoint;
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('refuses a manager mutation disguised as a GET', async () => {
  const t = setup();
  t.req.query.action = 'delete';
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('preserves the native listing format and injects only the proxy identity and root', async () => {
  const t = setup();
  await t.handlers.read(t.req, t.res);
  expect(t.send).toHaveBeenCalledWith(Buffer.from('{"files":[]}'));
  expect(t.fetcher.mock.calls[1][1].headers).toEqual({
    'X-Auth-User': 'employee',
    'X-Auth-Email': 'employee@leaf.com.my',
    'X-Filex-Root': 'Documents://764',
  });
});

it('translates the observed native brf path to the server wire format within the configured root', async () => {
  const t = setup();
  t.req.query.path = 'brf://Documents/764';
  await t.handlers.read(t.req, t.res);
  expect(t.fetcher.mock.calls[1][0].searchParams.get('path')).toBe('Documents://764');
  expect(t.send).toHaveBeenCalled();
});

it.each(['brf://Other/764', 'brf://Documents/315', 'brf://Documents/764/../315'])(
  'rejects native path %s without widening the bound storage/root',
  async (path) => {
    const t = setup();
    t.req.query.path = path;
    await t.handlers.read(t.req, t.res);
    expect(t.send).not.toHaveBeenCalled();
    expect(t.fetcher).toHaveBeenCalledTimes(1);
  },
);

it('removes global storage IDs from capabilities before sending them to the confined UI', async () => {
  const t = setup();
  t.req.params[1] = 'api/files/capabilities';
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        storage: { '1': {}, '4': {} },
        storage_drivers: ['local'],
        public_url: 'http://internal',
        pdf_preview: true,
        release: 'v0.59.0',
      }),
    );
  await t.handlers.read(t.req, t.res);
  expect(t.send).toHaveBeenCalledWith(Buffer.from('{"release":"v0.59.0"}'));
});

it('withholds the native listing if membership is revoked while reading', async () => {
  const t = setup();
  t.membership.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(403);
  expect(t.send).not.toHaveBeenCalled();
});

it('returns measured storage usage only for the assigned company drive', async () => {
  const t = setup();
  t.req.params[1] = 'api/files/quota/storages';
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        storages: [
          { name: 'Documents', used_bytes: 20 },
          { name: 'Other company', used_bytes: 99 },
        ],
      }),
    );
  await t.handlers.read(t.req, t.res);
  expect(JSON.parse(t.send.mock.calls[0][0].toString())).toEqual({
    storages: [{ name: 'Documents', used_bytes: 20 }],
  });
});

it('preserves null thumbnails and rewrites direct and folder-preview thumbnails for a subdirectory host', async () => {
  const t = setup();
  t.req.query.uiBase = '/chat/api/filex/native/764';
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        files: [
          { name: 'no-thumbnail', thumb_url: null },
          {
            name: 'folder',
            thumb_url: '/api/files/thumb/1?exp=1&sig=test',
            preview: [{ name: 'image', thumb_url: '/api/files/thumb/2?exp=1&sig=test' }],
          },
        ],
      }),
    );
  await t.handlers.read(t.req, t.res);
  expect(JSON.parse(t.send.mock.calls[0][0].toString())).toEqual({
    files: [
      { name: 'no-thumbnail', thumb_url: null },
      {
        name: 'folder',
        thumb_url: '/chat/api/filex/native/764/api/files/thumb/1?exp=1&sig=test',
        preview: [
          {
            name: 'image',
            thumb_url: '/chat/api/filex/native/764/api/files/thumb/2?exp=1&sig=test',
          },
        ],
      },
    ],
  });
  expect(t.fetcher.mock.calls[1][0].searchParams.has('uiBase')).toBe(false);
});

it('refuses a non-FileX folder-preview URL rather than passing host credentials to it', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({
        user: { email: 'employee@leaf.com.my', role: 'viewer' },
        realm: 'hillcrest',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ files: [{ preview: [{ thumb_url: 'https://outside.example/thumb' }] }] }),
    );
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(503);
  expect(t.send).not.toHaveBeenCalled();
});

it.each([
  'https://outside.example/api/filex/native/764',
  '//outside/api/filex/native/764',
  '/chat/../api/filex/native/764',
  '/api/filex/native/315',
])('refuses an unsafe or wrong-Group native base %s', async (uiBase) => {
  const t = setup();
  t.req.query.uiBase = uiBase;
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(400);
  expect(t.fetcher).not.toHaveBeenCalled();
});
