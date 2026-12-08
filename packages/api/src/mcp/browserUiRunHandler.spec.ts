import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import {
  beginBrowserUiRun,
  bindBrowserUiRunConversation,
  clearBrowserUiRunCloseError,
  closeBrowserUiRun,
  findBoundBrowserUiRun,
  getBrowserUiConversationStatusForActor,
  getBoundBrowserUiRunStatus,
  getBrowserUiRunOwnerForActor,
  recoverFailedBrowserUiCleanup,
  setBrowserUiRunCloseStatus,
  resolveBrowserUiRun,
  waitForBrowserUiCleanup,
} from './browserUiRunRegistry';
import { createBrowserUiRunHandler } from './browserUiRunHandler';

jest.mock('./browserUiRunRegistry', () => ({
  beginBrowserUiRun: jest.fn(),
  bindBrowserUiRunConversation: jest.fn(),
  clearBrowserUiRunCloseError: jest.fn(),
  closeBrowserUiRun: jest.fn(),
  findBoundBrowserUiRun: jest.fn(),
  getBrowserUiConversationStatusForActor: jest.fn(),
  getBoundBrowserUiRunStatus: jest.fn(),
  getBrowserUiRunOwnerForActor: jest.fn(),
  recoverFailedBrowserUiCleanup: jest.fn(),
  setBrowserUiRunCloseStatus: jest.fn(),
  resolveBrowserUiRun: jest.fn(),
  waitForBrowserUiCleanup: jest.fn(),
}));

function makeRequest(body: unknown = {}) {
  return {
    method: 'POST',
    body,
    id: 'request-1',
    user: { id: 'user-1', tenantId: 'tenant-1', role: 'USER' },
    config: { config: { capabilityHub: { localPoc: { enabled: true } } } },
    app: { locals: { capabilityHubMCPComposition: {} } },
  } as unknown as ServerRequest;
}

function makeResponse() {
  const response = {
    set: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    end: jest.fn(),
    once: jest.fn(),
    removeListener: jest.fn(),
    writableEnded: false,
  } as unknown as Response;
  return response;
}

