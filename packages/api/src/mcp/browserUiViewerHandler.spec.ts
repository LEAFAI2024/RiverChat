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

  it.each([1, 2])(
    'rejects committed revocation even when a request captures revision %s',
    async (revision) => {
      jest
        .spyOn(browserUiRunRegistry, 'captureBrowserUiViewerAuthorization')
        .mockReturnValue(revision);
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
    },
  );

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

  it('reuses the owned run project scope without external role or project reads', async () => {
    jest.spyOn(browserUiRunRegistry, 'getBrowserUiRunProjectScopeForActor').mockReturnValue({
      tenantId: 'tenant-1',
      conversationId: 'conversation-1',
      projectId: '764',
      authorizeBrowserProject: jest.fn(),
    });
    jest.spyOn(browserUiRunRegistry, 'resolveBrowserUiRun').mockReturnValue({
      hasClosedBrowserSession: () => false,
      getActiveViewerSession: () => undefined,
    } as ReturnType<typeof browserUiRunRegistry.resolveBrowserUiRun>);
    const getRoleByName = jest.fn().mockRejectedValue(new Error('must not read'));
    const getRoleForRequest = jest.fn().mockRejectedValue(new Error('must not read'));
    const authorizeProject = jest.fn().mockRejectedValue(new Error('must not read'));
    const handler = createBrowserUiViewerHandler({
      getRoleByName,
      getRoleForRequest,
      authorizeProject,
    });
    const request = makeRequest({ method: 'POST' });
    request.user!.provider = 'leaf';
    request.body = { browserRunId: 'run-1' };
    const { response, json, status } = makeResponse();
    await handler(request, response);
    expect(getRoleByName).not.toHaveBeenCalled();
    expect(getRoleForRequest).not.toHaveBeenCalled();
    expect(authorizeProject).not.toHaveBeenCalled();
    expect(browserUiRunRegistry.resolveBrowserUiRun).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      actorId: 'user-1',
      runId: 'run-1',
      projectId: '764',
      conversationId: 'conversation-1',
    });
    expect(status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_SESSION_PENDING' });
  });

  it.each([
    undefined,
    {
      tenantId: 'another-tenant',
      conversationId: 'conversation-1',
      projectId: '764',
      authorizeBrowserProject: jest.fn(),
    },
  ])('rejects absent or foreign server project ownership', async (scope) => {
    jest.spyOn(browserUiRunRegistry, 'getBrowserUiRunProjectScopeForActor').mockReturnValue(scope);
    const resolve = jest.spyOn(browserUiRunRegistry, 'resolveBrowserUiRun');
    const handler = createBrowserUiViewerHandler({ getRoleByName: jest.fn() });
    const request = makeRequest({ method: 'POST' });
    request.user!.provider = 'leaf';
    request.body = { browserRunId: 'run-1' };
    const { response, status, json } = makeResponse();
    await handler(request, response);
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_FORBIDDEN' });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('reports an owned retired run as unavailable without inventing a permission denial', async () => {
    jest
      .spyOn(browserUiRunRegistry, 'getBrowserUiRunProjectScopeForActor')
      .mockReturnValue(undefined);
    jest
      .spyOn(browserUiRunRegistry, 'getBrowserUiRunOwnerForActor')
      .mockReturnValue({ tenantId: 'tenant-1', actorId: 'user-1' });
    const resolve = jest.spyOn(browserUiRunRegistry, 'resolveBrowserUiRun');
    const request = makeRequest({ method: 'POST' });
    request.user!.provider = 'leaf';
    request.body = { browserRunId: 'retired-run' };
    const { response, status, json } = makeResponse();
    await createBrowserUiViewerHandler({ getRoleByName: jest.fn() })(request, response);
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
    expect(resolve).not.toHaveBeenCalled();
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

  it('returns read-only Viewer configuration to an authenticated user without a role lookup', async () => {
    const getRoleByName = jest.fn().mockRejectedValue(new Error('must not read'));
    const { response, json, status } = makeResponse();
    await createBrowserUiViewerHandler({ getRoleByName })(makeRequest(), response);
    expect(getRoleByName).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(json).toHaveBeenCalledWith({ viewerUrl: 'http://127.0.0.1:8325/viewer' });
  });

  it('does not return Viewer configuration to an unauthenticated request', async () => {
    const request = makeRequest();
    request.user = undefined;
    const { response, json, status } = makeResponse();
    await createBrowserUiViewerHandler({ getRoleByName: jest.fn() })(request, response);
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_UNAVAILABLE' });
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
