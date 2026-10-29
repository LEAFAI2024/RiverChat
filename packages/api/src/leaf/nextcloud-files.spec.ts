jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));
jest.mock('node:dns', () => ({ ...jest.requireActual('node:dns'), lookup: jest.fn() }));

import dns from 'node:dns';
import { lookup } from 'node:dns/promises';
import { Agent } from 'undici';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { NextcloudFileResourceRecord } from '@librechat/data-schemas';
import type { NextFunction, Response } from 'express';
import type { NextcloudFilesDeps } from './nextcloud-files';
import { createNextcloudFilesHandlers, resolveNextcloudFilesConfig } from './nextcloud-files';
import * as auth from '~/auth/agent';
import { FoundationError } from './foundation/types';

describe('Nextcloud Files app configuration', () => {
  it('loads defaults and the configured values from the app configuration', () => {
    expect(resolveNextcloudFilesConfig({ config: {} }).requestTimeoutMs).toBe(15000);
    expect(
      resolveNextcloudFilesConfig({ config: { nextcloudFiles: { requestTimeoutMs: 3000 } } })
        .requestTimeoutMs,
    ).toBe(3000);
  });

  it('rejects invalid configured values', () => {
    expect(() =>
      resolveNextcloudFilesConfig({ config: { nextcloudFiles: { requestTimeoutMs: 1 } } }),
    ).toThrow();
  });

  it('rejects unknown configuration keys instead of silently using defaults', () => {
    expect(() =>
      resolveNextcloudFilesConfig({ config: { nextcloudFiles: { maxFileByte: 1 } } }),
    ).toThrow();
  });
});

const resource: NextcloudFileResourceRecord & { encryptedAppPassword: string } = {
  id: 'resource-id',
  tenantId: 'tenant-a',
  projectId: '764',
  serverUrl: 'https://cloud.example.com/nextcloud',
  displayName: 'Hillcrest documents',
  username: 'files-service',
  rootPath: '/Shared',
  credentialPresent: true,
  active: true,
  revision: 1,
  createdBy: 'actor-id',
  updatedBy: 'actor-id',
  encryptedAppPassword: 'ciphertext',
};

const lookupAll: (hostname: string, options: { all: true }) => Promise<dns.LookupAddress[]> =
  lookup;

function setup(
  overrides: Omit<Partial<NextcloudFilesDeps>, 'fetcher'> & { fetcher?: jest.Mock } = {},
) {
  const json = jest.fn();
  const send = jest.fn();
  const setHeader = jest.fn();
  const status = jest.fn().mockReturnValue({ json, send });
  const req = {
    user: { _id: { toString: () => 'actor-id' }, tenantId: 'tenant-a', role: 'MANAGER' },
    query: { projectId: '764', path: '', resourceId: 'resource-id' },
  };
  const res = { status, json, setHeader, send } as unknown as Response;
  const fetcher = jest
    .fn()
    .mockResolvedValue(
      new Response(
        '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/nextcloud/remote.php/dav/files/files-service/Shared/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:response><d:href>/nextcloud/remote.php/dav/files/files-service/Shared/report.txt</d:href><d:propstat><d:prop><d:resourcetype/><d:displayname>Report</d:displayname><d:getcontentlength>2048</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
        { status: 207 },
      ),
    );
  const activeFetcher = overrides.fetcher ?? fetcher;
  const deps: NextcloudFilesDeps = {
    withTenantContext: jest.fn((_tenantId: string, next: NextFunction) => next()),
    getRoleByName: jest.fn().mockResolvedValue({
      permissions: {
        [PermissionTypes.NEXTCLOUD_FILES]: { [Permissions.USE]: true, [Permissions.READ]: true },
      },
    }),
    findNextcloudFileResourceForProject: jest.fn().mockResolvedValue(resource),
    getConfig: jest.fn().mockResolvedValue({
      requestTimeoutMs: 15_000,
      maxDirectoryResponseBytes: 2_097_152,
      maxFileBytes: 10_485_760,
      allowedAddresses: [],
    }),
    decryptSecret: jest.fn().mockReturnValue('app-secret'),
    isProjectMember: jest.fn().mockResolvedValue(true),
    logError: jest.fn(),
    ...overrides,
    fetcher: Object.assign(activeFetcher, { preconnect: jest.fn() }),
  };
  return {
    req,
    res,
    status,
    json,
    send,
    setHeader,
    fetcher: jest.mocked(activeFetcher),
    deps,
    handlers: createNextcloudFilesHandlers(deps),
  };
}

