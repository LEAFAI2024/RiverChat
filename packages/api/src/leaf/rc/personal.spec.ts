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
    const getById = jest.fn().mockResolvedValue({
      id: account.id,
      tenantId: account.tenantId,
      projectId: account.projectId,
      holderId: account.holderId,
      version: account.version,
    });
    const getSelection = jest.fn().mockResolvedValue(null);
    const setSelection = jest.fn().mockResolvedValue(true);
    const verifyProjects = jest.fn().mockResolvedValue(['site']);
    const eligibleProject = jest
      .fn()
      .mockImplementation(async (_actor, projectId) => projectId === 'site');
    const provision = jest.fn().mockResolvedValue(undefined);
    const autoProvision = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 'ready', projectId: 'site' });
    const app = express();
    app.use(express.json());
    app.use(
      '/rc',
      createRcPersonalRouter({
        requireAuth: (_req, _res, next) => next(),
        context,
        list,
        getById,
        getSelection,
        setSelection,
        verifyProjects,
        eligibleProject,
        provision,
        autoProvision,
      }),
    );
    return {
      app,
      context,
      list,
      getById,
      getSelection,
      setSelection,
      verifyProjects,
      eligibleProject,
      provision,
      autoProvision,
    };
  };

  it('auto-selects the only accessible RC without storing a preference', async () => {
    const f = setup();
    const result = await request(f.app).get('/rc/accounts/selection');
    expect(result.status).toBe(200);
    expect(result.body.value).toEqual({
      state: 'auto',
      selection: {
        id: account.id,
        projectId: account.projectId,
        projectName: account.projectName,
        version: account.version,
      },
    });
    expect(f.getSelection).not.toHaveBeenCalled();
  });

  it('requires a choice when multiple accessible RCs exist and restores a valid saved choice', async () => {
    const f = setup();
    const second = { ...account, id: 'RC-004', projectId: 'site-2', projectName: 'Site 2' };
    f.list.mockResolvedValue([account, second]);
    f.verifyProjects.mockResolvedValue(['site', 'site-2']);
    expect((await request(f.app).get('/rc/accounts/selection')).body.value).toEqual({
      state: 'required',
    });
    f.getSelection.mockResolvedValue({ rcId: second.id, version: second.version });
    f.getById.mockResolvedValueOnce({
      id: second.id,
      tenantId: second.tenantId,
      projectId: second.projectId,
      holderId: second.holderId,
      version: second.version,
    });
    expect((await request(f.app).get('/rc/accounts/selection')).body.value).toEqual({
      state: 'selected',
      selection: {
        id: second.id,
        projectId: second.projectId,
        projectName: second.projectName,
        version: second.version,
      },
    });
  });

  it('does not restore a saved preference after assignment version changes', async () => {
    const f = setup();
    f.list.mockResolvedValue([account, { ...account, id: 'RC-004' }]);
    f.verifyProjects.mockResolvedValue(['site']);
    f.getSelection.mockResolvedValue({ rcId: account.id, version: account.version - 1 });
    expect((await request(f.app).get('/rc/accounts/selection')).body.value).toEqual({
      state: 'required',
    });
  });

  it('revalidates the selected assignment without rereading the full RC list', async () => {
    const f = setup();
    f.getById.mockResolvedValueOnce(null);
    const result = await request(f.app).get('/rc/accounts/selection');
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.getById).toHaveBeenCalledWith(actor.tenantId, account.id);
  });

  it('saves only an assigned, accessible RC selection for the authenticated user', async () => {
    const f = setup();
    const result = await request(f.app)
      .put('/rc/accounts/selection')
      .send({ id: account.id, version: account.version });
    expect(result.status).toBe(200);
    expect(result.body.value).toEqual({
      id: account.id,
      projectId: account.projectId,
      projectName: account.projectName,
      version: account.version,
    });
    expect(f.getById).toHaveBeenCalledWith(actor.tenantId, account.id);
    expect(f.setSelection).toHaveBeenCalledWith(
      actor.tenantId,
      actor.riverUserId,
      account.id,
      account.version,
    );
  });

  it('rejects malformed, stale, unassigned, or inaccessible selection writes', async () => {
    const f = setup();
    for (const body of [
      {},
      { id: account.id, version: '2' },
      { id: account.id, version: account.version, tenantId: 'other' },
    ])
      expect((await request(f.app).put('/rc/accounts/selection').send(body)).status).toBe(400);
    expect(f.setSelection).not.toHaveBeenCalled();
    f.getById.mockResolvedValueOnce(null);
    expect(
      (await request(f.app)
        .put('/rc/accounts/selection')
        .send({ id: account.id, version: account.version })).status,
    ).toBe(409);
    f.verifyProjects.mockResolvedValueOnce([]);
    expect(
      (await request(f.app)
        .put('/rc/accounts/selection')
        .send({ id: account.id, version: account.version })).status,
    ).toBe(403);
    expect(f.setSelection).not.toHaveBeenCalled();
  });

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

  it('omits an assignment outside B project access while returning allowed assignments', async () => {
    const f = setup();
    f.verifyProjects.mockResolvedValueOnce([]);
    expect((await request(f.app).get('/rc/accounts')).body).toEqual({ ok: true, value: [] });
  });

  it('keeps allowed RC choices when one assigned project is no longer accessible', async () => {
    const f = setup();
    const other = { ...account, id: 'RC-004', projectId: 'site-2', projectName: 'Site 2' };
    f.list.mockResolvedValue([account, other]);
    f.verifyProjects.mockResolvedValue(['site']);
    const result = await request(f.app).get('/rc/accounts');
    expect(result.status).toBe(200);
    expect(result.body.value).toEqual([
      { id: 'RC-003', projectId: 'site', projectName: 'Site', version: 2 },
    ]);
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

  it('provisions only the selected server-verified project', async () => {
    const f = setup();
    const result = await request(f.app).post('/rc/accounts/ensure').send({ projectId: 'site' });
    expect(result.status).toBe(204);
    expect(f.eligibleProject).toHaveBeenCalledWith(actor, 'site');
    expect(f.provision).toHaveBeenCalledWith(actor, ['site']);
    expect(f.verifyProjects).toHaveBeenCalledWith(actor, ['site']);
  });
  it('rejects absent, extra and unpermitted project selections without creating accounts', async () => {
    const f = setup();
    for (const body of [{}, { projectId: 'site', tenantId: 'other' }]) {
      const result = await request(f.app).post('/rc/accounts/ensure').send(body);
      expect(result.status).toBe(400);
    }
    const unavailable = await request(f.app)
      .post('/rc/accounts/ensure')
      .send({ projectId: 'other' });
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error).toBe('RC_PROJECT_AUTHORITY_UNAVAILABLE');
    expect(f.provision).not.toHaveBeenCalled();
  });
  it('never provisions other eligible projects when one is selected', async () => {
    const f = setup();
    expect(
      (await request(f.app).post('/rc/accounts/ensure').send({ projectId: 'site' })).status,
    ).toBe(204);
    expect(f.provision).toHaveBeenCalledWith(actor, ['site']);
  });
  it('uses server session and returns selected-site auto setup status', async () => {
    const f = setup();
    const result = await request(f.app).post('/rc/accounts/auto').send({ projectId: 'site' });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      value: { ok: true, status: 'ready', projectId: 'site' },
    });
    expect(f.autoProvision).toHaveBeenCalledWith(actor, 'site');
    expect(f.context).toHaveBeenCalledTimes(2);
  });
  it('does not claim automatic setup if the session changed', async () => {
    const f = setup();
    f.context.mockResolvedValueOnce(actor).mockResolvedValueOnce({ ...actor, sessionId: 'other' });
    expect(
      (await request(f.app).post('/rc/accounts/auto').send({ projectId: 'site' })).status,
    ).toBe(401);
  });
  it('rejects missing or extra auto context without touching the session', async () => {
    const f = setup();
    for (const body of [{}, { projectId: '' }, { projectId: 'site', extra: 'other' }]) {
      expect((await request(f.app).post('/rc/accounts/auto').send(body)).status).toBe(400);
    }
    expect(f.context).not.toHaveBeenCalled();
    expect(f.autoProvision).not.toHaveBeenCalled();
  });
  it('reports a changed selection as a conflict', async () => {
    const f = setup();
    f.autoProvision.mockResolvedValueOnce({ ok: false, error: 'RC_SELECTION_CHANGED' });
    const result = await request(f.app).post('/rc/accounts/auto').send({ projectId: 'site' });
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ ok: false, error: 'RC_SELECTION_CHANGED' });
  });
});
