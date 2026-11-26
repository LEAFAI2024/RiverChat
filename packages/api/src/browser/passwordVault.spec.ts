import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createBrowserPasswordVaultHandlers } from './passwordVault';

jest.mock(
  'librechat-data-provider',
  () => ({
    Permissions: { USE: 'USE' },
    PermissionTypes: { BROWSER: 'BROWSER' },
  }),
  { virtual: true },
);

const USER_ID = '111111111111111111111111';
const TENANT_ID = 'tenant-test';
const ENCRYPTION_KEY = 'a'.repeat(64);

function makeRequest(body: unknown = {}, userOverrides: Record<string, unknown> = {}) {
  return {
    body,
    params: {},
    user: { id: USER_ID, tenantId: TENANT_ID, role: 'USER', ...userOverrides },
    config: { config: { capabilityHub: { localPoc: { enabled: true } } } },
    app: { locals: { capabilityHubMCPComposition: {} } },
  } as unknown as ServerRequest;
}

function makeResponse() {
  return {
    set: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    end: jest.fn(),
  } as unknown as Response & {
    set: jest.Mock;
    status: jest.Mock;
    json: jest.Mock;
    end: jest.Mock;
  };
}

function makeHandler(overrides: Record<string, unknown> = {}) {
  const methods = {
    listBrowserPasswordCredentials: jest.fn().mockResolvedValue([]),
    createBrowserPasswordCredential: jest.fn().mockResolvedValue({
      id: 'credential-1',
      origin: 'https://lib.example.com',
      hostname: 'lib.example.com',
      username: 'reader',
      passwordPresent: true,
      updatedAt: '2026-11-24T00:00:00.000Z',
    }),
    updateBrowserPasswordCredential: jest.fn().mockResolvedValue({
      status: 'updated',
      entry: {
        id: 'credential-1',
        origin: 'https://lib.example.com',
        hostname: 'lib.example.com',
        username: 'reader',
        passwordPresent: true,
        updatedAt: '2026-11-24T00:00:00.000Z',
      },
    }),
    deleteBrowserPasswordCredential: jest.fn().mockResolvedValue(true),
  };
  const dependencies = {
    getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    methods,
    getEncryptionKey: () => ENCRYPTION_KEY,
    withTenant: async (_scope: unknown, operation: () => Promise<unknown>) => operation(),
    ...overrides,
  };
  return {
    handlers: createBrowserPasswordVaultHandlers(dependencies as never),
    dependencies,
    methods,
  };
}

