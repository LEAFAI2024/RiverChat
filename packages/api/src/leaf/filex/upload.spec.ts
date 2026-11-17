import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { configSchema } from 'librechat-data-provider';
import { createFilexUploadHandlers } from './upload';

function urlOf(input: Parameters<typeof fetch>[0]): URL {
  return new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
}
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
) {
  const config = configSchema.shape.filex.parse({
    allowedAddresses: ['127.0.0.1:443'],
    resources,
  });
  let role = 'user';
  let allowed = true;
  let writableFolder: string | undefined;
  let written = 'abc';
  let storedPath: string | undefined;
  let omitStoredType = false;
  let status = 200;
  let projectEnabled = true;
  let authorizeRole = true;
  const membership = jest.fn().mockResolvedValue(true);
  const logError = jest.fn();
  const getOfficeSaveOperation = jest.fn().mockResolvedValue({ status: 'pending' });
  const completeOfficeSaveOperation = jest.fn().mockResolvedValue({ status: 'complete' });
  const provider = jest.fn(async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
    const url = urlOf(input);
    const action = url.searchParams.get('action');
    if (url.pathname === '/api/auth/me')
      return Response.json({ user: { email: 'employee@leaf.com.my', role }, realm: 'hillcrest' });
    if (action === 'allowed') {
      const requested = JSON.parse(String(options?.body)) as { items: { path: string }[] };
      const canCreate = allowed && (!writableFolder || requested.items[0].path === writableFolder);
      return Response.json({ allowed: [canCreate ? ['files.create'] : []] });
    }
    if (action === 'index') {
      const path = url.searchParams.get('path') ?? 'Documents://764';
      return Response.json({
        dirname: path,
        files: [
          ...(path === 'Documents://764'
            ? [{ path: `${path}/Documents`, type: 'dir' as const }]
            : []),
          ...(storedPath?.startsWith(`${path}/`)
            ? [{ path: storedPath, ...(omitStoredType ? {} : { type: 'file' as const }) }]
            : []),
        ],
      });
    }
    if (action === 'preview') return new Response(written);
    if (action === 'upload' && options?.method === 'POST') {
      const form = options.body;
      const parent = form instanceof FormData ? String(form.get('path')) : 'Documents://764';
      const name = form instanceof FormData ? String(form.get('name[]')) : 'evidence.txt';
      const path = `${parent.replace(/\/$/, '')}/${name}`;
      return Response.json(
        {
          dirname: parent,
          files: [{ path }],
          error: 'private-provider-diagnostic',
        },
        { status },
      );
    }
    return Response.json({ success: false }, { status: 404 });
  });
  const handlers = createFilexUploadHandlers({
    resolvePrincipal: async () => ({
      tenantId: 'tenant',
      riverUserId: 'employee',
      email: 'employee@leaf.com.my',
    }),
    getConfig: async () => config,
    authorizeFilexRole: async () => authorizeRole,
    isFilexProjectEnabled: async () => projectEnabled,
    isProjectMember: membership,
    logError,
    getOnlyOfficeFilexSaveOperation: getOfficeSaveOperation,
    completeOnlyOfficeFilexSaveOperation: completeOfficeSaveOperation,
    fetcher: Object.assign(provider, { preconnect: jest.fn() }),
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: 'employee', _id: 'employee', tenantId: 'native-tenant', role: 'USER' },
    });
    next();
  });
  app.post('/upload', handlers.multipart);
  app.post(/^\/native\/([1-9]\d*)\/api\/files\/manager$/, handlers.native);
  app.get('/upload-capability', handlers.capability);
  const send = (name = 'evidence.txt', resourceId = 'hillcrest:1', projectId = '764') =>
    request(app)
      .post(`/upload?projectId=${projectId}&resourceId=${encodeURIComponent(resourceId)}`)
      .field('name[]', name)
      .attach('file[]', Buffer.from('abc'), name);
  return {
    app,
    config,
    provider,
    membership,
    getOfficeSaveOperation,
    completeOfficeSaveOperation,
    logError,
    send,
    role: (value: string) => {
      role = value;
    },
    allow: (value: boolean) => {
      allowed = value;
    },
    allowOnlyIn: (folder: string) => {
      writableFolder = folder;
    },
    written: (value: string) => {
      written = value;
    },
    storedPath: (value: string | undefined) => {
      storedPath = value;
    },
    omitStoredType: () => {
      omitStoredType = true;
    },
    status: (value: number) => {
      status = value;
    },
    projectEnabled: (value: boolean) => {
      projectEnabled = value;
    },
    authorizeRole: (value: boolean) => {
      authorizeRole = value;
    },
  };
}

