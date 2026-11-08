import express from 'express';
import request from 'supertest';
import { tenantStorage } from '@librechat/data-schemas';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import type { IRole } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createLeafAgentAdminScope } from './agentAdminScope';
import { createAgentManagementCreateHandler } from '../../agents/creates';

describe('LEAF Agent administration scope', () => {
  const hasPlatformAccess = jest.fn();
  let tenant: string | null = 'deployment-a';
  let user: Record<string, unknown>;
  const app = express();
  app.use((req, _res, next) => {
    req.user = user as typeof req.user;
    next();
  });
  app.use(createLeafAgentAdminScope({ deploymentTenant: () => tenant, hasPlatformAccess }));
  app.get('/', (req, res) => {
    res.json({
      userTenant: (req.user as IUser | undefined)?.tenantId ?? null,
      storageTenant: tenantStorage.getStore()?.tenantId ?? null,
    });
  });
  beforeEach(() => {
    user = { id: 'admin', role: 'ADMIN' };
    tenant = 'deployment-a';
    hasPlatformAccess.mockReset().mockResolvedValue(true);
  });

  it('runs a verified platform manager inside the deployment tenant without changing the original account', async () => {
    const original = user;
    const response = await request(app).get('/');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ userTenant: 'deployment-a', storageTenant: 'deployment-a' });
    expect(original).not.toHaveProperty('tenantId');
    expect(hasPlatformAccess).toHaveBeenCalledWith(original);
  });

  it('refuses missing platform authority and invalid deployment settings', async () => {
    hasPlatformAccess.mockResolvedValue(false);
    expect((await request(app).get('/')).status).toBe(403);
    tenant = ' deployment-a';
    expect((await request(app).get('/')).status).toBe(403);
  });

  it('preserves an existing scoped identity instead of overriding it', async () => {
    user.tenantId = 'deployment-b';
    const response = await request(app).get('/');
    expect(response.body).toEqual({ userTenant: 'deployment-b', storageTenant: null });
    expect(hasPlatformAccess).not.toHaveBeenCalled();
  });

  it('keeps non-LEAF deployments unchanged and fails closed on authority errors', async () => {
    tenant = null;
    expect((await request(app).get('/')).body).toEqual({ userTenant: null, storageTenant: null });
    tenant = 'deployment-a';
    hasPlatformAccess.mockRejectedValue(new Error('private detail'));
    const response = await request(app).get('/');
    expect(response.status).toBe(503);
    expect(response.text).not.toContain('private detail');
  });

  it('preserves the native Agent USE and CREATE gate in the deployment scope', async () => {
    const createAgent = jest.fn(async (req: Request, res: Response) => {
      expect((req.user as IUser).tenantId).toBe('deployment-a');
      expect(tenantStorage.getStore()?.tenantId).toBe('deployment-a');
      return res.status(201).json({
        id: 'agent-test',
        name: 'Test',
        provider: 'openAI',
        model: 'example',
        versions: [{}],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
    const getRoleByName = jest.fn().mockImplementation(
      async () =>
        ({
          permissions: {
            [PermissionTypes.AGENTS]: { [Permissions.USE]: true, [Permissions.CREATE]: true },
          },
        }) as unknown as IRole,
    );
    const createApp = express();
    createApp.use(express.json());
    createApp.use((req, _res, next) => {
      req.user = user as typeof req.user;
      next();
    });
    createApp.use(createLeafAgentAdminScope({ deploymentTenant: () => tenant, hasPlatformAccess }));
    const create = createAgentManagementCreateHandler({ getRoleByName, createAgent });
    createApp.post('/', (req, res) => {
      void create(req, res);
    });
    const body = { name: 'Test', provider: 'openAI', model: 'example' };
    expect((await request(createApp).post('/').send(body)).status).toBe(201);
    expect(createAgent).toHaveBeenCalledTimes(1);
    getRoleByName.mockResolvedValueOnce({
      permissions: {
        [PermissionTypes.AGENTS]: { [Permissions.USE]: true, [Permissions.CREATE]: false },
      },
    });
    expect((await request(createApp).post('/').send(body)).status).toBe(403);
    expect(createAgent).toHaveBeenCalledTimes(1);
  });
});
