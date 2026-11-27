import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createBrowserViewerHandler } from './viewerHandler';

function makeRequest(method: 'GET' | 'POST' = 'POST') {
  return {
    method,
    query: method === 'GET' ? { conversationId: 'conversation-1' } : {},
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
  it('returns Viewer configuration only after rechecking LEAF Project membership and Browser access', async () => {
    const req = makeRequest('GET');
    req.body = {};
    const getRoleByName = jest.fn();
    const authorizeBrowserProject = jest.fn().mockResolvedValue(true);
    const authorizeProject = jest.fn().mockResolvedValue({
      tenantId: 'tenant-1',
      riverUserId: 'river-user-1',
      groupId: '764',
      authorizeBrowserProject,
    });
    const getRoleForRequest = jest
      .fn()
      .mockResolvedValue({ permissions: { BROWSER: { USE: true } } });
    const res = makeResponse();
    const handler = createBrowserViewerHandler({
      getRoleByName,
      getRoleForRequest,
      getJob: jest.fn(),
      authorizeProject,
    });

    await handler(req, res);

    expect(getRoleForRequest).toHaveBeenCalledWith(req, 'USER');
    expect(getRoleByName).not.toHaveBeenCalled();
    expect(authorizeProject).toHaveBeenCalledWith(req, res, 'conversation-1');
    expect(authorizeBrowserProject).toHaveBeenCalledWith('browser_viewer');
    expect(res.json).toHaveBeenCalledWith({ viewerUrl: 'http://127.0.0.1:8325/viewer' });
  });

  it('does not return static Viewer configuration when the Project Browser switch is off', async () => {
    const req = makeRequest('GET');
    const authorizeBrowserProject = jest.fn().mockResolvedValue(true);
    const res = makeResponse();
    const handler = createBrowserViewerHandler({
      getRoleForRequest: jest
        .fn()
        .mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getJob: jest.fn(),
      authorizeProject: jest.fn().mockResolvedValue({
        tenantId: 'tenant-1',
        riverUserId: 'river-user-1',
        groupId: '764',
        browserEnabled: false,
        authorizeBrowserProject,
      }),
    });

    await handler(req, res);

    expect(authorizeBrowserProject).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ code: 'BROWSER_PROJECT_DISABLED' });
    expect(res.json).not.toHaveBeenCalledWith({ viewerUrl: 'http://127.0.0.1:8325/viewer' });
  });

  it('does not authorize a LEAF Viewer request without an active conversation', async () => {
    const req = makeRequest('GET');
    req.query = {};
    const authorizeProject = jest.fn();
    const res = makeResponse();
    const handler = createBrowserViewerHandler({
      getRoleForRequest: jest
        .fn()
        .mockResolvedValue({ permissions: { BROWSER: { USE: true } } }),
      getJob: jest.fn(),
      authorizeProject,
    });

    await handler(req, res);

    expect(authorizeProject).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).not.toHaveBeenCalledWith({ viewerUrl: 'http://127.0.0.1:8325/viewer' });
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