it('accepts native multipart in the authorized root and verifies its contents', async () => {
  const t = setup();
  const response = await request(t.app)
    .post('/native/764/api/files/manager?resourceId=hillcrest%3A1&action=upload')
    .field('path', 'Documents://764')
    .field('name[]', 'evidence.txt')
    .attach('file[]', Buffer.from('abc'), 'evidence.txt');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    dirname: 'Documents://764',
    files: [{ path: 'Documents://764/evidence.txt' }],
  });
  expect(
    t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'preview'),
  ).toBe(true);
});

it('uses the authenticated proxy identity without a per-user FileX credential mapping', async () => {
  const t = setup();
  const response = await t.send();
  expect(response.status).toBe(200);
  const write = t.provider.mock.calls.find(
    ([url]) => urlOf(url).searchParams.get('action') === 'upload',
  );
  expect(write?.[1]?.headers).toMatchObject({
    'X-Auth-User': 'employee',
    'X-Auth-Email': 'employee@leaf.com.my',
    'X-Filex-Root': 'Documents://764',
  });
});

it('fails closed when a project has multiple configured FileX endpoints', async () => {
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
  const response = await t.send('picked.txt', 'hillcrest-b:1');
  expect(response.status).toBe(503);
  expect(response.body).toEqual({
    success: false,
    error_code: 'FILEX_PROJECT_CONFIGURATION_INVALID',
  });
  expect(t.provider).not.toHaveBeenCalled();
  expect(t.logError).toHaveBeenCalledWith(
    '[filex] Upload failed (FILEX_PROJECT_CONFIGURATION_INVALID)',
    { type: 'Error', status: 503 },
  );
});

it('rejects an upload without an explicit resource ID and does not select the first endpoint', async () => {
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
  const response = await request(t.app)
    .post('/upload?projectId=764')
    .field('name[]', 'picked.txt')
    .attach('file[]', Buffer.from('abc'), 'picked.txt');
  expect(response.status).toBe(400);
  expect(t.provider).not.toHaveBeenCalled();
});

it('rejects native upload outside its authorized root', async () => {
  const t = setup();
  const response = await request(t.app)
    .post('/native/764/api/files/manager?resourceId=hillcrest%3A1&action=upload')
    .field('path', 'Documents://315')
    .field('name[]', 'evidence.txt')
    .attach('file[]', Buffer.from('abc'), 'evidence.txt');
  expect(response.status).toBe(403);
  expect(
    t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'upload'),
  ).toBe(false);
});

it('reports upload transport readiness without using the root folder ACL', async () => {
  const t = setup();
  t.allow(false);
  const response = await request(t.app).get(
    '/upload-capability?projectId=764&resourceId=hillcrest%3A1',
  );
  expect(response.body).toEqual({
    status: 'ready',
    resourceId: 'hillcrest:1',
    maxUploadBytes: 10485760,
  });
  expect(
    t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'allowed'),
  ).toBe(false);
});

it.each([true, false])(
  'checks the native destination rather than the project root (allowed: %s)',
  async (writable) => {
    const t = setup();
    const parent = 'Documents://764/Documents';
    t.allowOnlyIn(writable ? parent : 'Documents://764');
    const response = await request(t.app)
      .post('/native/764/api/files/manager?resourceId=hillcrest%3A1&action=upload')
      .field('path', parent)
      .field('name[]', 'evidence.txt')
      .attach('file[]', Buffer.from('abc'), 'evidence.txt');
    expect(response.status).toBe(writable ? 200 : 403);
    const checks = t.provider.mock.calls.filter(
      ([url]) => urlOf(url).searchParams.get('action') === 'allowed',
    );
    expect(checks).toHaveLength(1);
    expect(JSON.parse(String(checks[0][1]?.body))).toEqual({
      permissions: ['files.create'],
      items: [{ path: parent }],
    });
    const writes = t.provider.mock.calls.filter(
      ([url]) => urlOf(url).searchParams.get('action') === 'upload',
    );
    expect(writes).toHaveLength(writable ? 1 : 0);
  },
);

it('reports project service disabled as a disabled upload capability', async () => {
  const t = setup();
  t.projectEnabled(false);

  const response = await request(t.app).get(
    '/upload-capability?projectId=764&resourceId=hillcrest%3A1',
  );

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ status: 'disabled' });
  expect(t.provider).not.toHaveBeenCalled();
});

it('reports denied RiverChat FileX role as a disabled upload capability', async () => {
  const t = setup();
  t.authorizeRole(false);

  const response = await request(t.app).get(
    '/upload-capability?projectId=764&resourceId=hillcrest%3A1',
  );

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ status: 'disabled' });
  expect(t.provider).not.toHaveBeenCalled();
});

it('rejects an upload after RiverChat revokes the FileX role', async () => {
  const t = setup();
  t.authorizeRole(false);

  const response = await t.send();

  expect(response.status).toBe(403);
  expect(t.provider).not.toHaveBeenCalled();
});

