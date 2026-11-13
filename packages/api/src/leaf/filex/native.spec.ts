import { configSchema, Permissions, PermissionTypes } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import { createFilexNativeHandlers } from './native';

function setup() {
  const config = configSchema.shape.filex.parse({
    allowedAddresses: ['127.0.0.1:443'],
    resources: [
      {
        id: 'hillcrest',
        revision: 1,
        tenantId: 'tenant',
        groupId: '764',
        serverUrl: 'https://127.0.0.1',
        realm: 'hillcrest',
        rootPath: 'Documents://764',
        displayName: 'Hillcrest',
        identities: [{ riverUserId: 'employee', filexUserId: 2, tokenEnv: 'FILEX_READ_TOKEN' }],
      },
    ],
  });
  const fetcher = jest
    .fn()
    .mockImplementationOnce(async () =>
      Response.json({ user: { id: 2, role: 'viewer' }, realm: 'hillcrest' }),
    )
    .mockResolvedValue(Response.json({ files: [] }));
  const membership = jest.fn().mockResolvedValue(true);
  const json = jest.fn();
  const send = jest.fn();
  const res = {
    json,
    send,
    setHeader: jest.fn(),
    status: jest.fn().mockReturnValue({ json }),
  } as unknown as Response;
  const req = {
    user: { _id: 'employee', tenantId: 'tenant', role: 'USER' },
    params: { '0': '764', '1': 'api/files/manager' },
    query: {
      projectId: '764',
      action: 'index',
      path: 'Documents://764',
      uiBase: '/api/filex/native/764',
    },
  } as unknown as Request;
  const handlers = createFilexNativeHandlers({
    withTenantContext: jest.fn(),
    getConfig: async () => config,
    getSecret: () => 'server-credential',
    resolvePrincipal: async () => ({ tenantId: 'tenant', riverUserId: 'employee' }),
    getRoleByName: async (_req, _role) => ({
      permissions: {
        [PermissionTypes.NEXTCLOUD_FILES]: { [Permissions.READ]: true, [Permissions.USE]: true },
      },
    }),
    isProjectMember: membership,
    logError: jest.fn(),
    fetcher: Object.assign(fetcher, { preconnect: jest.fn() }),
  });
  return { req, res, json, send, fetcher, membership, handlers };
}

it('bootstraps the original UI without exposing a FileX token or server origin', async () => {
  const t = setup();
  await t.handlers.session(t.req, t.res);
  expect(t.json).toHaveBeenCalledWith({
    resourceId: 'hillcrest:1',
    groupId: '764',
    rootPath: 'Documents://764',
    displayName: 'Hillcrest',
  });
  expect(JSON.stringify(t.json.mock.calls)).not.toContain('server-credential');
});

it.each(['api/admin/users', 'api/tokens', 'api/auth/logout', 'api/ai/upload'])(
  'refuses non-reader endpoint %s before provider access',
  async (endpoint) => {
    const t = setup();
    t.req.params[1] = endpoint;
    await t.handlers.read(t.req, t.res);
    expect(t.res.status).toHaveBeenCalledWith(403);
    expect(t.fetcher).not.toHaveBeenCalled();
  },
);

it('refuses a manager mutation disguised as a GET', async () => {
  const t = setup();
  t.req.query.action = 'delete';
  await t.handlers.read(t.req, t.res);
  expect(t.res.status).toHaveBeenCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('preserves the native listing format and injects only the server credential and root', async () => {
  const t = setup();
  await t.handlers.read(t.req, t.res);
  expect(t.send).toHaveBeenCalledWith(Buffer.from('{"files":[]}'));
  expect(t.fetcher.mock.calls[1][1].headers).toEqual({
    Authorization: 'Bearer server-credential',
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
    .mockResolvedValueOnce(Response.json({ user: { id: 2, role: 'viewer' }, realm: 'hillcrest' }))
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
  expect(t.send).toHaveBeenCalledWith(Buffer.from('{"pdf_preview":true,"release":"v0.59.0"}'));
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
    .mockResolvedValueOnce(Response.json({ user: { id: 2, role: 'viewer' }, realm: 'hillcrest' }))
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
    .mockResolvedValueOnce(Response.json({ user: { id: 2, role: 'viewer' }, realm: 'hillcrest' }))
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
    .mockResolvedValueOnce(Response.json({ user: { id: 2, role: 'viewer' }, realm: 'hillcrest' }))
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
