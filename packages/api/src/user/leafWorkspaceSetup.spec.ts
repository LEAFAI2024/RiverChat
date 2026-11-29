import type { IUser } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createLeafWorkspaceSetupHandler } from './leafWorkspaceSetup';

jest.mock('@librechat/data-schemas', () => ({ logger: { error: jest.fn() } }));

function response(): {
  statusCode: number;
  body: unknown;
  status: jest.Mock;
  json: jest.Mock;
} {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockImplementation((statusCode: number) => {
    res.statusCode = statusCode;
    return res;
  });
  res.json.mockImplementation((body: unknown) => {
    res.body = body;
    return res;
  });
  return res;
}

function request(user?: Partial<IUser>): Request & { user?: IUser } {
  return { user } as Request & { user?: IUser };
}

async function invoke(
  handler: ReturnType<typeof createLeafWorkspaceSetupHandler>,
  user?: Partial<IUser>,
) {
  const res = response();
  await handler(request(user) as Parameters<typeof handler>[0], res as unknown as Response);
  return res;
}

describe('LEAF workspace setup completion', () => {
  it('persists completion only for the authenticated LEAF account', async () => {
    const completeSetup = jest.fn().mockResolvedValue({
      id: 'leaf-user',
      leafWorkspaceSetupStatus: 'complete',
    });
    const handler = createLeafWorkspaceSetupHandler({ completeSetup });
    const res = await invoke(handler, {
      id: 'leaf-user',
      provider: 'leaf',
      tenantId: 'tenant-a',
    });

    expect(completeSetup).toHaveBeenCalledWith('leaf-user', 'tenant-a', {
      preserveExpiresAt: true,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ updated: true, leafWorkspaceSetupStatus: 'complete' });
  });

  it('rejects other providers without changing account state', async () => {
    const completeSetup = jest.fn();
    const handler = createLeafWorkspaceSetupHandler({ completeSetup });
    const res = await invoke(handler, { id: 'native-user', provider: 'local' });

    expect(res.statusCode).toBe(403);
    expect(completeSetup).not.toHaveBeenCalled();
  });

  it('requires an authenticated account', async () => {
    const completeSetup = jest.fn();
    const handler = createLeafWorkspaceSetupHandler({ completeSetup });
    const res = await invoke(handler);

    expect(res.statusCode).toBe(401);
    expect(completeSetup).not.toHaveBeenCalled();
  });

  it('does not report completion if the user record is absent', async () => {
    const completeSetup = jest.fn().mockResolvedValue(null);
    const handler = createLeafWorkspaceSetupHandler({ completeSetup });
    const res = await invoke(handler, { id: 'missing-user', provider: 'leaf' });

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error_code: 'USER_NOT_FOUND' });
  });

  it('does not report completion when the returned user is not updated', async () => {
    const completeSetup = jest.fn().mockResolvedValue({
      id: 'leaf-user',
      leafWorkspaceSetupStatus: 'required',
    });
    const handler = createLeafWorkspaceSetupHandler({ completeSetup });
    const res = await invoke(handler, { id: 'leaf-user', provider: 'leaf' });

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error_code: 'LEAF_WORKSPACE_SETUP_NOT_PERSISTED' });
  });

  it('returns a failure when persistence fails', async () => {
    const completeSetup = jest.fn().mockRejectedValue(new Error('database details'));
    const handler = createLeafWorkspaceSetupHandler({ completeSetup });
    const res = await invoke(handler, { id: 'leaf-user', provider: 'leaf' });

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error_code: 'LEAF_WORKSPACE_SETUP_SAVE_FAILED' });
    expect(JSON.stringify(res.body)).not.toContain('database details');
  });
});
