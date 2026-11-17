import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createBrowserUiRunHandler } from './browserUiRunHandler';
import { beginBrowserUiRun } from './browserUiRunRegistry';

jest.mock('./browserUiRunRegistry', () => ({
  beginBrowserUiRun: jest.fn().mockResolvedValue({
    runId: 'browser-run-1',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    policyRevision: 'policy-v1',
  }),
  closeBrowserUiRun: jest.fn(),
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
});
