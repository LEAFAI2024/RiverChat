import { configSchema } from 'librechat-data-provider';
import type { Request, Response } from 'express';
import {
  canOpenOnlyOfficeFilex,
  createFilexHandlers,
  createFilexIdentitySynchronizer,
  findFilexResource,
} from './filex';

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
      },
    ],
  });
  const json = jest.fn();
  const send = jest.fn();
  const status = jest.fn().mockReturnValue({ json, send });
  const res = { status, json, send, setHeader: jest.fn() } as unknown as Response;
  const req = {
    user: { _id: { toString: () => 'actor' }, role: 'USER', email: 'actor@leaf.com.my' },
    query: { projectId: '764', path: '', resourceId: 'alpha:1' },
  } as unknown as Request;
  const fetcher = jest
    .fn()
    .mockImplementationOnce(async () =>
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'viewer' }, realm: 'alpha' }),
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
    resolvePrincipal: jest.fn().mockResolvedValue({
      tenantId: 'tenant-a',
      riverUserId: 'actor',
      email: 'actor@leaf.com.my',
    }),
    getConfig: jest.fn().mockResolvedValue(config),
    authorizeFilexRole: jest.fn().mockResolvedValue(true),
    isFilexProjectEnabled: jest.fn().mockResolvedValue(true),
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

it('cancels a rejected identity response before closing its connection and fails closed', async () => {
  const t = setup();
  const cancel = jest.fn();
  const response = new Response(new ReadableStream({ cancel }), { status: 401 });
  t.fetcher.mockReset().mockResolvedValue(response);
  await t.handlers.listEntries(t.req, t.res);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(t.fetcher).toHaveBeenCalledTimes(1);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.json).toHaveBeenCalledWith({ success: false, error_code: 'FILEX_UNAVAILABLE' });
  expect(t.deps.logError).toHaveBeenCalledWith('[filex] Access failed during provider identity', {
    type: 'Error',
    status: 401,
  });
  expect(t.deps.logError).toHaveBeenCalledWith('[filex] Read failed', {
    type: 'Error',
    status: 401,
  });
});

it('requires the new role permission instead of an individual legacy read grant', async () => {
  const t = setup();
  t.deps.authorizeFilexRole.mockResolvedValue(false);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenLastCalledWith(403);
});

