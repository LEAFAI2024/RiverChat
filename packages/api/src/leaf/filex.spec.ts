import { configSchema, Permissions, PermissionTypes } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import { createFilexHandlers } from './filex';

function setup() {
  const config = configSchema.shape.filex.parse({
    allowedAddresses: ['127.0.0.1:443'],
    resources: [
      {
        id: 'alpha',
        revision: 1,
        tenantId: 'tenant-a',
        groupId: '764',
        serverUrl: 'https://127.0.0.1',
        realm: 'alpha',
        rootPath: 'docs://shared',
        displayName: 'Alpha documents',
        identities: [{ riverUserId: 'actor', filexUserId: 7, tokenEnv: 'FILEX_ALPHA_TOKEN' }],
      },
    ],
  });
  const json = jest.fn();
  const send = jest.fn();
  const status = jest.fn().mockReturnValue({ json, send });
  const res = { status, json, send, setHeader: jest.fn() } as unknown as Response;
  const req = {
    user: {
      _id: { toString: () => 'actor' },
      tenantId: 'tenant-a',
      role: 'USER',
      provider: 'leaf',
      idOnTheSource: 'leaf-actor',
    },
    query: { projectId: '764', path: '', resourceId: 'alpha:1' },
  } as unknown as Request;
  const fetcher = jest
    .fn()
    .mockImplementationOnce(async () =>
      Response.json({ user: { id: 7, role: 'viewer' }, realm: 'alpha' }),
    )
    .mockImplementation(async () =>
      Response.json({
        dirname: 'docs://shared',
        files: [
          {
            path: 'docs://shared/report.txt',
            basename: 'report.txt',
            type: 'file',
            size: 4,
            mime_type: 'text/plain',
            last_modified: 1794100000000,
          },
        ],
      }),
    );
  const deps = {
    withTenantContext: jest.fn(),
    getConfig: jest.fn().mockResolvedValue(config),
    getSecret: jest.fn().mockReturnValue('private-read-token'),
    resolvePrincipal: jest.fn().mockResolvedValue({ tenantId: 'tenant-a', riverUserId: 'actor' }),
    getRoleByName: jest.fn().mockResolvedValue({
      permissions: {
        [PermissionTypes.NEXTCLOUD_FILES]: { [Permissions.USE]: true, [Permissions.READ]: true },
      },
    }),
    isProjectMember: jest.fn().mockResolvedValue(true),
    logError: jest.fn(),
    fetcher: Object.assign(fetcher, { preconnect: jest.fn() }),
  };
  return {
    config,
    req,
    res,
    status,
    json,
    send,
    fetcher,
    deps,
    handlers: createFilexHandlers(deps),
  };
}

it('uses the authenticated tenant/group binding and returns only relative paths', async () => {
  const t = setup();
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(200);
  expect(t.json).toHaveBeenCalledWith(
    expect.objectContaining({
      resource: { id: 'alpha:1', projectId: '764', displayName: 'Alpha documents' },
      entries: [expect.objectContaining({ path: 'report.txt', name: 'report.txt' })],
    }),
  );
  expect(t.fetcher.mock.calls[1][1].headers).toEqual({
    Authorization: 'Bearer private-read-token',
    'X-Filex-Root': 'docs://shared',
  });
  expect(JSON.stringify(t.json.mock.calls)).not.toContain('private-read-token');
});

