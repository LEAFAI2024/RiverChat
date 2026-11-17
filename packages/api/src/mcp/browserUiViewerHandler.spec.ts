import type { IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createBrowserUiViewerHandler } from './browserUiViewerHandler';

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
