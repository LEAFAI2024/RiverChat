import { createHash } from 'node:crypto';
import { configSchema } from 'librechat-data-provider';
import type { FilexActorRequest, FilexDependencies } from '../filex';
import { createFilexOperations } from './operations';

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
  const files = new Map<string, 'file' | 'dir'>([
    ['report.txt', 'file'],
    ['destination', 'dir'],
  ]);
  const contents = new Map<string, Buffer>();
  let copyStatus = 'pending';
  let deleteStatus = 'pending';
  let writes = 0;
  let uploadAttempts = 0;
  let uploadResponseStatus: number | undefined;
  let uploadResponseCancelFails = false;
  let createAllowed = true;
  let previewOverride: Buffer | undefined;
  let malformedUploadListing = false;
  let previewRequestFails = false;
  let previewBodyFails = false;
  const membership = jest.fn().mockResolvedValue(true);
  const authorizeFilexRole = jest.fn().mockResolvedValue(true);
  const isFilexProjectEnabled = jest.fn().mockResolvedValue(true);
  const logError = jest.fn();
  const fetcher = jest.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/auth/me')
      return Response.json({ user: { email: 'employee@leaf.com.my' }, realm: 'hillcrest' });
    if (url.pathname === '/api/files/ops')
      return Response.json({
        ops: [
          { id: 23, kind: 'copy', status: copyStatus },
          { id: 44, kind: 'move', status: copyStatus },
          { id: 45, kind: 'delete', status: deleteStatus },
        ],
      });
    const action = url.searchParams.get('action');
    if (action === 'index') {
      const absolute = url.searchParams.get('path')!;
      const parent =
        absolute === 'Documents://764' ? '' : absolute.slice('Documents://764/'.length);
      const entries = [...files]
        .filter(
          ([path]) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '') === parent,
        )
        .map(([path, type]) => ({
          path: `Documents://764/${path}`,
          basename: path.slice(path.lastIndexOf('/') + 1),
          type,
        }));
      return Response.json({ dirname: absolute, files: entries });
    }
    if (action === 'allowed') {
      return Response.json({ allowed: [createAllowed ? ['files.create'] : []] });
    }
    if (action === 'upload') {
      uploadAttempts++;
      if (uploadResponseStatus !== undefined)
        return new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              if (uploadResponseCancelFails) throw new Error('error response body cancel failed');
            },
          }),
          { status: uploadResponseStatus },
        );
      const form = init?.body as FormData;
      const name = String(form.get('name[]'));
      const path = String(form.get('path')).slice('Documents://764'.length).replace(/^\//, '');
      const destination = [path, name].filter(Boolean).join('/');
      const file = form.get('file[]') as File;
      contents.set(destination, Buffer.from(await file.arrayBuffer()));
      files.set(destination, 'file');
      const entries = [...files]
        .filter(
          ([item]) => (item.includes('/') ? item.slice(0, item.lastIndexOf('/')) : '') === path,
        )
        .map(([item, type]) => ({
          path: `Documents://764/${item}`,
          basename: item.slice(item.lastIndexOf('/') + 1),
          type,
        }));
      return malformedUploadListing
        ? Response.json({ malformed: true })
        : Response.json({ dirname: `Documents://764/${path}`, files: entries });
    }
    if (action === 'preview') {
      if (previewRequestFails) throw new Error('preview connection dropped');
      const path = String(url.searchParams.get('path')).slice('Documents://764/'.length);
      const bytes = contents.get(path);
      if (!bytes) return new Response(null, { status: 404 });
      if (previewBodyFails)
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new Error('preview body read failed'));
            },
          }),
        );
      return new Response(new Uint8Array(previewOverride ?? bytes));
    }
    writes++;
    const body = JSON.parse(String(init?.body));
    if (action === 'newfolder') {
      const relative =
        body.path === 'Documents://764' ? '' : body.path.slice('Documents://764/'.length);
      files.set([relative, body.name].filter(Boolean).join('/'), 'dir');
      return Response.json({});
    }
    if (url.pathname === '/api/files/move') {
      const source = body.source[0].slice('Documents://764/'.length);
      const target =
        body.target === 'Documents://764' ? '' : body.target.slice('Documents://764/'.length);
      expect(body.sourceDir).toBe('Documents://764');
      const type = files.get(source)!;
      files.delete(source);
      files.set(
        [target, source.slice(source.lastIndexOf('/') + 1)].filter(Boolean).join('/'),
        type,
      );
      return Response.json({ op: { id: 44, kind: 'move', status: 'pending' } });
    }
    if (url.pathname === '/api/files/copy')
      return Response.json({ op: { id: 23, kind: 'copy', status: 'pending' } });
    if (url.pathname === '/api/files/delete')
      return Response.json({ op: { id: 45, kind: 'delete', status: 'pending' } }, { status: 202 });
    throw new Error('UNEXPECTED_PROVIDER_REQUEST');
  });
  const deps: FilexDependencies = {
    getConfig: async () => config,
    resolvePrincipal: async () => ({
      tenantId: 'tenant',
      riverUserId: 'employee',
      email: 'employee@leaf.com.my',
    }),
    authorizeFilexRole,
    isFilexProjectEnabled,
    isProjectMember: membership,
    logError,
    fetcher: Object.assign(fetcher, { preconnect: jest.fn() }),
  };
  return {
    config,
    req,
    files,
    fetcher,
    membership,
    service: createFilexOperations(deps),
    writes: () => writes,
    uploadAttempts: () => uploadAttempts,
    setUploadResponse: (status: number, cancelFails: boolean) => {
      uploadResponseStatus = status;
      uploadResponseCancelFails = cancelFails;
    },
    contents,
    authorizeFilexRole,
    isFilexProjectEnabled,
    logError,
    setCreateAllowed: (value: boolean) => {
      createAllowed = value;
    },
    setPreviewOverride: (value: Buffer | undefined) => {
      previewOverride = value;
    },
    setMalformedUploadListing: (value: boolean) => {
      malformedUploadListing = value;
    },
    setPreviewRequestFails: (value: boolean) => {
      previewRequestFails = value;
    },
    setPreviewBodyFails: (value: boolean) => {
      previewBodyFails = value;
    },
    setStatus: (value: string) => {
      copyStatus = value;
    },
    setDeleteStatus: (value: string) => {
      deleteStatus = value;
    },
  };
}