it('refuses a non-member before calling FileX', async () => {
  const t = setup();
  t.deps.isProjectMember.mockResolvedValue(false);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('allows an explicit read grant only for a verified project member', async () => {
  const t = setup();
  t.config.resources[0].identities[0].readGrant = true;
  t.deps.getRoleByName.mockResolvedValue(null);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(200);
  expect(t.deps.getRoleByName).not.toHaveBeenCalled();
});

it('does not apply an explicit read grant to a non-member', async () => {
  const t = setup();
  t.config.resources[0].identities[0].readGrant = true;
  t.deps.isProjectMember.mockResolvedValue(false);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('does not use another tenant or group binding', async () => {
  const t = setup();
  t.req.query.projectId = '765';
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(404);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it.each(['../report.txt', '%252e%252e/report.txt', '/other.txt'])(
  'rejects path traversal %s',
  async (path) => {
    const t = setup();
    t.req.query.path = path;
    await t.handlers.readFile(t.req, t.res);
    expect(t.status).toHaveBeenCalledWith(400);
    expect(t.fetcher).not.toHaveBeenCalled();
  },
);

it('rejects an admin credential and never lists files with it', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValue(Response.json({ user: { id: 7, role: 'admin' }, realm: 'alpha' }));
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.fetcher).toHaveBeenCalledTimes(1);
});

it('rejects a credential from another FileX realm', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValue(Response.json({ user: { id: 7, role: 'viewer' }, realm: 'beta' }));
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.fetcher).toHaveBeenCalledTimes(1);
});

it('rejects an upstream entry outside the configured root', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(Response.json({ user: { id: 7, role: 'viewer' }, realm: 'alpha' }))
    .mockResolvedValueOnce(
      Response.json({
        dirname: 'docs://shared',
        files: [
          {
            path: 'docs://other/secret.txt',
            basename: 'secret.txt',
            type: 'file',
          },
        ],
      }),
    );
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(JSON.stringify(t.json.mock.calls)).not.toContain('secret.txt');
});

it('rechecks membership after reading and withholds content after revocation', async () => {
  const t = setup();
  t.req.query.path = 'report.txt';
  t.deps.isProjectMember.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(Response.json({ user: { id: 7, role: 'viewer' }, realm: 'alpha' }))
    .mockResolvedValueOnce(new Response('data', { headers: { 'content-type': 'text/plain' } }));
  await t.handlers.readFile(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(403);
  expect(t.send).not.toHaveBeenCalled();
});

it('reads file bytes through the same scope', async () => {
  const t = setup();
  t.req.query.path = 'report.txt';
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(Response.json({ user: { id: 7, role: 'viewer' }, realm: 'alpha' }))
    .mockResolvedValueOnce(new Response('data', { headers: { 'content-type': 'text/plain' } }));
  await t.handlers.readFile(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(200);
  expect(t.send).toHaveBeenCalledWith(Buffer.from('data'));
});

it('does not expose provider exceptions or credentials', async () => {
  const t = setup();
  t.fetcher.mockReset().mockRejectedValue(new Error('private-read-token secret upstream detail'));
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.json).toHaveBeenCalledWith({ success: false, error_code: 'FILEX_UNAVAILABLE' });
});

it('rejects two companies bound to the same FileX realm', () => {
  const t = setup();
  expect(() =>
    configSchema.shape.filex.parse({
      ...t.config,
      resources: [t.config.resources[0], { ...t.config.resources[0], id: 'beta', groupId: '765' }],
    }),
  ).toThrow();
});

it('rejects a changed resource identity before reading content', async () => {
  const t = setup();
  t.req.query.path = 'report.txt';
  t.req.query.resourceId = 'old:1';
  await t.handlers.readFile(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(409);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('rejects a member without a matching FileX user binding before provider access', async () => {
  const t = setup();
  t.config.resources[0].identities[0].riverUserId = 'someone-else';
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('rejects a token belonging to another FileX user in the same company', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValue(Response.json({ user: { id: 8, role: 'viewer' }, realm: 'alpha' }));
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.fetcher).toHaveBeenCalledTimes(1);
});

it('rejects two RiverChat users sharing the same FileX account binding', () => {
  const t = setup();
  const resource = t.config.resources[0];
  expect(() =>
    configSchema.shape.filex.parse({
      ...t.config,
      resources: [
        {
          ...resource,
          identities: [
            resource.identities[0],
            { riverUserId: 'another-actor', filexUserId: 7, tokenEnv: 'FILEX_OTHER_TOKEN' },
          ],
        },
      ],
    }),
  ).toThrow();
});

it('rejects a read-only FileX grant that also carries upload credentials', () => {
  const t = setup();
  expect(() =>
    configSchema.shape.filex.parse({
      ...t.config,
      resources: [
        {
          ...t.config.resources[0],
          identities: [
            {
              ...t.config.resources[0].identities[0],
              readGrant: true,
              uploadTokenEnv: 'FILEX_ALPHA_UPLOAD_TOKEN',
            },
          ],
        },
      ],
    }),
  ).toThrow('Read-only FileX grants cannot include upload credentials');
});
