import express from 'express';
import request from 'supertest';
import { createActiveRcResolver } from './active';

const actor = { tenantId: 't1', riverUserId: 'B', leafUserId: 'leaf-B', sessionId: 'session' };
const assignment = { tenantId: 't1', id: 'RC-003', projectId: 'p1', holderId: 'B', version: 2 };

function fixture() {
  const deps = {
    context: jest.fn().mockResolvedValue(actor),
    getById: jest.fn().mockResolvedValue(assignment),
    canAccessProject: jest.fn().mockResolvedValue(true),
  };
  const resolve = createActiveRcResolver(deps);
  const app = express();
  app.use(express.json());
  app.get('/resource', async (req, res) => {
    try {
      res.json(await resolve(req));
    } catch {
      res.status(503).json({ error: 'unavailable' });
    }
  });
  app.post('/resource', async (req, res) => {
    try {
      res.json(await resolve(req));
    } catch {
      res.status(503).json({ error: 'unavailable' });
    }
  });
  const get = () =>
    request(app).get('/resource').set('X-LEAF-RC-ID', 'RC-003').set('X-LEAF-RC-VERSION', '2');
  return { deps, app, get };
}

it('resolves an RC selection from the submitted leaf room as a non-authoritative hint', async () => {
  const f = fixture();
  const response = await request(f.app)
    .post('/resource')
    .send({ leafRoom: { rcSelection: { id: 'RC-003', version: 2 } } });
  expect(response.body).toEqual({ ok: true, value: { id: 'RC-003', projectId: 'p1', version: 2 } });
  expect(f.deps.getById).toHaveBeenCalledWith('t1', 'RC-003');
  expect(f.deps.canAccessProject).toHaveBeenCalledWith(actor, 'p1');
});

it('rejects a stale body version or disagreement between body and headers', async () => {
  const f = fixture();
  const stale = await request(f.app)
    .post('/resource')
    .send({ leafRoom: { rcSelection: { id: 'RC-003', version: 1 } } });
  expect(stale.body).toEqual({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
  const mismatch = await request(f.app)
    .post('/resource')
    .set('X-LEAF-RC-ID', 'RC-003')
    .set('X-LEAF-RC-VERSION', '2')
    .send({ leafRoom: { rcSelection: { id: 'RC-OTHER', version: 2 } } });
  expect(mismatch.body).toEqual({ ok: false, error: 'INVALID_SELECTION' });
});

it('uses trusted session, holder and project rather than caller-supplied actor or project', async () => {
  const f = fixture();
  const response = await f.get().set('X-LEAF-PROJECT-ID', 'other').set('X-LEAF-USER-ID', 'A');
  expect(response.body).toEqual({ ok: true, value: { id: 'RC-003', projectId: 'p1', version: 2 } });
  expect(f.deps.getById).toHaveBeenCalledWith('t1', 'RC-003');
  expect(f.deps.canAccessProject).toHaveBeenCalledWith(actor, 'p1');
  expect(f.deps.canAccessProject).toHaveBeenCalledTimes(2);
});

it.each([undefined, '', '02', '-1', '1.5', '9007199254740992'])(
  'rejects invalid version %s before lookup',
  async (version) => {
    const f = fixture();
    const req = request(f.app).get('/resource').set('X-LEAF-RC-ID', 'RC-003');
    if (version !== undefined) req.set('X-LEAF-RC-VERSION', version);
    expect((await req).body).toEqual({ ok: false, error: 'INVALID_SELECTION' });
    expect(f.deps.context).not.toHaveBeenCalled();
  },
);

it('rejects cross-tenant, wrong holder, stale version, and denied project', async () => {
  const f = fixture();
  f.deps.getById.mockResolvedValueOnce({ ...assignment, tenantId: 't2' });
  expect((await f.get()).body.error).toBe('FORBIDDEN');
  f.deps.getById.mockResolvedValueOnce({ ...assignment, holderId: 'A' });
  expect((await f.get()).body.error).toBe('FORBIDDEN');
  f.deps.getById.mockResolvedValueOnce({ ...assignment, version: 3 });
  expect((await f.get()).body.error).toBe('RC_ASSIGNMENT_CHANGED');
  f.deps.canAccessProject.mockResolvedValueOnce(false);
  expect((await f.get()).body.error).toBe('FORBIDDEN');
});

it('rejects identity and assignment changes during verification', async () => {
  const f = fixture();
  f.deps.context
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce({ ...actor, leafUserId: 'leaf-A' });
  expect((await f.get()).body.error).toBe('UNAUTHENTICATED');
  f.deps.getById
    .mockResolvedValueOnce(assignment)
    .mockResolvedValueOnce({ ...assignment, holderId: 'A', version: 3 });
  expect((await f.get()).body.error).toBe('RC_ASSIGNMENT_CHANGED');
});

it('rejects permissions revoked during the same request', async () => {
  const f = fixture();
  f.deps.canAccessProject.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await f.get()).body).toEqual({ ok: false, error: 'FORBIDDEN' });
});

it('fails closed on upstream or database failure without exposing details', async () => {
  const f = fixture();
  f.deps.getById.mockRejectedValueOnce(new Error('private database details'));
  expect((await f.get()).status).toBe(503);
  f.deps.canAccessProject.mockRejectedValueOnce(new Error('private LEAF details'));
  const response = await f.get();
  expect(response.status).toBe(503);
  expect(response.body).toEqual({ error: 'unavailable' });
});