it('creates and verifies a folder inside the authorized root', async () => {
  const t = setup();
  await expect(
    t.service.execute(t.req, '764', 'newfolder', { path: '', name: 'new' }),
  ).resolves.toEqual({
    status: 'done',
    path: 'new',
    type: 'dir',
    resourceId: 'company:1',
    verification: 'directory_entry',
  });
});

it('moves a file and verifies destination and removal of source', async () => {
  const t = setup();
  await expect(
    t.service.execute(t.req, '764', 'move', { path: 'report.txt', target: 'destination' }),
  ).resolves.toEqual({ status: 'pending', operationId: 44 });
  t.setStatus('ok');
  await expect(t.service.status(t.req, '764', 44)).resolves.toEqual({
    status: 'done',
    path: 'destination/report.txt',
    type: 'file',
    resourceId: 'company:1',
    verification: 'directory_entry',
  });
  expect(t.files.has('report.txt')).toBe(false);
});

it('trashes one exact file and only confirms after the queued delete and source removal', async () => {
  const t = setup();
  await expect(t.service.execute(t.req, '764', 'delete', { path: 'report.txt' })).resolves.toEqual({
    status: 'pending',
    operationId: 45,
  });
  const deleteCall = t.fetcher.mock.calls.find(
    ([input]) => new URL(String(input)).pathname === '/api/files/delete',
  );
  expect(deleteCall?.[1]).toEqual(
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ source: ['Documents://764/report.txt'] }),
    }),
  );
  t.files.delete('report.txt');
  t.setDeleteStatus('ok');
  await expect(t.service.status(t.req, '764', 45)).resolves.toEqual({
    status: 'done',
    path: 'report.txt',
    type: 'file',
    resourceId: 'company:1',
    verification: 'trashed',
  });
});

it.each(['', '../secret'])('rejects unsafe delete path %s before any write', async (path) => {
  const t = setup();
  await expect(t.service.execute(t.req, '764', 'delete', { path })).rejects.toThrow();
  expect(t.writes()).toBe(0);
});

it.each([
  { path: '', target: 'destination' },
  { path: '../secret', target: 'destination' },
  { path: 'destination', target: 'destination/child' },
  { path: 'report.txt', target: '' },
])('rejects unsafe move before any write: %j', async (input) => {
  const t = setup();
  await expect(t.service.execute(t.req, '764', 'move', input)).rejects.toThrow();
  expect(t.writes()).toBe(0);
});

