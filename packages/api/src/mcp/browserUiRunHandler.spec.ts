import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createBrowserUiRunHandler } from './browserUiRunHandler';
import { beginBrowserUiRun, closeBrowserUiRun, resolveBrowserUiRun } from './browserUiRunRegistry';

jest.mock('./browserUiRunRegistry', () => ({
  beginBrowserUiRun: jest.fn().mockResolvedValue({
    runId: 'browser-run-1',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    policyRevision: 'policy-v1',
  }),
  closeBrowserUiRun: jest.fn(),
  resolveBrowserUiRun: jest.fn(),
}));

function makeRequest() {
  return {
    method: 'POST',
    body: {},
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
  beforeEach(() => jest.clearAllMocks());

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

  it('opens the supplied URL in the user-owned run before returning it', async () => {
    const openBrowser = jest.fn().mockResolvedValue(undefined);
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      openBrowser,
    });
    const request = makeRequest();
    request.body = { url: 'https://example.com/' };
    const response = makeResponse();
    await handler(request, response);
    expect(openBrowser).toHaveBeenCalledWith(
      request,
      'browser-run-1',
      'https://example.com/',
      expect.any(AbortSignal),
    );
    expect(response.status).toHaveBeenCalledWith(201);
  });

  it('cleans up the run and reports failure when direct opening fails', async () => {
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      openBrowser: jest.fn().mockRejectedValue(new Error('offline')),
    });
    const request = makeRequest();
    request.body = { url: 'https://example.com/' };
    const response = makeResponse();
    await handler(request, response);
    expect(closeBrowserUiRun).toHaveBeenCalledWith({
      runId: 'browser-run-1',
      tenantId: 'tenant-1',
      actorId: 'user-1',
    });
    expect(response.status).toHaveBeenCalledWith(503);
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
    const request = makeRequest();
    request.params = { runId: 'existing-run' };
    request.body = { conversationId: 'owned-chat', url: 'https://example.com/next' };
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
    );
    expect(beginBrowserUiRun).not.toHaveBeenCalled();
    expect(closeBrowserUiRun).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(fails ? 503 : 204);
    if (fails) expect(response.json).toHaveBeenCalledWith({ code: 'BROWSER_RUN_UNAVAILABLE' });
    else expect(response.end).toHaveBeenCalledTimes(1);
  });

  it('does not open a Browser against a conversation the user cannot access', async () => {
    const openBrowser = jest.fn();
    const handler = createBrowserUiRunHandler({
      getRoleByName: jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getConversation: jest.fn().mockResolvedValue(null),
      openBrowser,
    });
    const request = makeRequest();
    request.body = { conversationId: 'other-chat', url: 'https://example.com/' };
    const response = makeResponse();
    await handler(request, response);
    expect(response.status).toHaveBeenCalledWith(404);
    expect(beginBrowserUiRun).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();
  });
});