it('requires current project membership before provider access', async () => {
  const t = setup();
  t.deps.isProjectMember.mockResolvedValue(false);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenLastCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('requires the project switch even for an assigned role', async () => {
  const t = setup();
  t.deps.isFilexProjectEnabled.mockResolvedValue(false);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenLastCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('requires a role grant', async () => {
  const t = setup();
  t.deps.authorizeFilexRole.mockResolvedValue(false);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenLastCalledWith(403);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it.each([
  ['role and active member can view or edit', true, true, true, true],
  ['role cannot bypass revoked membership', false, true, true, false],
  ['role cannot bypass disabled project', true, false, true, false],
  ['unassigned user is denied', true, true, false, false],
])('%s', (_label, isProjectMember, isProjectEnabled, hasRole, expected) => {
  expect(
    canOpenOnlyOfficeFilex({
      isProjectMember: Boolean(isProjectMember),
      isProjectEnabled: Boolean(isProjectEnabled),
      hasRole: Boolean(hasRole),
    }),
  ).toBe(expected);
});

it('uses the authenticated tenant/group binding and returns only relative paths', async () => {
  const t = setup();
  await t.handlers.listEntries(t.req, t.res);
  expect(t.deps.getConfig).toHaveBeenCalledWith(t.req, {
    tenantId: 'tenant-a',
    riverUserId: 'actor',
    email: 'actor@leaf.com.my',
  });
  expect(t.status).toHaveBeenCalledWith(200);
  expect(t.json).toHaveBeenCalledWith(
    expect.objectContaining({
      resource: { id: 'alpha:1', projectId: '764', displayName: 'Alpha documents' },
      entries: [expect.objectContaining({ path: 'report.txt', name: 'report.txt' })],
    }),
  );
  expect(t.fetcher.mock.calls[1][1].headers).toEqual({
    'X-Auth-User': 'actor',
    'X-Auth-Email': 'actor@leaf.com.my',
    'X-Filex-Root': 'docs://shared',
  });
  expect(JSON.stringify(t.json.mock.calls)).not.toContain('actor@leaf.com.my');
});

it('searches only under the selected folder and returns authorized relative entries', async () => {
  const t = setup();
  t.req.query.path = 'folder';
  t.req.query.query = 'lease';
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'viewer' }, realm: 'alpha' }),
    )
    .mockResolvedValueOnce(
      Response.json({
        results: [
          {
            storage: 'docs',
            path: '/shared/folder/subfolder/lease.pdf',
            name: 'lease.pdf',
            type: 'file',
          },
        ],
        total: 1,
        truncated: false,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        dirname: 'docs://shared/folder/subfolder',
        files: [
          {
            path: 'docs://shared/folder/subfolder/lease.pdf',
            basename: 'lease.pdf',
            type: 'file',
            size: 12,
            mime_type: 'application/pdf',
          },
        ],
      }),
    );

  await t.handlers.searchEntries(t.req, t.res);

  expect(t.status).toHaveBeenCalledWith(200);
  expect(t.json).toHaveBeenCalledWith(
    expect.objectContaining({
      path: 'folder',
      entries: [expect.objectContaining({ name: 'lease.pdf', path: 'folder/subfolder/lease.pdf' })],
      total: 1,
      truncated: false,
    }),
  );
  const searchUrl = new URL(String(t.fetcher.mock.calls[1][0]));
  expect(searchUrl.pathname).toBe('/api/files/search');
  expect(searchUrl.searchParams.get('q')).toBe('lease');
  expect(searchUrl.searchParams.get('scope')).toBe('name');
  expect(searchUrl.searchParams.get('under')).toBe('docs://shared/folder');
  const verifyUrl = new URL(String(t.fetcher.mock.calls[2][0]));
  expect(verifyUrl.pathname).toBe('/api/files/manager');
  expect(verifyUrl.searchParams.get('action')).toBe('index');
  expect(verifyUrl.searchParams.get('path')).toBe('docs://shared/folder/subfolder');
});

it('withholds search hits that are absent from the authorized folder listing', async () => {
  const t = setup();
  t.req.query.path = 'folder';
  t.req.query.query = 'lease';
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'viewer' }, realm: 'alpha' }),
    )
    .mockResolvedValueOnce(
      Response.json({
        results: [
          {
            storage: 'docs',
            path: '/shared/folder/subfolder/lease.pdf',
            name: 'lease.pdf',
            type: 'file',
          },
        ],
        total: 1,
        truncated: false,
      }),
    )
    .mockResolvedValueOnce(Response.json({ dirname: 'docs://shared/folder/subfolder', files: [] }));

  await t.handlers.searchEntries(t.req, t.res);

  expect(t.status).toHaveBeenCalledWith(409);
  expect(t.json).toHaveBeenCalledWith({
    success: false,
    error_code: 'FILEX_SEARCH_ENTRY_UNAVAILABLE',
  });
});

it('refuses a non-member before calling FileX', async () => {
  const t = setup();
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

it('does not use FileX roles to grant RiverChat login access', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'admin' }, realm: 'alpha' }),
    )
    .mockResolvedValueOnce(Response.json({ dirname: 'docs://shared', files: [] }));
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(200);
  expect(t.fetcher).toHaveBeenCalledTimes(2);
});

it('rejects a credential from another FileX realm', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValue(
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'viewer' }, realm: 'beta' }),
    );
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.fetcher).toHaveBeenCalledTimes(1);
});

it('rejects an upstream entry outside the configured root', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'viewer' }, realm: 'alpha' }),
    )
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
    .mockResolvedValueOnce(
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'viewer' }, realm: 'alpha' }),
    )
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
    .mockResolvedValueOnce(
      Response.json({ user: { email: 'actor@leaf.com.my', role: 'viewer' }, realm: 'alpha' }),
    )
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