it('reports copy pending and verifies the matching operation before claiming completion', async () => {
  const t = setup();
  await expect(
    t.service.execute(t.req, '764', 'copy', { path: 'report.txt', target: 'destination' }),
  ).resolves.toEqual({ status: 'pending', operationId: 23 });
  await expect(t.service.status(t.req, '764', 23)).resolves.toEqual({
    status: 'pending',
    operationId: 23,
  });
  t.files.set('destination/report.txt', 'file');
  t.setStatus('ok');
  await expect(t.service.status(t.req, '764', 23)).resolves.toEqual({
    status: 'done',
    path: 'destination/report.txt',
    type: 'file',
    resourceId: 'company:1',
    verification: 'directory_entry',
  });
  expect(t.files.has('report.txt')).toBe(true);
});

it('refuses an unobserved operation ID without contacting FileX', async () => {
  const t = setup();
  await expect(t.service.status(t.req, '764', 44)).rejects.toMatchObject({
    code: 'FILEX_OPERATION_NOT_FOUND',
  });
  expect(t.fetcher).not.toHaveBeenCalled();
});

it('does not claim a failed copy was successful', async () => {
  const t = setup();
  await t.service.execute(t.req, '764', 'copy', { path: 'report.txt', target: 'destination' });
  t.setStatus('error');
  await expect(t.service.status(t.req, '764', 23)).resolves.toEqual({
    status: 'error',
    code: 'FILEX_COPY_FAILED',
  });
});

it('refuses writes after project membership is revoked', async () => {
  const t = setup();
  t.membership.mockResolvedValueOnce(true).mockResolvedValue(false);
  await expect(
    t.service.execute(t.req, '764', 'move', { path: 'report.txt', target: 'destination' }),
  ).rejects.toThrow();
  expect(t.writes()).toBe(0);
});

it("does not expose another actor's pending operation", async () => {
  const t = setup();
  await t.service.execute(t.req, '764', 'copy', { path: 'report.txt', target: 'destination' });
  const other = { user: { _id: 'another', tenantId: 'tenant' } } as unknown as FilexActorRequest;
  await expect(t.service.status(other, '764', 23)).rejects.toMatchObject({
    code: 'FILEX_OPERATION_NOT_FOUND',
  });
});

it('bounds outstanding copy records before sending a new write', async () => {
  const t = setup();
  t.config.assistantPendingOperationLimit = 1;
  t.files.set('second.txt', 'file');
  await t.service.execute(t.req, '764', 'copy', { path: 'report.txt', target: 'destination' });
  await expect(
    t.service.execute(t.req, '764', 'copy', { path: 'second.txt', target: 'destination' }),
  ).rejects.toMatchObject({ code: 'FILEX_OPERATION_LIMIT' });
  expect(t.writes()).toBe(1);
});

it('returns an unconfirmed error after a connection failure without retrying the write', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  t.fetcher.mockImplementation(async (input, init) => {
    if (new URL(String(input)).pathname === '/api/files/copy')
      throw new Error('connection dropped');
    return original(input, init);
  });
  await expect(
    t.service.execute(t.req, '764', 'copy', { path: 'report.txt', target: 'destination' }),
  ).rejects.toMatchObject({ code: 'FILEX_WRITE_UNCONFIRMED' });
  expect(
    t.fetcher.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/api/files/copy'),
  ).toHaveLength(1);
});

it('creates a file only after project and FileX create permissions, then verifies bytes and hash', async () => {
  const t = setup();
  const bytes = Buffer.from([0, 1, 2, 127, 128, 255]);
  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: 'destination',
      name: 'evidence.bin',
      contentBase64: bytes.toString('base64'),
    }),
  ).resolves.toEqual({
    status: 'done',
    path: 'destination/evidence.bin',
    type: 'file',
    resourceId: 'company:1',
    verification: 'directory_entry',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  expect(t.contents.get('destination/evidence.bin')).toEqual(bytes);
  expect(t.uploadAttempts()).toBe(1);
  expect(t.authorizeFilexRole).toHaveBeenCalledWith(t.req, 'tenant', 'employee');
  expect(t.isFilexProjectEnabled).toHaveBeenCalledWith('tenant', '764', true);
  const permissionCall = t.fetcher.mock.calls.find(
    ([input]) => new URL(String(input)).searchParams.get('action') === 'allowed',
  );
  expect(permissionCall?.[1]).toEqual(
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        permissions: ['files.create'],
        items: [{ path: 'Documents://764/destination' }],
      }),
    }),
  );
});