describe('createBrowserUiRunHandler permission gate', () => {
  it('uses only the authenticated DELETE owner for lost-map terminal recovery', async () => {
    jest.mocked(getBrowserUiRunOwnerForActor).mockReturnValueOnce(undefined);
    const recoverBrowserRunCleanup = jest.fn().mockResolvedValue(undefined);
    const req = makeRequest();
    req.method = 'DELETE';
    req.params = { runId: '7c269c41-8170-43d3-af1b-f1dd9a0e8623' };
    req.app.locals.capabilityHubMCPComposition = { recoverBrowserRunCleanup };
    const res = makeResponse();
    const getRoleByName = jest.fn();
    await createBrowserUiRunHandler({ getRoleByName })(req, res);
    expect(recoverBrowserRunCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: '7c269c41-8170-43d3-af1b-f1dd9a0e8623',
        actorId: 'user-1',
        tenantId: 'tenant-1',
        requestId: expect.any(String),
      }),
    );
    expect(getRoleByName).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(204);
  });

  it('does not report terminal success if lost-map recovery fails', async () => {
    jest.mocked(getBrowserUiRunOwnerForActor).mockReturnValueOnce(undefined);
    const req = makeRequest();
    req.method = 'DELETE';
    req.params = { runId: '7c269c41-8170-43d3-af1b-f1dd9a0e8623' };
    req.app.locals.capabilityHubMCPComposition = {
      recoverBrowserRunCleanup: jest.fn().mockRejectedValue(new Error('CAPABILITY_CLEANUP_FAILED')),
    };
    const res = makeResponse();
    await createBrowserUiRunHandler({ getRoleByName: jest.fn() })(req, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.status).not.toHaveBeenCalledWith(204);
  });

  it('does not use recovery to override a known tenant mismatch', async () => {
    jest
      .mocked(getBrowserUiRunOwnerForActor)
      .mockReturnValueOnce({ tenantId: 'other-tenant', actorId: 'user-1' });
    const recoverBrowserRunCleanup = jest.fn();
    const req = makeRequest();
    req.method = 'DELETE';
    req.params = { runId: '7c269c41-8170-43d3-af1b-f1dd9a0e8623' };
    req.app.locals.capabilityHubMCPComposition = { recoverBrowserRunCleanup };
    const res = makeResponse();
    await createBrowserUiRunHandler({ getRoleByName: jest.fn() })(req, res);
    expect(recoverBrowserRunCleanup).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('does not infer a missing authenticated tenant from recovery request data', async () => {
    jest.mocked(getBrowserUiRunOwnerForActor).mockReturnValueOnce(undefined);
    const recoverBrowserRunCleanup = jest.fn();
    const req = makeRequest({ tenantId: 'body-tenant' });
    req.method = 'DELETE';
    if (!req.user) throw new Error('Expected authenticated test owner');
    req.user.provider = 'leaf';
    req.user.tenantId = undefined;
    req.params = { runId: '7c269c41-8170-43d3-af1b-f1dd9a0e8623' };
    req.app.locals.capabilityHubMCPComposition = { recoverBrowserRunCleanup };
    const res = makeResponse();
    await createBrowserUiRunHandler({ getRoleByName: jest.fn() })(req, res);
    expect(recoverBrowserRunCleanup).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('derives tenantless Leaf recovery scope from an authorized conversation', async () => {
    jest.mocked(getBrowserUiRunOwnerForActor).mockReturnValueOnce(undefined);
    const recoverBrowserRunCleanup = jest.fn().mockResolvedValue(undefined);
    const req = makeRequest({ conversationId: 'owned-chat' });
    req.method = 'DELETE';
    if (!req.user) throw new Error('Expected authenticated test owner');
    req.user.provider = 'leaf';
    req.user.tenantId = undefined;
    req.params = { runId: '7c269c41-8170-43d3-af1b-f1dd9a0e8623' };
    req.app.locals.capabilityHubMCPComposition = { recoverBrowserRunCleanup };
    const res = makeResponse();
    const authorizeProject = jest.fn().mockResolvedValue({ tenantId: 'verified-tenant' });

    await createBrowserUiRunHandler({ getRoleByName: jest.fn(), authorizeProject })(req, res);

    expect(authorizeProject).toHaveBeenCalledWith(req, res, 'owned-chat');
    expect(recoverBrowserRunCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'verified-tenant', actorId: 'user-1' }),
    );
    expect(res.status).toHaveBeenCalledWith(204);
  });
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getBrowserUiRunOwnerForActor).mockReset();
    jest.mocked(getBrowserUiRunOwnerForActor).mockImplementation(({ actorId }) => ({
      tenantId: 'tenant-1',
      actorId,
    }));
    jest.mocked(beginBrowserUiRun).mockImplementation(async ({ initialize }) => ({
      runId: 'browser-run-1',
      openedAt: new Date().toISOString(),
      sessionLifetime: 'until_closed',
      policyRevision: 'policy-v1',
      ...(await initialize?.('browser-run-1', new AbortController().signal)),
    }));
  });

  it('finds only the authenticated owner and verified conversation during opening', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue({}),
    });
    jest.mocked(findBoundBrowserUiRun).mockReturnValue('pending-run');
    jest.mocked(getBoundBrowserUiRunStatus).mockReturnValue('session-open');
    const req = makeRequest({ conversationId: 'owned-chat' });
    req.params = { lookup: 'current' };
    const response = makeResponse();
    await handler(req, response);
    expect(findBoundBrowserUiRun).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      actorId: 'user-1',
      conversationId: 'owned-chat',
    });
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith({ runId: 'pending-run', status: 'session-open' });
    expect(beginBrowserUiRun).not.toHaveBeenCalled();
  });

  it('checks conversation ownership before binding the existing browser', async () => {
    const getConversation = jest.fn().mockResolvedValue({ conversationId: 'owned-chat' });
    jest.mocked(bindBrowserUiRunConversation).mockResolvedValue(true);
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation,
    });
    const response = makeResponse();
    await handler(makeRequest({ conversationId: 'owned-chat', attachRunId: 'run' }), response);
    expect(getConversation).toHaveBeenCalledWith('user-1', 'owned-chat');
    expect(bindBrowserUiRunConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'run',
        actorId: 'user-1',
        tenantId: 'tenant-1',
        conversationId: 'owned-chat',
      }),
    );
    expect(response.status).toHaveBeenCalledWith(204);
  });

  it('does not bind when conversation access is denied', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue(null),
    });
    const response = makeResponse();
    await handler(makeRequest({ conversationId: 'other-chat', attachRunId: 'run' }), response);
    expect(bindBrowserUiRunConversation).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(404);
  });

  it('returns owner-scoped status without repeating conversation or Project authorization', async () => {
    const getConversation = jest.fn().mockResolvedValue({ conversationId: 'owned-chat' });
    const authorizeProject = jest.fn();
    const getRoleForRequest = jest.fn();
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn(),
      getRoleForRequest,
      getConversation,
      authorizeProject,
    });
    jest.mocked(getBrowserUiConversationStatusForActor).mockReturnValue('session-open');
    const req = makeRequest();
    req.method = 'GET';
    req.params = { conversationId: 'owned-chat' };
    const response = makeResponse();

    await handler(req, response);

    expect(getConversation).not.toHaveBeenCalled();
    expect(getRoleForRequest).not.toHaveBeenCalled();
    expect(authorizeProject).not.toHaveBeenCalled();
    expect(getBrowserUiConversationStatusForActor).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      actorId: 'user-1',
      conversationId: 'owned-chat',
    });
    expect(response.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith({ status: 'session-open' });
  });

  it('keeps status read-only when Engine reports a closed session', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn(),
      getConversation: jest.fn(),
      authorizeProject: jest.fn(),
    });
    jest.mocked(getBrowserUiConversationStatusForActor).mockReturnValue('ended');
    const req = makeRequest();
    req.method = 'GET';
    req.params = { conversationId: 'owned-chat' };
    const response = makeResponse();

    await handler(req, response);

    expect(response.json).toHaveBeenCalledWith({ status: 'ended' });
    expect(closeBrowserUiRun).not.toHaveBeenCalled();
    expect(waitForBrowserUiCleanup).not.toHaveBeenCalled();
  });

  it.each([
    ['missing role', null],
    ['missing permission map', { permissions: {} }],
    ['missing Browser permission', { permissions: { BROWSER: {} } }],
    ['disabled Browser permission', { permissions: { BROWSER: { USE: false } } }],
  ])('denies when %s', async (_case, role) => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue(role as IRole | null),
    });
    const response = makeResponse();

    await handler(makeRequest(), response);

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ code: 'BROWSER_RUN_FORBIDDEN' });
    expect(beginBrowserUiRun).not.toHaveBeenCalled();
  });

  it('starts a run only when Browser USE is explicitly enabled', async () => {
    const role = { permissions: { BROWSER: { USE: true } } } as unknown as IRole;
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue(role),
    });
    const response = makeResponse();

    await handler(makeRequest(), response);

    expect(beginBrowserUiRun).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(201);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ runId: 'browser-run-1' }));
  });

  it('requires a trusted single-project authorization for LEAF Browser runs', async () => {
    const req = makeRequest({ conversationId: 'owned-chat' });
    req.user = { id: 'user-1', role: 'USER', provider: 'leaf' } as ServerRequest['user'];
    const getRoleForRequest = jest
      .fn()
      .mockResolvedValue({ permissions: { BROWSER: { USE: true } } });
    const authorizeBrowserProject = jest.fn().mockResolvedValue(true);
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: 'trusted-tenant',
      riverUserId: 'user-1',
      groupId: '764',
      browserEnabled: true,
      authorizeBrowserProject,
    });
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn(),
      getRoleForRequest,
      getConversation: jest.fn().mockResolvedValue({ conversationId: 'owned-chat' }),
      authorizeProject,
    });
    jest.mocked(beginBrowserUiRun).mockImplementationOnce(async () => {
      return {
        runId: 'browser-run-1',
        openedAt: new Date().toISOString(),
        sessionLifetime: 'until_closed',
        policyRevision: 'policy-v1',
      };
    });
    const response = makeResponse();

    await handler(req, response);

    expect(getRoleForRequest).toHaveBeenCalledWith(req, 'USER');
    expect(authorizeProject).toHaveBeenCalledWith(req, response, 'owned-chat');
    expect(authorizeBrowserProject).not.toHaveBeenCalled();
    expect(beginBrowserUiRun).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'trusted-tenant',
        projectId: '764',
        conversationId: 'owned-chat',
        authorizeBrowserProject,
        projectAuthorization: {
          tenantId: 'trusted-tenant',
          actorId: 'user-1',
          conversationId: 'owned-chat',
          projectId: '764',
        },
      }),
    );
  });

  it('fails closed when a LEAF Browser run has no authorized Project scope', async () => {
    const req = makeRequest({ conversationId: 'owned-chat' });
    req.user = { id: 'user-1', role: 'USER', provider: 'leaf' } as ServerRequest['user'];
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn(),
      getRoleForRequest: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue({ conversationId: 'owned-chat' }),
      authorizeProject: jest.fn().mockResolvedValue(null),
    });
    const response = makeResponse();

    await handler(req, response);

    expect(beginBrowserUiRun).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ code: 'BROWSER_RUN_FORBIDDEN' });
  });

  it('returns a Project-disabled code only for a verified Project scope', async () => {
    const req = makeRequest({ conversationId: 'owned-chat' });
    req.user = { id: 'user-1', role: 'USER', provider: 'leaf' } as ServerRequest['user'];
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: 'trusted-tenant',
      riverUserId: 'user-1',
      groupId: '764',
      browserEnabled: false,
      authorizeBrowserProject: jest.fn().mockResolvedValue(false),
    });
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn(),
      getRoleForRequest: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue({ conversationId: 'owned-chat' }),
      authorizeProject,
    });
    const response = makeResponse();

    await handler(req, response);

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ code: 'BROWSER_PROJECT_DISABLED' });
    expect(beginBrowserUiRun).not.toHaveBeenCalled();
  });

  it('returns a retryable response when an explicit open races with session shutdown', async () => {
    jest.mocked(beginBrowserUiRun).mockRejectedValueOnce(new Error('BROWSER_RUN_ENDING'));
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const response = makeResponse();

    await handler(makeRequest(), response);

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({ code: 'BROWSER_RUN_ENDING' });
  });

  it('binds an explicit Browser open to its conversation when no initial URL is supplied', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue({ conversationId: 'owned-chat' }),
    });
    const response = makeResponse();

    await handler(makeRequest({ conversationId: 'owned-chat' }), response);

    expect(beginBrowserUiRun).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'owned-chat', bindToConversation: true }),
    );
  });

  it('returns the allocated run on an unconfirmed opening so the owner can close it', async () => {
    jest.mocked(beginBrowserUiRun).mockImplementationOnce(async ({ onRunAllocated }) => {
      onRunAllocated?.('unconfirmed-run');
      throw new Error('BROWSER_OPEN_RESULT_UNCONFIRMED');
    });
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    const response = makeResponse();
    await handler(makeRequest({ url: 'https://example.com' }), response);
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith({
      code: 'BROWSER_RUN_UNAVAILABLE',
      browserRunId: 'unconfirmed-run',
    });
  });

  it.each([true, false])(
    'closes the UI registration after cleanup (already verified=%s)',
    async (closed) => {
      const handler = createBrowserUiRunHandler({
        getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      });
      jest.mocked(resolveBrowserUiRun).mockReturnValue({
        hasClosedBrowserSession: () => closed,
        getActiveViewerSession: () => ({ sourceRef: 'browser', sessionId: 'session-1' }),
      } as ReturnType<typeof resolveBrowserUiRun>);
      jest.mocked(closeBrowserUiRun).mockReturnValue(true);
      const request = makeRequest();
      request.method = 'DELETE';
      request.params = { runId: 'existing-run' };
      const response = makeResponse();
      if (!closed) jest.mocked(waitForBrowserUiCleanup).mockResolvedValueOnce(undefined);
      await handler(request, response);
      expect(closeBrowserUiRun).toHaveBeenCalledWith({
        runId: 'existing-run',
        tenantId: 'tenant-1',
        actorId: 'user-1',
      });
      expect(response.status).toHaveBeenCalledWith(204);
      expect(setBrowserUiRunCloseStatus).toHaveBeenCalledWith({
        runId: 'existing-run',
        tenantId: 'tenant-1',
        actorId: 'user-1',
        status: 'ending',
      });
    },
  );

  it('returns 503 if terminal disposal fails and confirms only after retry succeeds', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    jest
      .mocked(resolveBrowserUiRun)
      .mockReturnValueOnce({
        hasClosedBrowserSession: () => false,
        getActiveViewerSession: () => ({ sourceRef: 'browser', sessionId: 'session-1' }),
      } as ReturnType<typeof resolveBrowserUiRun>)
      .mockReturnValueOnce(undefined);
    jest.mocked(closeBrowserUiRun).mockReturnValue(true);
    jest
      .mocked(waitForBrowserUiCleanup)
      .mockRejectedValueOnce(new Error('cleanup failed'))
      .mockResolvedValueOnce(undefined);
    const request = makeRequest();
    request.method = 'DELETE';
    request.params = { runId: 'retry-run' };
    const first = makeResponse();
    await handler(request, first);
    expect(first.status).toHaveBeenCalledWith(503);
    const second = makeResponse();
    await handler(request, second);
    expect(second.status).toHaveBeenCalledWith(204);
  });

  it('recovers a failed local terminal cleanup through the owner-bound receipt path', async () => {
    const recoverBrowserRunCleanup = jest.fn();
    const req = makeRequest();
    req.method = 'DELETE';
    req.params = { runId: 'failed-run' };
    req.app.locals.capabilityHubMCPComposition = { recoverBrowserRunCleanup };
    jest.mocked(resolveBrowserUiRun).mockReturnValue({
      hasClosedBrowserSession: () => false,
      getActiveViewerSession: () => ({ sourceRef: 'browser', sessionId: 'session-1' }),
    } as ReturnType<typeof resolveBrowserUiRun>);
    jest.mocked(closeBrowserUiRun).mockReturnValue(true);
    jest.mocked(waitForBrowserUiCleanup).mockRejectedValueOnce(new Error('stale session'));
    jest.mocked(recoverFailedBrowserUiCleanup).mockResolvedValueOnce(undefined);
    const response = makeResponse();

    await createBrowserUiRunHandler({ getRoleByName: jest.fn() })(req, response);

    expect(recoverFailedBrowserUiCleanup).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'failed-run',
        tenantId: 'tenant-1',
        actorId: 'user-1',
        recover: recoverBrowserRunCleanup,
      }),
    );
    expect(response.status).toHaveBeenCalledWith(204);
  });

  it('waits for verified owner cleanup when expiry races the Close request', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    jest.mocked(resolveBrowserUiRun).mockReturnValueOnce({
      hasClosedBrowserSession: () => false,
      getActiveViewerSession: () => ({ sourceRef: 'browser', sessionId: 'session-1' }),
    } as ReturnType<typeof resolveBrowserUiRun>);
    jest.mocked(closeBrowserUiRun).mockReturnValueOnce(false).mockReturnValueOnce(true);
    jest.mocked(waitForBrowserUiCleanup).mockResolvedValueOnce(undefined);
    const request = makeRequest();
    request.method = 'DELETE';
    request.params = { runId: 'race-run' };
    const response = makeResponse();
    await handler(request, response);
    expect(response.status).toHaveBeenCalledWith(204);
    expect(closeBrowserUiRun).toHaveBeenCalledTimes(2);
  });

  it('keeps the run and reports failure when cleanup has not been verified', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
    });
    jest.mocked(resolveBrowserUiRun).mockReturnValue({
      hasClosedBrowserSession: () => false,
      getActiveViewerSession: () => ({ sourceRef: 'browser', sessionId: 'session-1' }),
    } as ReturnType<typeof resolveBrowserUiRun>);
    const request = makeRequest();
    request.method = 'DELETE';
    request.params = { runId: 'existing-run' };
    const response = makeResponse();
    jest.mocked(closeBrowserUiRun).mockReturnValue(true);
    jest.mocked(waitForBrowserUiCleanup).mockRejectedValue(new Error('BROWSER_CLEANUP_FAILED'));
    await handler(request, response);
    expect(closeBrowserUiRun).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(503);
    expect(setBrowserUiRunCloseStatus).toHaveBeenLastCalledWith({
      runId: 'existing-run',
      tenantId: 'tenant-1',
      actorId: 'user-1',
      status: 'error',
    });
  });

  it.each([true, false])(
    'accepts an already-retired run only with a verified close receipt (%s)',
    async (verified) => {
      const handler = createBrowserUiRunHandler({
        getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      });
      jest.mocked(resolveBrowserUiRun).mockReturnValue(undefined);
      jest.mocked(closeBrowserUiRun).mockReturnValue(verified);
      jest.mocked(waitForBrowserUiCleanup).mockReturnValue(undefined);
      const request = makeRequest();
      request.method = 'DELETE';
      request.params = { runId: 'retired-run' };
      const response = makeResponse();
      await handler(request, response);
      expect(response.status).toHaveBeenCalledWith(verified ? 204 : 404);
      expect(closeBrowserUiRun).toHaveBeenCalledWith({
        runId: 'retired-run',
        tenantId: 'tenant-1',
        actorId: 'user-1',
      });
    },
  );

  it('opens the supplied URL in the user-owned run before returning it', async () => {
    const openBrowser = jest.fn().mockResolvedValue(undefined);
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      openBrowser,
    });
    const request = makeRequest({ url: 'https://example.com/' });
    const response = makeResponse();
    await handler(request, response);
    expect(openBrowser).toHaveBeenNthCalledWith(
      1,
      request,
      'browser-run-1',
      undefined,
      expect.any(AbortSignal),
      'tenant-1',
      undefined,
    );
    expect(openBrowser).toHaveBeenNthCalledWith(
      2,
      request,
      'browser-run-1',
      'https://example.com/',
      expect.any(AbortSignal),
      'tenant-1',
      undefined,
    );
    expect(response.status).toHaveBeenCalledWith(201);
  });

  it('returns an error when the Engine does not open a session', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      openBrowser: jest.fn().mockRejectedValue(new Error('offline')),
    });
    const request = makeRequest({ url: 'https://example.com/' });
    const response = makeResponse();
    await handler(request, response);
    expect(response.status).toHaveBeenCalledWith(503);
  });

  it('returns the open run if only its first navigation fails', async () => {
    const openBrowser = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('navigation failed'));
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      openBrowser,
    });
    const request = makeRequest({ url: 'https://example.com/' });
    const response = makeResponse();
    await handler(request, response);
    expect(closeBrowserUiRun).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(201);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'browser-run-1', initialNavigationFailed: true }),
    );
  });

  it.each([false, true])('keeps an existing run after navigation (fails=%s)', async (fails) => {
    const openBrowser = jest.fn().mockImplementation(async () => {
      if (fails) throw new Error('Navigation unavailable');
    });
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue({ conversationId: 'owned-chat' }),
      openBrowser,
    });
    const request = makeRequest({ conversationId: 'owned-chat', url: 'https://example.com/next' });
    request.params = { runId: 'existing-run' };
    const activeRuntime = { getActiveViewerSession: () => ({ sessionId: 'existing-session' }) };
    jest
      .mocked(resolveBrowserUiRun)
      .mockReturnValueOnce(activeRuntime as ReturnType<typeof resolveBrowserUiRun>);
    const response = makeResponse();

    await handler(request, response);

    expect(resolveBrowserUiRun).toHaveBeenCalledWith({
      runId: 'existing-run',
      tenantId: 'tenant-1',
      actorId: 'user-1',
      conversationId: 'owned-chat',
    });
    expect(openBrowser).toHaveBeenCalledWith(
      request,
      'existing-run',
      'https://example.com/next',
      expect.any(AbortSignal),
      'tenant-1',
      undefined,
    );
    expect(beginBrowserUiRun).not.toHaveBeenCalled();
    expect(closeBrowserUiRun).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(fails ? 503 : 204);
    if (fails) expect(response.json).toHaveBeenCalledWith({ code: 'BROWSER_RUN_UNAVAILABLE' });
    else {
      expect(clearBrowserUiRunCloseError).toHaveBeenCalledWith({
        runId: 'existing-run',
        tenantId: 'tenant-1',
        actorId: 'user-1',
      });
      expect(response.end).toHaveBeenCalledTimes(1);
    }
  });

  it('does not open a Browser against a conversation the user cannot access', async () => {
    const openBrowser = jest.fn();
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue(null),
      openBrowser,
    });
    const request = makeRequest({ conversationId: 'other-chat', url: 'https://example.com/' });
    const response = makeResponse();
    await handler(request, response);
    expect(response.status).toHaveBeenCalledWith(404);
    expect(beginBrowserUiRun).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();
  });
});