it('reports ready upload capability using the same role and project authorization', async () => {
  const t = setup();
  const response = await request(t.app).get(
    '/upload-capability?projectId=764&resourceId=hillcrest%3A1',
  );
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    status: 'ready',
    resourceId: 'hillcrest:1',
    maxUploadBytes: 10485760,
  });
  expect(t.provider.mock.calls.some(([url]) => urlOf(url).pathname === '/api/auth/me')).toBe(true);
  expect(t.membership).toHaveBeenCalled();
});

it('returns only a receipt after exact byte and hash readback with the authenticated proxy identity', async () => {
  const t = setup();
  const response = await t.send();
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    name: 'evidence.txt',
    path: 'evidence.txt',
    size: 3,
    sha256: createHash('sha256').update('abc').digest('hex'),
  });
  const write = t.provider.mock.calls.find(
    ([url]) => urlOf(url).searchParams.get('action') === 'upload',
  );
  expect(write?.[1]?.headers).toMatchObject({
    'X-Auth-User': 'employee',
    'X-Auth-Email': 'employee@leaf.com.my',
    'X-Filex-Root': 'Documents://764',
  });
  const form = write?.[1]?.body;
  if (!(form instanceof FormData)) throw new Error('Multipart required');
  expect(form.get('path')).toBe('Documents://764');
  expect(form.get('expect')).toBe('none');
  expect(JSON.stringify(response.body)).not.toContain('private-');
});
it('completes an Office FileX save operation only after the uploaded bytes are read back and verified', async () => {
  const t = setup();
  const operationId = 'c4464327-c810-4e52-a24c-bf6819e485ce';
  const sessionId = 'c4464327-c810-4e52-a24c-bf6819e485cd';
  const response = await t
    .send('report (Edited).xlsx')
    .field('relativePath[]', 'Documents/report (Edited).xlsx')
    .field('onlyOfficeOperationId', operationId)
    .field('onlyOfficeSessionId', sessionId)
    .field('onlyOfficeCurrentSessionId', sessionId);
  const sha256 = createHash('sha256').update('abc').digest('hex');
  const evidence = {
    userId: 'employee',
    tenantId: 'native-tenant',
    accessScopeId: 'native-tenant',
    filexProjectId: '764',
    filexResourceId: 'hillcrest:1',
    sessionId,
    currentSessionId: sessionId,
    operationId,
    destinationPath: 'Documents/report (Edited).xlsx',
    sha256,
    bytes: 3,
  };

  expect(response.status).toBe(200);
  expect(t.getOfficeSaveOperation).toHaveBeenCalledWith(evidence);
  expect(t.completeOfficeSaveOperation).toHaveBeenCalledWith(evidence);
});
it.each([409, 412])(
  'recovers an ambiguous Office upload on %s only when destination bytes match',
  async (status) => {
    const t = setup();
    t.status(status);
    t.storedPath('Documents://764/Documents/report (Edited).xlsx');
    const response = await t
      .send('report (Edited).xlsx')
      .field('relativePath[]', 'Documents/report (Edited).xlsx')
      .field('onlyOfficeOperationId', 'c4464327-c810-4e52-a24c-bf6819e485ce')
      .field('onlyOfficeSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd')
      .field('onlyOfficeCurrentSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd');

    expect(response.status).toBe(200);
    expect(response.body.path).toBe('Documents/report (Edited).xlsx');
    expect(t.completeOfficeSaveOperation).toHaveBeenCalledTimes(1);
  },
);
it('verifies matching saved bytes when FileX omits the listing entry type', async () => {
  const t = setup();
  t.status(409);
  t.storedPath('Documents://764/Documents/report (Edited).xlsx');
  t.omitStoredType();
  const response = await t
    .send('report (Edited).xlsx')
    .field('relativePath[]', 'Documents/report (Edited).xlsx')
    .field('onlyOfficeOperationId', 'c4464327-c810-4e52-a24c-bf6819e485ce')
    .field('onlyOfficeSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd')
    .field('onlyOfficeCurrentSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd');

  expect(response.status).toBe(200);
  expect(t.completeOfficeSaveOperation).toHaveBeenCalledTimes(1);
});
it.each([409, 412])(
  'does not complete an ambiguous Office upload on %s when the destination differs',
  async (status) => {
    const t = setup();
    t.status(status);
    t.storedPath('Documents://764/Documents/report (Edited).xlsx');
    t.written('different bytes');
    const response = await t
      .send('report (Edited).xlsx')
      .field('relativePath[]', 'Documents/report (Edited).xlsx')
      .field('onlyOfficeOperationId', 'c4464327-c810-4e52-a24c-bf6819e485ce')
      .field('onlyOfficeSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd')
      .field('onlyOfficeCurrentSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd');

    expect(response.status).toBe(status);
    expect(response.body.error_code).toBe('FILEX_UPLOAD_UNCONFIRMED');
    expect(t.completeOfficeSaveOperation).not.toHaveBeenCalled();
  },
);
it('refuses an Office upload without a matching durable pending operation', async () => {
  const t = setup();
  t.getOfficeSaveOperation.mockResolvedValueOnce(null);
  const response = await t
    .send('report (Edited).xlsx')
    .field('relativePath[]', 'Documents/report (Edited).xlsx')
    .field('onlyOfficeOperationId', 'c4464327-c810-4e52-a24c-bf6819e485ce')
    .field('onlyOfficeSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd')
    .field('onlyOfficeCurrentSessionId', 'c4464327-c810-4e52-a24c-bf6819e485cd');

  expect(response.status).toBe(409);
  expect(
    t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'upload'),
  ).toBe(false);
  expect(t.completeOfficeSaveOperation).not.toHaveBeenCalled();
});
it.each(['viewer', 'admin'])(
  'uses FileX files.create permission instead of the identity role %s',
  async (role) => {
    const t = setup();
    t.role(role);
    const response = await t.send();
    expect(response.status).toBe(200);
    expect(
      t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'upload'),
    ).toBe(true);
  },
);
it('refuses a valid user without create permission', async () => {
  const t = setup();
  t.allow(false);
  const response = await t.send();
  expect(response.status).toBe(403);
  expect(
    t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'upload'),
  ).toBe(false);
});
it('refuses foreign group and changed resource before contacting the provider', async () => {
  const t = setup();
  expect((await t.send('evidence.txt', 'hillcrest:1', '315')).status).toBe(404);
  expect((await t.send('evidence.txt', 'hillcrest:2')).status).toBe(409);
  expect(t.provider).not.toHaveBeenCalled();
});
it.each(['../other.txt', '..', 'bad\\name.txt', '%2e%2e%2fescape.txt'])(
  'refuses unsafe filename %s',
  async (name) => {
    const t = setup();
    const response = await t.send(name);
    expect(response.status).toBe(400);
    expect(
      t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'upload'),
    ).toBe(false);
  },
);
it('refuses a client supplied destination rather than changing company roots', async () => {
  const t = setup();
  const response = await t.send().field('path', 'Other://315');
  expect(response.status).toBe(400);
});
it.each([202, 403, 412, 507])('never reports completion for provider status %s', async (status) => {
  const t = setup();
  t.status(status);
  const response = await t.send();
  expect(response.status).toBe(status === 202 ? 502 : status);
  expect(response.body).toEqual({ success: false, error_code: 'FILEX_UPLOAD_UNCONFIRMED' });
});
it('does not claim success when stored bytes differ', async () => {
  const t = setup();
  t.written('xyz');
  const response = await t.send();
  expect(response.status).toBe(502);
  expect(response.body.error_code).toBe('FILEX_UPLOAD_UNCONFIRMED');
});
it('does not send bytes after group membership is revoked', async () => {
  const t = setup();
  t.membership.mockResolvedValueOnce(true).mockResolvedValue(false);
  const response = await t.send();
  expect(response.status).toBe(403);
  expect(
    t.provider.mock.calls.some(([url]) => urlOf(url).searchParams.get('action') === 'upload'),
  ).toBe(false);
});
it('does not expose staged upload or operation polling routes', async () => {
  const t = setup();
  expect((await request(t.app).post('/upload/begin')).status).toBe(404);
  expect((await request(t.app).get('/ops/1')).status).toBe(404);
});
it('aborts an in-flight provider transfer when the client disconnects', async () => {
  const t = setup();
  let started!: () => void;
  let cancelled!: () => void;
  let providerSignal: AbortSignal | null | undefined;
  const begun = new Promise<void>((resolve) => {
    started = resolve;
  });
  const stopped = new Promise<void>((resolve) => {
    cancelled = resolve;
  });
  const original = t.provider.getMockImplementation();
  if (!original) throw new Error('Provider required');
  t.provider.mockImplementation(async (url, options) => {
    if (urlOf(url).searchParams.get('action') !== 'upload') return original(url, options);
    const signal = options?.signal;
    providerSignal = signal;
    if (!signal) throw new Error('Abort signal required');
    started();
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          cancelled();
          reject(new Error('aborted'));
        },
        { once: true },
      );
    });
  });
  const server = t.app.listen(0);
  const wire = request(server)
    .post('/upload?projectId=764&resourceId=hillcrest%3A1')
    .field('name[]', 'evidence.txt')
    .attach('file[]', Buffer.from('abc'), 'evidence.txt');
  const pending = wire.then(
    () => undefined,
    () => undefined,
  );
  try {
    await begun;
    wire.abort();
    await stopped;
    await pending;
    expect(providerSignal?.aborted).toBe(true);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});
