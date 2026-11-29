import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createCapabilityHubLocalTestProvider } from './capabilityHubLocalProvider';
import { createBrowserUiViewerHandler } from './browserUiViewerHandler';
import { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import * as browserUiRunRegistry from './browserUiRunRegistry';

function makeRequest(overrides: { method?: string; enabled?: boolean; role?: string } = {}) {
  return {
    method: overrides.method ?? 'GET',
    body: {},
    user: { id: 'user-1', tenantId: 'tenant-1', role: overrides.role ?? 'USER' },
    config: {
      config: {
        capabilityHub: {
          localPoc: {
            enabled: overrides.enabled ?? true,
            viewerUrl: 'http://127.0.0.1:8325/viewer',
            cleanupTimeoutMs: 60_000,
          },
        },
      },
      mcpSettings: {},
    },
  } as unknown as ServerRequest;
}

function makeResponse() {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const response = {
    json,
    status,
    set: jest.fn(),
    once: jest.fn(),
    removeListener: jest.fn(),
    writableEnded: false,
  } as unknown as Response;
  return { response, json, status };
}

describe('createBrowserUiViewerHandler', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects an exchange authorized before a concurrent committed revocation', async () => {
    jest.spyOn(browserUiRunRegistry, 'captureBrowserUiViewerAuthorization').mockReturnValue(1);
    const runtime = new CapabilityHubMCPRuntime({
      port: createCapabilityHubLocalTestProvider({
        enabled: true,
        runtimeMode: 'test',
        maxOutcomeRecords: 10,
      }).port,
      context: {
        requestId: 'request',
        tenantId: 'tenant-1',
        actor: { kind: 'user', id: 'user-1' },
        runId: 'run-1',
        source: 'browser_ui',
        sessionLifetime: 'until_closed',
      },
      control: { signal: new AbortController().signal },
      resolveSourceRevision: () => undefined,
    });
    jest
      .spyOn(runtime, 'getActiveViewerSession')
      .mockReturnValue({ sourceRef: 'source', sessionId: 'session' });
    jest.spyOn(runtime, 'getViewerAccessState').mockReturnValue({ revision: 2, revoked: true });
    const acceptViewerAuthorization = jest.spyOn(runtime, 'acceptViewerAuthorization');
    jest.spyOn(browserUiRunRegistry, 'resolveBrowserUiRun').mockReturnValue(runtime);
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const request = makeRequest({ method: 'POST' });
    request.body = { browserRunId: 'run-1' };
    const { response, status, json } = makeResponse();
    await handler(request, response);
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_ACCESS_REVOKED' });
    expect(acceptViewerAuthorization).not.toHaveBeenCalled();
  });

  it('reports a pending session only for an owned Browser run that has not opened yet', async () => {
    jest.spyOn(browserUiRunRegistry, 'resolveBrowserUiRun').mockReturnValue({
      getActiveViewerSession: () => undefined,
      hasClosedBrowserSession: () => false,
    } as ReturnType<typeof browserUiRunRegistry.resolveBrowserUiRun>);
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const request = makeRequest({ method: 'POST' });
    request.body = { browserRunId: 'run-1' };
    await handler(request, response);
    expect(browserUiRunRegistry.resolveBrowserUiRun).toHaveBeenCalledWith({
      runId: 'run-1',
      tenantId: 'tenant-1',
      actorId: 'user-1',
    });
    expect(status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_SESSION_PENDING' });
  });

  it('reports unavailable when the owned run is missing without claiming the Engine closed it', async () => {
    jest.spyOn(browserUiRunRegistry, 'resolveBrowserUiRun').mockReturnValue(undefined);
    const retire = jest.spyOn(browserUiRunRegistry, 'retireBrowserUiRunFromViewer');
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const request = makeRequest({ method: 'POST' });
    request.body = { browserRunId: 'run-unknown' };

    await handler(request, response);

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
    expect(json).not.toHaveBeenCalledWith({ code: 'BROWSER_SESSION_ENDED' });
    expect(retire).not.toHaveBeenCalled();
  });

  it('returns a Project-disabled code only after the conversation scope is reauthorized', async () => {
    jest.spyOn(browserUiRunRegistry, 'getBrowserUiRunProjectScopeForActor').mockReturnValue({
      tenantId: 'tenant-1',
      conversationId: 'conversation-1',
      projectId: '764',
      authorizeBrowserProject: jest.fn().mockResolvedValue(true),
    });
    const authorizeBrowserProject = jest.fn().mockResolvedValue(false);
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: 'tenant-1',
      riverUserId: 'river-user-1',
      groupId: '764',
      browserEnabled: false,
      authorizeBrowserProject,
    });
    const { response, json, status } = makeResponse();
    const request = makeRequest({ method: 'POST' });
    request.user!.provider = 'leaf';
    request.body = { browserRunId: 'run-1' };
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getRoleForRequest: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      authorizeProject,
    });

    await handler(request, response);

    expect(authorizeProject).toHaveBeenCalledWith(request, response, 'conversation-1');
    expect(authorizeBrowserProject).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_PROJECT_DISABLED' });
  });
  it('defers retirement when the Viewer observes an ended session', async () => {
    jest.spyOn(browserUiRunRegistry, 'resolveBrowserUiRun').mockReturnValue({
      hasClosedBrowserSession: () => true,
    } as ReturnType<typeof browserUiRunRegistry.resolveBrowserUiRun>);
    const retire = jest
      .spyOn(browserUiRunRegistry, 'retireBrowserUiRunFromViewer')
      .mockResolvedValue(undefined);
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const request = makeRequest({ method: 'POST' });
    request.body = { browserRunId: 'run-1' };
    await handler(request, response);
    expect(retire).toHaveBeenCalledWith({
      runId: 'run-1',
      tenantId: 'tenant-1',
      actorId: 'user-1',
    });
    expect(status).toHaveBeenCalledWith(410);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_SESSION_ENDED' });
  });

  it('returns configured Viewer URL to a role with browser access', async () => {
    const role = { permissions: { BROWSER: { USE: true } } } as unknown as IRole;
    const getRoleByName = jest.fn().mockResolvedValue(role);
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({ getRoleByName });

    await handler(makeRequest(), response);

    expect(getRoleByName).toHaveBeenCalledWith('USER');
    expect(status).not.toHaveBeenCalled();
    expect(json).toHaveBeenCalledWith({ viewerUrl: 'http://127.0.0.1:8325/viewer' });
  });

  it.each([
    ['missing role', null],
    ['missing permission map', { permissions: {} }],
    ['missing Browser permission', { permissions: { BROWSER: {} } }],
    ['disabled Browser permission', { permissions: { BROWSER: { USE: false } } }],
  ])('denies when %s', async (_case, role) => {
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockResolvedValue(role as IRole | null),
    });

    await handler(makeRequest(), response);

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_FORBIDDEN' });
  });

  it('denies roles where Browser USE is disabled', async () => {
    const role = { permissions: { BROWSER: { USE: false } } } as unknown as IRole;
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockResolvedValue(role),
    });

    await handler(makeRequest(), response);

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_FORBIDDEN' });
  });

  it('returns an unavailable response if role lookup fails', async () => {
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({
      getRoleByName: jest.fn().mockRejectedValue(new Error('database details')),
    });

    await handler(makeRequest(), response);

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
    expect(json).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.any(String) }));
  });

  it('does not look up a role when Browser is not configured', async () => {
    const getRoleByName = jest.fn();
    const { response, json, status } = makeResponse();
    const handler = createBrowserUiViewerHandler({ getRoleByName });

    await handler(makeRequest({ enabled: false }), response);

    expect(getRoleByName).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
  });
});