it('rejects a no longer assigned resource identity before reading content', async () => {
  const t = setup();
  t.req.query.path = 'report.txt';
  t.req.query.resourceId = 'old:1';
  await t.handlers.readFile(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(404);
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('does not require an individual FileX identity binding', async () => {
  const t = setup();
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(200);
});

it('rejects a proxy identity that does not match the authenticated RiverChat email', async () => {
  const t = setup();
  t.fetcher
    .mockReset()
    .mockResolvedValue(
      Response.json({ user: { email: 'other@leaf.com.my', role: 'viewer' }, realm: 'alpha' }),
    );
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.fetcher).toHaveBeenCalledTimes(1);
});

it('keeps multiple project endpoints visible for runtime fail-closed handling', () => {
  const t = setup();
  const resource = t.config.resources[0];
  const config = configSchema.shape.filex.parse({
    ...t.config,
    resources: [resource, { ...resource, id: 'another', serverUrl: 'https://127.0.0.2' }],
  });
  expect(findFilexResource(config, 'tenant-a', '764')).toBeUndefined();
});

it('fails closed when a project has two configured FileX endpoints', async () => {
  const t = setup();
  const [original] = t.config.resources;
  const other = {
    ...original,
    id: 'other',
    serverUrl: 'https://127.0.0.2',
  };
  const config = configSchema.shape.filex.parse({
    ...t.config,
    allowedAddresses: [...t.config.allowedAddresses, '127.0.0.2:443'],
    resources: [other],
  });
  t.req.query.resourceId = undefined;
  const duplicate = configSchema.shape.filex.parse({
    ...config,
    resources: [
      config.resources[0],
      { ...config.resources[0], id: 'another', serverUrl: 'https://127.0.0.3' },
    ],
    allowedAddresses: [...config.allowedAddresses, '127.0.0.3:443'],
  });
  t.deps.getConfig.mockResolvedValue(duplicate);
  await t.handlers.listEntries(t.req, t.res);
  expect(t.status).toHaveBeenCalledWith(503);
  expect(t.json).toHaveBeenCalledWith({
    success: false,
    error_code: 'FILEX_PROJECT_CONFIGURATION_INVALID',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('synchronizes a basic FileX identity through /api/auth/me only', async () => {
  const t = setup();
  const synchronize = createFilexIdentitySynchronizer(t.deps);
  await synchronize(t.req, ['764']);

  expect(t.fetcher).toHaveBeenCalledTimes(1);
  expect(new URL(t.fetcher.mock.calls[0][0]).pathname).toBe('/api/auth/me');
  expect(t.fetcher.mock.calls[0][1].headers).toEqual({
    'X-Auth-User': 'actor',
    'X-Auth-Email': 'actor@leaf.com.my',
    'X-Filex-Root': 'docs://shared',
  });
});

it('does not run identity sync for users missing RiverChat FileX access', async () => {
  const t = setup();
  t.deps.authorizeFilexRole.mockResolvedValue(false);
  const synchronize = createFilexIdentitySynchronizer(t.deps);
  await expect(synchronize(t.req, ['764'])).rejects.toMatchObject({
    code: 'FILEX_ACCESS_DENIED',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('does not run identity sync for revoked project membership', async () => {
  const t = setup();
  t.deps.isProjectMember.mockResolvedValue(false);
  const synchronize = createFilexIdentitySynchronizer(t.deps);
  await expect(synchronize(t.req, ['764'])).rejects.toMatchObject({
    code: 'FILEX_ACCESS_DENIED',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('does not run identity sync for a disabled project service', async () => {
  const t = setup();
  t.deps.isFilexProjectEnabled.mockResolvedValue(false);
  const synchronize = createFilexIdentitySynchronizer(t.deps);
  await expect(synchronize(t.req, ['764'])).rejects.toMatchObject({
    code: 'FILEX_PROJECT_SERVICE_DISABLED',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('routes a single project to its configured FileX server without a caller endpoint choice', async () => {
  const t = setup();
  const [original] = t.config.resources;
  const other = {
    ...original,
    id: 'other',
    serverUrl: 'https://127.0.0.2',
  };
  const config = configSchema.shape.filex.parse({
    ...t.config,
    allowedAddresses: [...t.config.allowedAddresses, '127.0.0.2:443'],
    resources: [other],
  });
  t.req.query.resourceId = undefined;
  t.deps.getConfig.mockResolvedValue(config);
  await t.handlers.listEntries(t.req, t.res);

  expect(t.status).toHaveBeenCalledWith(200);
  expect(new URL(t.fetcher.mock.calls[0][0]).origin).toBe(other.serverUrl);
  expect(findFilexResource(config, 'tenant-a', '764')?.serverUrl).toBe(other.serverUrl);
});
