import express from 'express';
import request from 'supertest';
import { createRcSelectionRouter } from './selection';

const actor = { tenantId: 'tenant', riverUserId: 'b', leafUserId: 'leaf-b', sessionId: 's' };
const account = { id: 'RC-003', tenantId: 'tenant', projectId: 'site', holderId: 'b', version: 2 };
const url = '/rc/accounts/RC-003/context?version=2';

function setup() {
  const context = jest.fn().mockResolvedValue(actor);
  const getById = jest.fn().mockResolvedValue(account);
  const canAccessProject = jest.fn().mockResolvedValue(true);
  const app = express();
  app.use(
    '/rc',
    createRcSelectionRouter({
      requireAuth: (_req, _res, next) => next(),
      context,
      getById,
      canAccessProject,
    }),
  );
  return { app, context, getById, canAccessProject };
}

it('returns only the current assignment context using the server session', async () => {
  const f = setup();
  const result = await request(f.app).get(`${url}&userId=a&tenantId=other`);
  expect(result.status).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).toEqual({ ok: true, value: { id: 'RC-003', projectId: 'site', version: 2 } });
  expect(f.getById).toHaveBeenCalledWith('tenant', 'RC-003');
  expect(f.canAccessProject).toHaveBeenCalledTimes(2);
  expect(f.canAccessProject).toHaveBeenCalledWith(actor, 'site');
});

it('rejects absent, repeated, malformed, negative and unsafe versions', async () => {
  const f = setup();
  for (const query of [
    '',
    '?version=-1',
    '?version=01',
    '?version=2&version=2',
    '?version=9007199254740992',
  ]) {
    expect((await request(f.app).get(`/rc/accounts/RC-003/context${query}`)).status).toBe(400);
  }
  expect(f.getById).not.toHaveBeenCalled();
});

it('denies missing, wrong tenant or holder and project access', async () => {
  for (const bad of [null, { ...account, tenantId: 'other' }, { ...account, holderId: 'a' }]) {
    const f = setup();
    f.getById.mockResolvedValueOnce(bad);
    expect((await request(f.app).get(url)).status).toBe(403);
    expect(f.canAccessProject).not.toHaveBeenCalled();
  }
  const f = setup();
  f.canAccessProject.mockResolvedValue(false);
  expect((await request(f.app).get(url)).status).toBe(403);
});

it('rejects stale and concurrently changed assignments', async () => {
  const stale = setup();
  expect((await request(stale.app).get('/rc/accounts/RC-003/context?version=1')).status).toBe(409);
  const changed = setup();
  changed.getById
    .mockResolvedValueOnce(account)
    .mockResolvedValueOnce({ ...account, holderId: 'a', version: 3 });
  expect((await request(changed.app).get(url)).status).toBe(409);
});

it('rejects invalid or changed session and revoked project membership', async () => {
  const invalid = setup();
  invalid.context.mockRejectedValueOnce(
    Object.assign(new Error('secret'), { code: 'SESSION_INVALID' }),
  );
  expect((await request(invalid.app).get(url)).status).toBe(401);
  const changed = setup();
  changed.context
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce({ ...actor, sessionId: 'other' });
  expect((await request(changed.app).get(url)).status).toBe(401);
  const revoked = setup();
  revoked.canAccessProject.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await request(revoked.app).get(url)).status).toBe(403);
});

it('uses immutable snapshots when source objects mutate during the second access check', async () => {
  const f = setup();
  const actorRecord = { ...actor };
  const assignmentRecord = { ...account };
  f.context.mockResolvedValue(actorRecord);
  f.getById.mockResolvedValue(assignmentRecord);
  f.canAccessProject.mockImplementation(async (verifiedActor, projectId) => {
    expect(Object.isFrozen(verifiedActor)).toBe(true);
    expect(verifiedActor.riverUserId).toBe('b');
    expect(projectId).toBe('site');
    if (f.canAccessProject.mock.calls.length === 2) {
      actorRecord.riverUserId = 'a';
      assignmentRecord.projectId = 'other-site';
      assignmentRecord.version = 3;
    }
    return true;
  });
  const result = await request(f.app).get(url);
  expect(result.status).toBe(200);
  expect(result.body).toEqual({ ok: true, value: { id: 'RC-003', projectId: 'site', version: 2 } });
});

it('fails without leaking underlying errors when the store or LEAF is unavailable', async () => {
  for (const key of ['getById', 'canAccessProject'] as const) {
    const f = setup();
    f[key].mockRejectedValueOnce(new Error('private failure detail'));
    const result = await request(f.app).get(url);
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
  }
});
