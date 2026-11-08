import express from 'express';
import request from 'supertest';
import { createLeafAgentRolesHandler, createLeafAgentViewerGuard } from './agentViewerGuard';

const id = '507f1f77bcf86cd799439011';
const viewer = { type: 'user', id, accessRoleId: 'agent_viewer' };

describe('deployment-scoped agent viewer guard', () => {
  const findUser = jest.fn();
  const findRolesByNames = jest.fn();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { tenantId: 'tenant-a' } as typeof req.user;
    res.locals.leafDeploymentAgentAdmin = true;
    next();
  });
  app.put('/', createLeafAgentViewerGuard({ findUser, findRolesByNames }), (_req, res) => {
    res.sendStatus(204);
  });

  beforeEach(() => {
    findUser.mockReset();
    findRolesByNames.mockReset();
  });

  it('allows a single same-tenant viewer grant and revocation', async () => {
    findUser.mockResolvedValue({ _id: id });
    await request(app)
      .put('/')
      .send({ updated: [viewer], removed: [] })
      .expect(204);
    expect(findUser).toHaveBeenCalledWith({ _id: id, tenantId: 'tenant-a' });
    await request(app)
      .put('/')
      .send({ updated: [], removed: [{ type: 'user', id }] })
      .expect(204);
  });

  it('rejects users outside the tenant and does not hide database errors', async () => {
    findUser.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('private details'));
    await request(app)
      .put('/')
      .send({ updated: [viewer] })
      .expect(404);
    const response = await request(app)
      .put('/')
      .send({ updated: [viewer] })
      .expect(503);
    expect(response.text).not.toContain('private details');
  });

  it('allows a verified role viewer grant and revocation', async () => {
    findRolesByNames.mockResolvedValue([{ name: 'Maintenance' }]);
    await request(app)
      .put('/')
      .send({ updated: [{ type: 'role', id: 'Maintenance', accessRoleId: 'agent_viewer' }] })
      .expect(204);
    await request(app)
      .put('/')
      .send({ removed: [{ type: 'role', id: 'Maintenance' }] })
      .expect(204);
    expect(findUser).not.toHaveBeenCalled();
    expect(findRolesByNames).toHaveBeenCalledWith(['Maintenance']);
  });

  it('rejects missing or mismatched roles and does not hide lookup errors', async () => {
    findRolesByNames
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ name: 'Maintenance' }, { name: 'Maintenance' }])
      .mockResolvedValueOnce([{ name: 'Other' }])
      .mockRejectedValueOnce(new Error('private'));
    const payload = {
      updated: [{ type: 'role', id: 'Maintenance', accessRoleId: 'agent_viewer' }],
    };
    await request(app).put('/').send(payload).expect(404);
    await request(app).put('/').send(payload).expect(404);
    await request(app).put('/').send(payload).expect(404);
    const response = await request(app).put('/').send(payload).expect(503);
    expect(response.text).not.toContain('private');
  });

  it('rejects public, other roles, elevated, and bulk grants', async () => {
    for (const input of [
      { public: true, publicAccessRoleId: 'agent_viewer' },
      { updated: [{ type: 'role', id: 'USER', accessRoleId: 'agent_owner' }] },
      { updated: [{ type: 'role', id: ' USER ', accessRoleId: 'agent_viewer' }] },
      { updated: [{ ...viewer, accessRoleId: 'agent_owner' }] },
      { updated: [viewer, viewer] },
    ]) {
      await request(app).put('/').send(input).expect(400);
    }
    expect(findUser).not.toHaveBeenCalled();
  });
});

describe('deployment-scoped Agent role listing', () => {
  const listRoles = jest.fn();
  const countRoles = jest.fn();
  const app = express();
  app.get('/', createLeafAgentRolesHandler({ listRoles, countRoles }));

  it('returns a page and total so callers can retrieve every role', async () => {
    listRoles.mockResolvedValue([{ name: 'Maintenance' }]);
    countRoles.mockResolvedValue(72);
    const response = await request(app).get('/?offset=50').expect(200);
    expect(response.body).toEqual({ roles: [{ name: 'Maintenance' }], total: 72, offset: 50 });
    expect(listRoles).toHaveBeenCalledWith({ limit: 50, offset: 50 });
  });
  it('rejects invalid offsets and hides lookup failures', async () => {
    await request(app).get('/?offset=-1').expect(400);
    listRoles.mockRejectedValue(new Error('private'));
    const response = await request(app).get('/').expect(503);
    expect(response.text).not.toContain('private');
  });
});
