import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createBrowserViewerHandler } from './viewerHandler';

function makeRequest(method: 'GET' | 'POST' = 'POST') {
  return {
    method,
    query: {},
    body: {
      streamId: 'conversation-1',
      expectedCreatedAt: 1_800_000_000_000,
      conversationId: 'conversation-1',
    },
    user: { id: 'river-user-1', provider: 'leaf', role: 'USER' },
    config: {
      config: {
        capabilityHub: {
          localPoc: {
            enabled: true,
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
  return {
    set: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  } as unknown as Response & {
    set: jest.Mock;
    status: jest.Mock;
    json: jest.Mock;
  };
}

describe('Browser Viewer Project authorization', () => {
  it('uses the request-scoped role to return static Viewer configuration', async () => {
    const req = makeRequest('GET');
    req.body = {};
    const getRoleByName = jest.fn();
    const getRoleForRequest = jest
      .fn()
      .mockResolvedValue({ permissions: { BROWSER: { USE: true } } });
    const res = makeResponse();
    const handler = createBrowserViewerHandler({
      getRoleByName,
      getRoleForRequest,
      getJob: jest.fn(),
    });

    await handler(req, res);

    expect(getRoleForRequest).toHaveBeenCalledWith(req, 'USER');
    expect(getRoleByName).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ viewerUrl: 'http://127.0.0.1:8325/viewer' });
  });

  it('fails closed before Viewer exchange when the Project scope is denied', async () => {
    const req = makeRequest();
    const getJob = jest.fn();
    const authorizeProject = jest.fn().mockResolvedValue(null);
    const res = makeResponse();
    const handler = createBrowserViewerHandler({
      getRoleForRequest: jest
        .fn()
        .mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getJob,
      authorizeProject,
    });

    await handler(req, res);

    expect(authorizeProject).toHaveBeenCalledWith(req, res, 'conversation-1');
    expect(getJob).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ code: 'BROWSER_VIEWER_FORBIDDEN' });
  });
});
