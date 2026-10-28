import express from 'express';
import request from 'supertest';
import { createRcPersonalRouter } from './personal';

describe('personal RC accounts', () => {
  const actor = {
    tenantId: 'tenant',
    riverUserId: 'b',
    leafUserId: 'leaf-b',
    sessionId: 'session',
  };
  const account = {
    id: 'RC-003',
    tenantId: 'tenant',
    projectId: 'site',
    projectName: 'Site',
    holderId: 'b',
    version: 2,
  };
  const setup = () => {
    const context = jest.fn().mockResolvedValue(actor);
    const list = jest.fn().mockResolvedValue([account]);
    const verifyProjects = jest.fn().mockResolvedValue(['site']);
    const eligibleProjects = jest.fn().mockResolvedValue({ ok: true, projectIds: ['site'] });
    const provision = jest.fn().mockResolvedValue(undefined);
    const app = express();
    app.use(
      '/rc',
      createRcPersonalRouter({
        requireAuth: (_req, _res, next) => next(),
        context,
        list,
        verifyProjects,
        eligibleProjects,
        provision,
      }),
    );
    return { app, context, list, verifyProjects, eligibleProjects, provision };
  };

  it('uses the server session and checks B project before returning metadata', async () => {
    const f = setup();
    const result = await request(f.app).get('/rc/accounts?userId=a&tenantId=other');
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).toEqual({
      ok: true,
      value: [{ id: 'RC-003', projectId: 'site', projectName: 'Site', version: 2 }],
    });
    expect(f.list).toHaveBeenCalledWith('tenant', 'b');
    expect(f.verifyProjects).toHaveBeenCalledWith(actor, ['site']);
  });

  it('rechecks the session before returning a genuine empty list', async () => {
    const f = setup();
    f.list.mockResolvedValue([]);
    f.verifyProjects.mockResolvedValue([]);
    expect((await request(f.app).get('/rc/accounts')).body).toEqual({ ok: true, value: [] });
    expect(f.verifyProjects).toHaveBeenCalledWith(actor, []);
    expect(f.context).toHaveBeenCalledTimes(2);
  });

  it('never shows an assignment outside B project access', async () => {
    const f = setup();
    f.verifyProjects.mockResolvedValueOnce([]);
    expect((await request(f.app).get('/rc/accounts')).body).toEqual({
      ok: false,
      error: 'RC_ACCESS_UNAVAILABLE',
    });
  });

  it('does not return results if authority is unavailable or a tenant is wrong', async () => {
    const f = setup();
    f.verifyProjects.mockRejectedValueOnce(new Error('private details'));
    expect((await request(f.app).get('/rc/accounts')).body).toEqual({
      ok: false,
      error: 'RC_ACCESS_UNAVAILABLE',
    });
    f.list.mockResolvedValueOnce([{ ...account, tenantId: 'other' }]);
    expect((await request(f.app).get('/rc/accounts')).status).toBe(503);
  });

  it('reports a conflict if an assignment changes during verification', async () => {
    const f = setup();
    f.list.mockResolvedValueOnce([account]).mockResolvedValueOnce([{ ...account, version: 3 }]);
    const result = await request(f.app).get('/rc/accounts');
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
  });

  it('rejects an invalid session', async () => {
    const f = setup();
    f.context.mockRejectedValueOnce(
      Object.assign(new Error('bad session'), { code: 'SESSION_INVALID' }),
    );
    expect((await request(f.app).get('/rc/accounts')).status).toBe(401);
    expect(f.list).not.toHaveBeenCalled();
  });

  it('rejects a session changed while LEAF access was checked', async () => {
    const f = setup();
    f.context
      .mockResolvedValueOnce(actor)
      .mockResolvedValueOnce({ ...actor, sessionId: 'different' });
    const result = await request(f.app).get('/rc/accounts');
    expect(result.status).toBe(401);
    expect(result.body).toEqual({ ok: false, error: 'UNAUTHENTICATED' });
  });

  it('provisions distinct RCs only for server-verified project memberships', async () => {
    const f = setup();
    const result = await request(f.app)
      .post('/rc/accounts/ensure')
      .send({ projectIds: ['other'] });
    expect(result.status).toBe(204);
    expect(f.eligibleProjects).toHaveBeenCalledWith(actor);
    expect(f.provision).toHaveBeenCalledWith(actor, ['site']);
    expect(f.verifyProjects).toHaveBeenCalledWith(actor, ['site']);
  });
});