describe('Browser password vault handlers', () => {
  it('requires an authenticated tenant, enabled Browser capability, and BROWSER.USE', async () => {
    const { handlers, dependencies, methods } = makeHandler();
    const response = makeResponse();

    await handlers.list(makeRequest({}, { tenantId: undefined }), response);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(dependencies.getRoleByName).not.toHaveBeenCalled();
    expect(methods.listBrowserPasswordCredentials).not.toHaveBeenCalled();
  });

  it('denies users without Browser USE permission', async () => {
    const { handlers, dependencies, methods } = makeHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: false } } }),
    });
    const response = makeResponse();

    await handlers.list(makeRequest(), response);

    expect(response.status).toHaveBeenCalledWith(403);
    expect(dependencies.getRoleByName).toHaveBeenCalledWith('USER');
    expect(methods.listBrowserPasswordCredentials).not.toHaveBeenCalled();
  });

  it('uses the request-scoped role reader for LEAF users', async () => {
    const getRoleByName = jest.fn();
    const getRoleForRequest = jest
      .fn()
      .mockResolvedValue({ permissions: { BROWSER: { USE: true } } });
    const { handlers, methods } = makeHandler({ getRoleByName, getRoleForRequest });
    const req = makeRequest({}, { provider: 'leaf' });
    const response = makeResponse();

    await handlers.list(req, response);

    expect(getRoleForRequest).toHaveBeenCalledWith(req, 'USER');
    expect(getRoleByName).not.toHaveBeenCalled();
    expect(methods.listBrowserPasswordCredentials).toHaveBeenCalledTimes(1);
  });

  it('accepts a bare site host, stores only HTTPS origin, and never returns plaintext or ciphertext', async () => {
    const { handlers, methods } = makeHandler();
    const response = makeResponse();
    const password = 'synthetic-password-for-test-only';

    await handlers.create(
      makeRequest({ site: 'lib.example.com/library?view=all', username: 'reader', password }),
      response,
    );

    expect(response.status).toHaveBeenCalledWith(201);
    expect(methods.createBrowserPasswordCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        userId: USER_ID,
        origin: 'https://lib.example.com',
        hostname: 'lib.example.com',
        username: 'reader',
        encryptedPassword: expect.stringMatching(/^v1:[\da-f]+:[\da-f]+:[\da-f]+$/),
      }),
    );
    const stored = methods.createBrowserPasswordCredential.mock.calls[0]?.[0] as {
      encryptedPassword: string;
    };
    expect(stored.encryptedPassword).not.toBe(password);
    expect(response.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(JSON.stringify(response.json.mock.calls[0]?.[0])).not.toContain(password);
    expect(JSON.stringify(response.json.mock.calls[0]?.[0])).not.toContain('encryptedPassword');
  });

  it('rejects non-HTTPS URLs and caller-supplied ownership fields', async () => {
    const { handlers, methods } = makeHandler();
    const httpResponse = makeResponse();
    await handlers.create(
      makeRequest({ site: 'http://lib.example.com', username: 'reader', password: 'synthetic' }),
      httpResponse,
    );
    expect(httpResponse.status).toHaveBeenCalledWith(400);

    const ownerResponse = makeResponse();
    await handlers.create(
      makeRequest({
        site: 'lib.example.com',
        username: 'reader',
        password: 'synthetic',
        tenantId: 'attacker-tenant',
        userId: '222222222222222222222222',
      }),
      ownerResponse,
    );
    expect(ownerResponse.status).toHaveBeenCalledWith(400);
    expect(methods.createBrowserPasswordCredential).not.toHaveBeenCalled();
  });

  it('lists only the authenticated owner’s saved credential summaries with no-store caching', async () => {
    const summary = {
      id: 'credential-1',
      origin: 'https://lib.example.com',
      hostname: 'lib.example.com',
      username: 'reader',
      passwordPresent: true as const,
      updatedAt: '2026-11-24T00:00:00.000Z',
    };
    const { handlers, methods } = makeHandler();
    methods.listBrowserPasswordCredentials.mockResolvedValue([summary]);
    const response = makeResponse();

    await handlers.list(makeRequest(), response);

    expect(methods.listBrowserPasswordCredentials).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      userId: USER_ID,
    });
    expect(response.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(response.json).toHaveBeenCalledWith({ entries: [summary] });
  });

  it('requires a new password before changing the saved site', async () => {
    const { handlers, methods } = makeHandler();
    methods.updateBrowserPasswordCredential.mockResolvedValue({ status: 'password_required' });
    const response = makeResponse();

    await handlers.update(
      {
        ...makeRequest({ site: 'another.example.com', username: 'reader' }),
        params: { credentialId: '11111111-1111-4111-8111-111111111111' },
      } as unknown as ServerRequest,
      response,
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(methods.updateBrowserPasswordCredential).toHaveBeenCalledWith(
      expect.not.objectContaining({ encryptedPassword: expect.any(String) }),
    );
  });

  it('deletes only within the authenticated tenant and user scope', async () => {
    const { handlers, methods } = makeHandler();
    const response = makeResponse();
    const credentialId = '11111111-1111-4111-8111-111111111111';

    await handlers.remove(
      {
        ...makeRequest(),
        params: { credentialId },
      } as unknown as ServerRequest,
      response,
    );

    expect(methods.deleteBrowserPasswordCredential).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      userId: USER_ID,
      id: credentialId,
    });
    expect(response.status).toHaveBeenCalledWith(204);
  });
});