describe('Nextcloud Files handlers', () => {
  beforeEach(() => {
    jest
      .mocked(lookupAll)
      .mockReset()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    jest.mocked(dns.lookup).mockReset();
  });

  it('accepts equivalent DAV paths with a literal at-sign and percent encoding', async () => {
    const root = '/nextcloud/remote.php/dav/files/user@example.com/Shared/';
    const body = `<d:multistatus xmlns:d="DAV:"><d:response><d:href>${root}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:response><d:href>${root}report.txt</d:href><d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
    const fetcher = jest.fn().mockResolvedValue(new Response(body, { status: 207 }));
    const context = setup({
      fetcher,
      findNextcloudFileResourceForProject: jest.fn().mockResolvedValue({ ...resource, username: 'user@example.com' }),
    });
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(200);
    expect(context.json).toHaveBeenCalledWith(expect.objectContaining({ entries: [expect.objectContaining({ path: 'report.txt' })] }));
  });

  it.each([
    '/nextcloud/remote.php/dav/files/user@example.com/Other/file.txt',
    '/nextcloud/remote.php/dav/files/user@example.com/Shared/sub/file.txt',
    '/nextcloud/remote.php/dav/files/user@example.com/Shared/report%2fsecret',
    'https://other.example.com/nextcloud/remote.php/dav/files/user@example.com/Shared/file.txt',
  ])('rejects out-of-scope DAV href with an encoded account %#', async (href) => {
    const root = '/nextcloud/remote.php/dav/files/user@example.com/Shared/';
    const body = `<multistatus xmlns="DAV:"><response><href>${root}</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response><response><href>${href}</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
    const context = setup({
      fetcher: jest.fn().mockResolvedValue(new Response(body, { status: 207 })),
      findNextcloudFileResourceForProject: jest.fn().mockResolvedValue({ ...resource, username: 'user@example.com' }),
    });
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(502);
  });

  it('rejects equivalent encoded duplicate DAV entries', async () => {
    const root = '/nextcloud/remote.php/dav/files/user@example.com/Shared/';
    const item = (href: string) => `<response><href>${href}</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
    const body = `<multistatus xmlns="DAV:"><response><href>${root}</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>${item(`${root}report%40example.txt`)}${item(`${root}report@example.txt`)}</multistatus>`;
    const context = setup({
      fetcher: jest.fn().mockResolvedValue(new Response(body, { status: 207 })),
      findNextcloudFileResourceForProject: jest.fn().mockResolvedValue({ ...resource, username: 'user@example.com' }),
    });
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(502);
  });

  it('keeps a double-encoded separator filename unsupported with an encoded account', async () => {
    const root = '/nextcloud/remote.php/dav/files/user@example.com/Shared/';
    const body = `<multistatus xmlns="DAV:"><response><href>${root}</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response><response><href>${root}report%252Fsecret</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
    const context = setup({
      fetcher: jest.fn().mockResolvedValue(new Response(body, { status: 207 })),
      findNextcloudFileResourceForProject: jest.fn().mockResolvedValue({ ...resource, username: 'user@example.com' }),
    });
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(200);
    expect(context.json).toHaveBeenCalledWith(expect.objectContaining({ entries: [expect.objectContaining({ path: 'report%2Fsecret', unsupported: true })] }));
  });

  it('does not expose a listing if membership is revoked while reading', async () => {
    const isProjectMember = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const context = setup({ isProjectMember });
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(403);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_PROJECT_ACCESS_DENIED',
    });
    expect(context.status).not.toHaveBeenCalledWith(200);
  });

  it('does not expose a listing if the role is revoked while reading', async () => {
    const getRoleByName = jest.fn().mockResolvedValue({
      permissions: {
        [PermissionTypes.NEXTCLOUD_FILES]: { [Permissions.USE]: true, [Permissions.READ]: false },
      },
    });
    const context = setup({ getRoleByName });
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(403);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_ACCESS_DENIED',
    });
    expect(context.status).not.toHaveBeenCalledWith(200);
  });

  it('does not expose content if its assignment changes while reading', async () => {
    const find = jest
      .fn()
      .mockResolvedValueOnce(resource)
      .mockResolvedValueOnce({ ...resource, revision: 2 });
    const fetcher = jest
      .fn()
      .mockResolvedValue(
        new Response('private content', { status: 200, headers: { 'content-type': 'text/plain' } }),
      );
    const context = setup({ findNextcloudFileResourceForProject: find, fetcher });
    context.req.query.path = 'report.txt';
    await context.handlers.readFile(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.send).not.toHaveBeenCalled();
  });

  it.each([
    '<d:multistatus xmlns:d="DAV:"><d:response>',
    '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/nextcloud/remote.php/dav/files/files-service/Shared/</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response></d:multistatus>',
    '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/nextcloud/remote.php/dav/files/files-service/Shared/</d:href><d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response></d:multistatus>',
    '<!DOCTYPE foo><d:multistatus xmlns:d="DAV:"/>',
    '<multistatus xmlns="DAV:"><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/</href><href>/other/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>',
  ])('reports malformed or failed DAV listings as provider errors', async (body) => {
    const context = setup();
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(502);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_PROVIDER_FAILED',
    });
  });

  it('rejects invalid UTF-8 in the DAV response', async () => {
    const context = setup();
    context.fetcher.mockResolvedValueOnce(
      new Response(Uint8Array.from([0xc3, 0x28]), { status: 207 }),
    );
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(502);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_PROVIDER_FAILED',
    });
  });

  it('accepts optional failed properties but reads only successful DAV properties', async () => {
    const context = setup();
    const body =
      '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/nextcloud/remote.php/dav/files/files-service/Shared/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:response><d:href>/nextcloud/remote.php/dav/files/files-service/Shared/report.txt</d:href><d:propstat><d:prop><d:displayname>Incorrect</d:displayname></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat><d:propstat><d:prop><d:resourcetype/><d:displayname>Report</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(200);
    expect(context.json).toHaveBeenCalledWith(
      expect.objectContaining({
        entries: [expect.objectContaining({ name: 'Report', path: 'report.txt' })],
      }),
    );
  });

  it('excludes the current subdirectory itself from its listing', async () => {
    const context = setup();
    context.req.query.path = 'sub';
    const body =
      '<multistatus xmlns="DAV:"><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/sub/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/sub/report.txt</href><propstat><prop><resourcetype/><displayname>Report</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>';
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(200);
    expect(context.json).toHaveBeenCalledWith(
      expect.objectContaining({ entries: [expect.objectContaining({ path: 'sub/report.txt' })] }),
    );
  });

  it('lists a file whose name contains a literal percent sign', async () => {
    const context = setup();
    const body =
      '<multistatus xmlns="DAV:"><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/100%25.txt</href><propstat><prop><resourcetype/><displayname>100%.txt</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>';
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(200);
    expect(context.json).toHaveBeenCalledWith(
      expect.objectContaining({ entries: [expect.objectContaining({ path: '100%.txt' })] }),
    );
  });

  it('shows a literal encoded-separator filename as unsupported without failing the directory', async () => {
    const context = setup();
    const body =
      '<multistatus xmlns="DAV:"><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/report%252F.txt</href><propstat><prop><resourcetype/><displayname>report%2F.txt</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>';
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(200);
    expect(context.json).toHaveBeenCalledWith(
      expect.objectContaining({
        entries: [expect.objectContaining({ path: 'report%2F.txt', unsupported: true })],
      }),
    );
  });

  it('refuses direct reads of unsupported encoded-separator names', async () => {
    const context = setup();
    context.req.query.path = 'report%2F.txt';
    await context.handlers.readFile(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it.each([
    '/nextcloud/remote.php/dav/files/files-service/Other/file.txt',
    '/nextcloud/remote.php/dav/files/files-service/Shared/dir/file.txt',
    '/nextcloud/remote.php/dav/files/files-service/Shared/report%2Fsecret',
  ])('rejects DAV entries outside the requested direct folder', async (href) => {
    const context = setup();
    const body = `<multistatus xmlns="DAV:"><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response><response><href>${href}</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(502);
  });

  it.each([
    ['/nextcloud/remote.php/dav/files/files-service/report.txt', 200],
    ['/nextcloud/remote.php/dav/files/other/report.txt', 502],
  ])('enforces the assigned root when it is the account root', async (href, expected) => {
    const context = setup({
      findNextcloudFileResourceForProject: jest
        .fn()
        .mockResolvedValue({ ...resource, rootPath: '/' }),
    });
    const body = `<multistatus xmlns="DAV:"><response><href>/nextcloud/remote.php/dav/files/files-service/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response><response><href>${href}</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(expected);
  });

  it('rejects duplicate DAV entries for the same file', async () => {
    const context = setup();
    const item =
      '<response><href>/nextcloud/remote.php/dav/files/files-service/Shared/report.txt</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response>';
    const body = `<multistatus xmlns="DAV:"><response><href>/nextcloud/remote.php/dav/files/files-service/Shared/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>${item}${item}</multistatus>`;
    context.fetcher.mockResolvedValueOnce(new Response(body, { status: 207 }));
    await context.handlers.listEntries(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(502);
  });

  describe.each(['listEntries', 'readFile'] as const)('%s Project validation', (handler) => {
    it.each([
      [new FoundationError('SESSION_INVALID'), 401, 'LEAF_SESSION_REQUIRED'],
      [
        new FoundationError('LEAF_PROJECT_DIRECTORY_UNAVAILABLE'),
        503,
        'LEAF_PROJECT_DIRECTORY_UNAVAILABLE',
      ],
      [
        new FoundationError('LEAF_PROJECT_MEMBERSHIP_UNVERIFIED'),
        503,
        'LEAF_PROJECT_MEMBERSHIP_UNVERIFIED',
      ],
      [
        new Error('database password and query are secret'),
        503,
        'LEAF_PROJECT_MEMBERSHIP_UNVERIFIED',
      ],
      [
        new FoundationError('unexpected sensitive detail'),
        503,
        'LEAF_PROJECT_MEMBERSHIP_UNVERIFIED',
      ],
    ])('fails closed for membership error %#', async (error, status, errorCode) => {
      const context = setup({ isProjectMember: jest.fn().mockRejectedValue(error) });
      context.req.query.path = 'report.txt';

      await context.handlers[handler](context.req as never, context.res);

      expect(context.status).toHaveBeenCalledWith(status);
      expect(context.json).toHaveBeenCalledWith({ success: false, error_code: errorCode });
      expect(JSON.stringify(context.json.mock.calls)).not.toContain('database password');
      expect(JSON.stringify(context.json.mock.calls)).not.toContain('unexpected sensitive detail');
      expect(context.deps.findNextcloudFileResourceForProject).not.toHaveBeenCalled();
      expect(context.deps.getConfig).not.toHaveBeenCalled();
      expect(context.deps.decryptSecret).not.toHaveBeenCalled();
      expect(context.fetcher).not.toHaveBeenCalled();
    });

    it('denies non-members before resolving a resource or contacting the provider', async () => {
      const context = setup({ isProjectMember: jest.fn().mockResolvedValue(false) });
      context.req.query.path = 'report.txt';

      await context.handlers[handler](context.req as never, context.res);

      expect(context.status).toHaveBeenCalledWith(403);
      expect(context.json).toHaveBeenCalledWith({
        success: false,
        error_code: 'NEXTCLOUD_FILES_PROJECT_ACCESS_DENIED',
      });
      expect(context.deps.findNextcloudFileResourceForProject).not.toHaveBeenCalled();
      expect(context.fetcher).not.toHaveBeenCalled();
    });
  });

  it('lists only the assigned Project folder after role and membership checks', async () => {
    const context = setup();

    await context.handlers.listEntries(context.req as never, context.res);

    expect(context.deps.isProjectMember).toHaveBeenCalledWith(
      context.req,
      'tenant-a',
      '764',
      'actor-id',
    );
    expect(context.fetcher.mock.calls[0][0].toString()).toBe(
      'https://cloud.example.com/nextcloud/remote.php/dav/files/files-service/Shared/',
    );
    expect(context.fetcher.mock.calls[0][1].headers.Authorization).toBe(
      `Basic ${Buffer.from('files-service:app-secret').toString('base64')}`,
    );
    expect(context.deps.decryptSecret).toHaveBeenCalledWith('ciphertext');
    expect(context.json.mock.calls[0][0]).toMatchObject({
      resource: { id: 'resource-id', projectId: '764' },
      entries: [{ name: 'Report', path: 'report.txt', directory: false, size: 2048 }],
    });
    expect(JSON.stringify(context.json.mock.calls[0][0])).not.toContain('app-secret');
  });

  it('rejects traversal paths before requesting Nextcloud', async () => {
    const context = setup();
    context.req.query.path = '../private';

    await context.handlers.listEntries(context.req as never, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('uses the SSRF-safe dispatcher for a public listing and closes it after reading', async () => {
    const connect = jest.spyOn(auth, 'createSSRFSafeUndiciConnect');
    const close = jest.spyOn(Agent.prototype, 'close');
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    const context = setup();

    await context.handlers.listEntries(context.req as never, context.res);

    expect(lookup).toHaveBeenCalledWith('cloud.example.com', { all: true });
    expect(connect).toHaveBeenCalledWith([], '443');
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(context.fetcher).toHaveBeenCalledTimes(1);
    expect(context.fetcher.mock.calls[0][1]).toMatchObject({
      method: 'PROPFIND',
      redirect: 'error',
      signal: expect.any(AbortSignal),
      dispatcher: expect.any(Agent),
    });
    expect(close).toHaveBeenCalled();
    expect(context.fetcher.mock.calls[0][1].dispatcher.closed).toBe(true);
    expect(close.mock.contexts[0]).toBe(context.fetcher.mock.calls[0][1].dispatcher);
    expect(context.status).toHaveBeenCalledWith(200);
  });

  it.each(['https://127.0.0.1', 'https://[::1]', 'https://169.254.169.254', resource.serverUrl])(
    'blocks private listing host %s before credentials or dispatch',
    async (serverUrl) => {
      jest.mocked(lookupAll).mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
      const connect = jest.spyOn(auth, 'createSSRFSafeUndiciConnect');
      const context = setup({
        findNextcloudFileResourceForProject: jest
          .fn()
          .mockResolvedValue({ ...resource, serverUrl }),
      });

      await context.handlers.listEntries(context.req as never, context.res);

      expect(context.status).toHaveBeenCalledWith(503);
      expect(context.json).toHaveBeenCalledWith({
        success: false,
        error_code: 'NEXTCLOUD_FILES_URL_INVALID',
      });
      expect(context.deps.decryptSecret).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
      expect(context.fetcher).not.toHaveBeenCalled();
    },
  );

  it.each(['8443', '443'])(
    'preserves private-host exemptions only on the configured port (%s)',
    async (port) => {
      const connect = jest.spyOn(auth, 'createSSRFSafeUndiciConnect');
      const context = setup({
        findNextcloudFileResourceForProject: jest
          .fn()
          .mockResolvedValue({ ...resource, serverUrl: `https://127.0.0.1:${port}` }),
      });
      context.fetcher.mockResolvedValueOnce(
        new Response(
          '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/remote.php/dav/files/files-service/Shared/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
          { status: 207 },
        ),
      );
      jest.mocked(context.deps.getConfig).mockResolvedValue({
        ...(await context.deps.getConfig()),
        allowedAddresses: ['127.0.0.1:8443'],
      });

      await context.handlers.listEntries(context.req as never, context.res);

      if (port === '8443') {
        expect(connect).toHaveBeenCalledWith(['127.0.0.1:8443'], '8443');
        expect(context.fetcher).toHaveBeenCalledTimes(1);
        expect(context.status).toHaveBeenCalledWith(200);
      } else {
        expect(context.fetcher).not.toHaveBeenCalled();
        expect(context.status).toHaveBeenCalledWith(503);
      }
    },
  );

  it('rejects DNS rebinding through the listing dispatcher connect lookup', async () => {
    const connect = jest.spyOn(auth, 'createSSRFSafeUndiciConnect');
    const close = jest.spyOn(Agent.prototype, 'close');
    const checked = jest.fn();
    jest.mocked(dns.lookup).mockImplementation(((
      _host: string,
      _options: unknown,
      callback: (error: NodeJS.ErrnoException | null, address: string, family: number) => void,
    ) => {
      callback(null, '127.0.0.1', 4);
    }) as typeof dns.lookup);
    const context = setup({
      fetcher: jest.fn().mockImplementation(async () => {
        const { lookup: connectLookup } = connect.mock.results[0].value;
        await new Promise((resolve, reject) => {
          connectLookup('cloud.example.com', {}, (error: Error | null) => {
            checked(error);
            if (error) reject(error);
            else resolve(undefined);
          });
        });
        throw new Error('Private connect lookup unexpectedly succeeded');
      }),
    });

    await context.handlers.listEntries(context.req as never, context.res);

    expect(dns.lookup).toHaveBeenCalled();
    expect(checked).toHaveBeenCalledWith(expect.objectContaining({ code: 'ESSRF' }));
    expect(context.deps.logError).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(context.fetcher.mock.calls[0][1].dispatcher.closed).toBe(true);
    expect(context.status).toHaveBeenCalledWith(502);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_PROVIDER_FAILED',
    });
  });

  it.each([
    ['request failure', new Error('request failed')],
    ['abort', new DOMException('request aborted', 'AbortError')],
    ['redirect rejection', new TypeError('redirect rejected')],
  ])('closes the listing dispatcher on %s', async (_label, error) => {
    const close = jest.spyOn(Agent.prototype, 'close');
    const context = setup({ fetcher: jest.fn().mockRejectedValue(error) });

    await context.handlers.listEntries(context.req as never, context.res);

    expect(close).toHaveBeenCalled();
    expect(context.fetcher.mock.calls[0][1].dispatcher.closed).toBe(true);
    expect(context.status).toHaveBeenCalledWith(502);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_PROVIDER_FAILED',
    });
  });

  it('cancels oversized listing bodies and closes the dispatcher', async () => {
    const close = jest.spyOn(Agent.prototype, 'close');
    const cancel = jest.fn();
    const providerResponse = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(11));
        },
        cancel,
      }),
      { status: 207 },
    );
    const context = setup({ fetcher: jest.fn().mockResolvedValue(providerResponse) });
    jest.mocked(context.deps.getConfig).mockResolvedValue({
      ...(await context.deps.getConfig()),
      maxDirectoryResponseBytes: 10,
    });

    await context.handlers.listEntries(context.req as never, context.res);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalled();
    expect(context.fetcher.mock.calls[0][1].dispatcher.closed).toBe(true);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_RESPONSE_TOO_LARGE',
    });
  });

  it('closes the listing dispatcher when reading the body fails', async () => {
    const close = jest.spyOn(Agent.prototype, 'close');
    const context = setup({
      fetcher: jest.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new DOMException('body aborted', 'AbortError'));
            },
          }),
          { status: 207 },
        ),
      ),
    });

    await context.handlers.listEntries(context.req as never, context.res);

    expect(close).toHaveBeenCalled();
    expect(context.fetcher.mock.calls[0][1].dispatcher.closed).toBe(true);
    expect(context.status).toHaveBeenCalledWith(502);
  });

  it('rejects double-encoded traversal before requesting Nextcloud', async () => {
    const context = setup();
    context.req.query.path = '%252e%252e/private';

    await context.handlers.listEntries(context.req as never, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('rejects empty path segments before requesting Nextcloud', async () => {
    const context = setup();
    context.req.query.path = 'folder//file.txt';

    await context.handlers.listEntries(context.req as never, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('rejects invalid stored resource paths before requesting Nextcloud', async () => {
    const context = setup({
      findNextcloudFileResourceForProject: jest
        .fn()
        .mockResolvedValue({ ...resource, rootPath: '/Shared/%2e%2e/private' }),
    });

    await context.handlers.listEntries(context.req as never, context.res);

    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('rejects double-encoded traversal in stored resource paths', async () => {
    const context = setup({
      findNextcloudFileResourceForProject: jest
        .fn()
        .mockResolvedValue({ ...resource, rootPath: '/Shared/%252e%252e/private' }),
    });

    await context.handlers.listEntries(context.req as never, context.res);

    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it.each([301, 401, 403, 500])(
    'cancels DAV error %s and closes the dispatcher',
    async (status) => {
      const close = jest.spyOn(Agent.prototype, 'close');
      const providerResponse = new Response('provider denied', { status });
      const cancel = jest.spyOn(providerResponse.body!, 'cancel');
      const context = setup({ fetcher: jest.fn().mockResolvedValue(providerResponse) });

      await context.handlers.listEntries(context.req as never, context.res);

      expect(cancel).toHaveBeenCalled();
      expect(close).toHaveBeenCalled();
      expect(context.fetcher.mock.calls[0][1].dispatcher.closed).toBe(true);
      expect(context.status).toHaveBeenCalledWith(502);
    },
  );

  it('does not resolve a resource for a non-member Project user', async () => {
    const context = setup({ isProjectMember: jest.fn().mockResolvedValue(false) });

    await context.handlers.listEntries(context.req as never, context.res);

    expect(context.status).toHaveBeenCalledWith(403);
    expect(context.deps.findNextcloudFileResourceForProject).not.toHaveBeenCalled();
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('reads assigned file content and only inlines explicitly safe media types', async () => {
    const context = setup({
      fetcher: jest.fn().mockResolvedValue(
        new Response('safe document', {
          status: 200,
          headers: { 'content-type': 'text/plain', 'content-length': '13' },
        }),
      ),
    });
    context.req.query.path = 'folder/report.txt';

    await context.handlers.readFile(context.req as never, context.res);

    expect(context.fetcher.mock.calls[0][0].toString()).toBe(
      'https://cloud.example.com/nextcloud/remote.php/dav/files/files-service/Shared/folder/report.txt',
    );
    expect(context.fetcher.mock.calls[0][1].redirect).toBe('error');
    expect(context.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      "inline; filename*=UTF-8''report.txt",
    );
    expect(context.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(context.send).toHaveBeenCalledWith(Buffer.from('safe document'));
    expect(context.fetcher.mock.calls[0][1].headers.Authorization).toBe(
      `Basic ${Buffer.from('files-service:app-secret').toString('base64')}`,
    );
  });

  it('reads a file whose name contains a literal percent sign', async () => {
    const context = setup({
      fetcher: jest.fn().mockResolvedValue(new Response('content', { status: 200 })),
    });
    context.req.query.path = '100%.txt';
    await context.handlers.readFile(context.req as never, context.res);
    expect(context.fetcher.mock.calls[0][0].toString()).toContain('/100%25.txt');
    expect(context.send).toHaveBeenCalledWith(Buffer.from('content'));
  });

  it('forces unknown content types to download as octet-stream', async () => {
    const context = setup({
      fetcher: jest
        .fn()
        .mockResolvedValue(
          new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }),
        ),
    });
    context.req.query.path = 'image.svg';

    await context.handlers.readFile(context.req as never, context.res);

    expect(context.setHeader).toHaveBeenCalledWith('Content-Type', 'application/octet-stream');
    expect(context.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      "attachment; filename*=UTF-8''image.svg",
    );
  });

  it('rejects oversized content and does not read files for non-members', async () => {
    const oversizedResponse = new Response(new Uint8Array(12), {
      status: 200,
      headers: { 'content-length': '12' },
    });
    const cancel = jest.spyOn(oversizedResponse.body!, 'cancel');
    const oversized = setup({
      getConfig: jest.fn().mockResolvedValue({
        requestTimeoutMs: 15_000,
        maxDirectoryResponseBytes: 2_097_152,
        maxFileBytes: 10,
        allowedAddresses: [],
      }),
      fetcher: jest.fn().mockResolvedValue(oversizedResponse),
    });
    oversized.req.query.path = 'large.bin';
    await oversized.handlers.readFile(oversized.req as never, oversized.res);
    expect(oversized.status).toHaveBeenCalledWith(413);
    expect(cancel).toHaveBeenCalled();

    const nonMember = setup({ isProjectMember: jest.fn().mockResolvedValue(false) });
    nonMember.req.query.path = 'private.txt';
    await nonMember.handlers.readFile(nonMember.req as never, nonMember.res);
    expect(nonMember.status).toHaveBeenCalledWith(403);
    expect(nonMember.deps.findNextcloudFileResourceForProject).not.toHaveBeenCalled();
    expect(nonMember.fetcher).not.toHaveBeenCalled();
  });

  it('rejects private Nextcloud hosts unless explicitly allowed', async () => {
    const context = setup({
      findNextcloudFileResourceForProject: jest
        .fn()
        .mockResolvedValue({ ...resource, serverUrl: 'https://127.0.0.1' }),
    });
    context.req.query.path = 'private.txt';

    await context.handlers.readFile(context.req as never, context.res);

    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('rejects a changed resource before decrypting credentials or fetching content', async () => {
    const context = setup();
    context.req.query.path = 'private.txt';
    context.req.query.resourceId = 'previous-resource';
    await context.handlers.readFile(context.req as never, context.res);
    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.deps.decryptSecret).not.toHaveBeenCalled();
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it.each([undefined, '', ['resource-id'], 'x'.repeat(129), 'bad\nsource'])(
    'rejects invalid resource identity %p before requesting Nextcloud',
    async (resourceId) => {
      const context = setup();
      await context.handlers.readFile(
        {
          ...context.req,
          query: { ...context.req.query, path: 'report.txt', resourceId },
        } as never,
        context.res,
      );
      expect(context.status).toHaveBeenCalledWith(400);
      expect(context.deps.findNextcloudFileResourceForProject).not.toHaveBeenCalled();
      expect(context.fetcher).not.toHaveBeenCalled();
    },
  );
});
