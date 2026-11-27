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

function makeRequest(
  body: unknown = {},
  userOverrides: Record<string, unknown> = {},
  method = 'GET',
) {
  return {
    method,
    body,
    query: {},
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
    authorizeProject: jest.fn().mockResolvedValue({
      tenantId: TENANT_ID,
      riverUserId: USER_ID,
      groupId: '764',
      authorizeBrowserProject: jest.fn().mockResolvedValue(true),
    }),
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

  it('uses trusted Project tenant scope and rechecks Project Browser authorization for LEAF users', async () => {
    const getRoleByName = jest.fn();
    const authorizeBrowserProject = jest.fn().mockResolvedValue(true);
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: TENANT_ID,
      riverUserId: USER_ID,
      groupId: '764',
      authorizeBrowserProject,
    });
    const getRoleForRequest = jest
      .fn()
      .mockResolvedValue({ permissions: { BROWSER: { USE: true } } });
    const { handlers, methods } = makeHandler({
      getRoleByName,
      getRoleForRequest,
      authorizeProject,
    });
    const req = makeRequest({}, { provider: 'leaf', tenantId: undefined });
    req.query = { conversationId: 'conversation-1' };
    const response = makeResponse();

    await handlers.list(req, response);

    expect(getRoleForRequest).toHaveBeenCalledWith(req, 'USER');
    expect(getRoleByName).not.toHaveBeenCalled();
    expect(authorizeProject).toHaveBeenCalledWith(req, response, 'conversation-1');
    expect(authorizeBrowserProject).toHaveBeenCalledWith('browser_password_vault');
    expect(methods.listBrowserPasswordCredentials).toHaveBeenCalledTimes(1);
    expect(methods.listBrowserPasswordCredentials).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      userId: USER_ID,
    });
  });

  it('denies every LEAF vault operation when Project membership or its Browser switch is denied', async () => {
    const authorizeBrowserProject = jest.fn().mockResolvedValue(false);
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: TENANT_ID,
      riverUserId: USER_ID,
      groupId: '764',
      authorizeBrowserProject,
    });
    const { handlers, methods } = makeHandler({
      authorizeProject,
      getRoleForRequest: jest
        .fn()
        .mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const listRequest = makeRequest({}, { provider: 'leaf' });
    listRequest.query = { conversationId: 'conversation-1' };
    const createRequest = makeRequest(
      {
        site: 'lib.example.com',
        username: 'reader',
        password: 'synthetic',
        conversationId: 'conversation-1',
      },
      { provider: 'leaf', tenantId: undefined },
      'POST',
    );
    const updateRequest = makeRequest(
      {
        site: 'lib.example.com',
        username: 'reader',
        conversationId: 'conversation-1',
      },
      { provider: 'leaf', tenantId: undefined },
      'PUT',
    );
    updateRequest.params = { credentialId: '11111111-1111-4111-8111-111111111111' };
    const deleteRequest = makeRequest({}, { provider: 'leaf', tenantId: undefined }, 'DELETE');
    deleteRequest.query = { conversationId: 'conversation-1' };
    deleteRequest.params = { credentialId: '11111111-1111-4111-8111-111111111111' };
    const responses = [makeResponse(), makeResponse(), makeResponse(), makeResponse()];

    await handlers.list(listRequest, responses[0]);
    await handlers.create(createRequest, responses[1]);
    await handlers.update(updateRequest, responses[2]);
    await handlers.remove(deleteRequest, responses[3]);

    expect(authorizeProject).toHaveBeenCalledTimes(4);
    expect(authorizeBrowserProject).toHaveBeenCalledTimes(4);
    for (const response of responses) {
      expect(response.status).toHaveBeenCalledWith(403);
    }
    expect(methods.listBrowserPasswordCredentials).not.toHaveBeenCalled();
    expect(methods.createBrowserPasswordCredential).not.toHaveBeenCalled();
    expect(methods.updateBrowserPasswordCredential).not.toHaveBeenCalled();
    expect(methods.deleteBrowserPasswordCredential).not.toHaveBeenCalled();
  });

  it('reports a disabled Project only after the scoped Project access check', async () => {
    const authorizeBrowserProject = jest.fn();
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: TENANT_ID,
      riverUserId: USER_ID,
      groupId: '764',
      browserEnabled: false,
      authorizeBrowserProject,
    });
    const { handlers, methods } = makeHandler({
      authorizeProject,
      getRoleForRequest: jest
        .fn()
        .mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const request = makeRequest({}, { provider: 'leaf', tenantId: undefined });
    request.query = { conversationId: 'conversation-1' };
    const response = makeResponse();

    await handlers.list(request, response);

    expect(authorizeProject).toHaveBeenCalledWith(request, response, 'conversation-1');
    expect(authorizeBrowserProject).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ code: 'BROWSER_PROJECT_DISABLED' });
    expect(methods.listBrowserPasswordCredentials).not.toHaveBeenCalled();
  });

  it('denies a tenantful LEAF user when the Project membership check returns no scope', async () => {
    const authorizeProject = jest.fn().mockResolvedValue(null);
    const { handlers, methods } = makeHandler({
      authorizeProject,
      getRoleForRequest: jest
        .fn()
        .mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const req = makeRequest({}, { provider: 'leaf' });
    req.query = { conversationId: 'conversation-1' };
    const response = makeResponse();

    await handlers.list(req, response);

    expect(authorizeProject).toHaveBeenCalledWith(req, response, 'conversation-1');
    expect(response.status).toHaveBeenCalledWith(403);
    expect(methods.listBrowserPasswordCredentials).not.toHaveBeenCalled();
  });

  it('uses the Project tenant for tenantless LEAF credential writes', async () => {
    const authorizeBrowserProject = jest.fn().mockResolvedValue(true);
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: 'trusted-project-tenant',
      riverUserId: USER_ID,
      groupId: '764',
      authorizeBrowserProject,
    });
    const { handlers, methods } = makeHandler({
      authorizeProject,
      getRoleForRequest: jest
        .fn()
        .mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const req = makeRequest(
      {
        site: 'lib.example.com',
        username: 'reader',
        password: 'synthetic-password-for-test-only',
        conversationId: 'conversation-1',
      },
      { provider: 'leaf', tenantId: undefined },
      'POST',
    );
    const response = makeResponse();

    await handlers.create(req, response);

    expect(authorizeBrowserProject).toHaveBeenCalledWith('browser_password_vault');
    expect(methods.createBrowserPasswordCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'trusted-project-tenant',
        userId: USER_ID,
      }),
    );
    expect(response.status).toHaveBeenCalledWith(201);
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
