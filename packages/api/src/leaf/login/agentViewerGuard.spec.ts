import express from 'express';
import request from 'supertest';
import { createLeafAgentViewerGuard } from './agentViewerGuard';

const id = '507f1f77bcf86cd799439011';
const viewer = { type: 'user', id, accessRoleId: 'agent_viewer' };

describe('deployment-scoped agent viewer guard', () => {
  const findUser = jest.fn();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { tenantId: 'tenant-a' } as typeof req.user;
    res.locals.leafDeploymentAgentAdmin = true;
    next();
  });
  app.put('/', createLeafAgentViewerGuard({ findUser }), (_req, res) => {
    res.sendStatus(204);
  });

  beforeEach(() => findUser.mockReset());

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

  it('allows a single ordinary-user role viewer grant and revocation', async () => {
    await request(app)
      .put('/')
      .send({ updated: [{ type: 'role', id: 'USER', accessRoleId: 'agent_viewer' }] })
      .expect(204);
    await request(app)
      .put('/')
      .send({ removed: [{ type: 'role', id: 'USER' }] })
      .expect(204);
    expect(findUser).not.toHaveBeenCalled();
  });

  it('rejects public, other roles, elevated, and bulk grants', async () => {
    for (const input of [
      { public: true, publicAccessRoleId: 'agent_viewer' },
      { updated: [{ type: 'role', id: 'ADMIN', accessRoleId: 'agent_viewer' }] },
      { updated: [{ type: 'role', id: 'USER', accessRoleId: 'agent_owner' }] },
      { updated: [{ ...viewer, accessRoleId: 'agent_owner' }] },
      { updated: [viewer, viewer] },
    ]) {
      await request(app).put('/').send(input).expect(400);
    }
    expect(findUser).not.toHaveBeenCalled();
  });
});