it('blocks file creation when the project service is disabled', async () => {
  const t = setup();
  t.isFilexProjectEnabled.mockResolvedValueOnce(false);
  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: '',
      name: 'blocked.txt',
      contentBase64: Buffer.from('blocked').toString('base64'),
    }),
  ).rejects.toMatchObject({ code: 'FILEX_PROJECT_SERVICE_DISABLED' });
  expect(t.uploadAttempts()).toBe(0);
});

it('blocks file creation when the FileX role is denied', async () => {
  const t = setup();
  t.authorizeFilexRole.mockResolvedValueOnce(false);
  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: '',
      name: 'blocked.txt',
      contentBase64: Buffer.from('blocked').toString('base64'),
    }),
  ).rejects.toMatchObject({ code: 'FILEX_ACCESS_DENIED' });
  expect(t.uploadAttempts()).toBe(0);
});

it('blocks file creation when FileX denies files.create', async () => {
  const t = setup();
  t.setCreateAllowed(false);
  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: '',
      name: 'blocked.txt',
      contentBase64: Buffer.from('blocked').toString('base64'),
    }),
  ).rejects.toMatchObject({ code: 'FILEX_UPLOAD_DENIED' });
  expect(t.uploadAttempts()).toBe(0);
});

it('does not overwrite an existing filename', async () => {
  const t = setup();
  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: '',
      name: 'report.txt',
      contentBase64: Buffer.from('replacement').toString('base64'),
    }),
  ).rejects.toMatchObject({ code: 'FILEX_DESTINATION_EXISTS' });
  expect(t.uploadAttempts()).toBe(0);
});

it('does not retry an upload after an unknown provider outcome', async () => {
  const t = setup();
  const original = t.fetcher.getMockImplementation()!;
  let attempts = 0;
  t.fetcher.mockImplementation(async (input, init) => {
    if (new URL(String(input)).searchParams.get('action') === 'upload') {
      attempts++;
      throw new Error('connection dropped after request');
    }
    return original(input, init);
  });
  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: '',
      name: 'uncertain.txt',
      contentBase64: Buffer.from('payload').toString('base64'),
    }),
  ).rejects.toMatchObject({ code: 'FILEX_UPLOAD_UNCONFIRMED' });
  expect(attempts).toBe(1);
});

it('does not claim a file was created when read-back bytes do not match', async () => {
  const t = setup();
  t.setPreviewOverride(Buffer.from('wrong content'));
  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: '',
      name: 'mismatch.txt',
      contentBase64: Buffer.from('expected content').toString('base64'),
    }),
  ).rejects.toMatchObject({ code: 'FILEX_UPLOAD_UNCONFIRMED' });
  expect(t.uploadAttempts()).toBe(1);
  expect(t.logError).toHaveBeenCalledWith(
    '[filex] File creation verification failed after upload',
    expect.any(Object),
  );
});

it.each([
  ['malformed upload listing', 'listing' as const],
  ['read-back request failure', 'request' as const],
  ['read-back body failure', 'body' as const],
])('reports an unconfirmed result after %s and never retries', async (_label, failure) => {
  const t = setup();
  if (failure === 'listing') t.setMalformedUploadListing(true);
  if (failure === 'request') t.setPreviewRequestFails(true);
  if (failure === 'body') t.setPreviewBodyFails(true);

  await expect(
    t.service.execute(t.req, '764', 'create', {
      path: '',
      name: 'uncertain.txt',
      contentBase64: Buffer.from('payload').toString('base64'),
    }),
  ).rejects.toMatchObject({ code: 'FILEX_UPLOAD_UNCONFIRMED' });
  expect(t.uploadAttempts()).toBe(1);
});

it.each([
  [500, 'FILEX_UPLOAD_UNCONFIRMED'],
  [409, 'FILEX_DESTINATION_EXISTS'],
  [412, 'FILEX_DESTINATION_EXISTS'],
])(
  'preserves upload status classification when cancelling the %i response body fails',
  async (status, expectedCode) => {
    const t = setup();
    t.setUploadResponse(status, true);

    await expect(
      t.service.execute(t.req, '764', 'create', {
        path: '',
        name: 'cancel-error.txt',
        contentBase64: Buffer.from('payload').toString('base64'),
      }),
    ).rejects.toMatchObject({ code: expectedCode });
    expect(t.uploadAttempts()).toBe(1);
    expect(t.logError).toHaveBeenCalledWith(
      '[filex] File creation error response cleanup failed',
      expect.any(Object),
    );
  },
);
