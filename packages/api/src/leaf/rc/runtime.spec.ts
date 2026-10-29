import express from 'express';
import request from 'supertest';
import type { RequestHandler } from 'express';
import { FoundationError } from '../foundation/types';
import { createRcRuntimeRouter } from './runtime';

const actor = { tenantId: 't', riverUserId: 'b', leafUserId: 'leaf-b', sessionId: 'session' };
const assignment = { tenantId: 't', id: 'RC-003', projectId: 'site', holderId: 'b', version: 2 };

function setup(requireAuth: RequestHandler = (_req, _res, next) => next()) {
  const bridge = { context: jest.fn().mockResolvedValue(actor) };
  const foundation = {
    verifyUserGroupAccess: jest.fn().mockResolvedValue(true),
    getSavedRoom: jest
      .fn()
      .mockResolvedValue({ type: 'single', groupIds: ['site'], state: 'READY' }),
    listGroups: jest
      .fn()
      .mockResolvedValue([{ groupId: 'site', state: 'FRESH', snapshot: { version: 'v1' } }]),
  };
  const store = {
    getById: jest.fn().mockResolvedValue(assignment),
    getSelectionPreference: jest.fn().mockResolvedValue(null),
    setSelectionPreference: jest.fn().mockResolvedValue(true),
    listForHolder: jest
      .fn()
      .mockResolvedValue([{ ...assignment, holderName: null, projectName: 'Site' }]),
    ensureForHolderProjects: jest.fn().mockResolvedValue(undefined),
  };
  const isLeafUser = jest.fn().mockReturnValue(true);
  const getSessionId = jest.fn().mockReturnValue('session');
  const app = express();
  app.use(express.json());
  app.use(
    '/rc',
    createRcRuntimeRouter({
      ready: Promise.resolve(),
      publicOrigin: 'http://localhost',
      requireAuth,
      isLeafUser,
      getNativeUserId: () => 'b',
      getSessionId,
      bridge,
      foundation,
      store,
    }),
  );
  return { app, bridge, foundation, store, isLeafUser, getSessionId };
}

it('enforces the host authentication handler on both routes', async () => {
  const f = setup((_req, res) => {
    res.sendStatus(401);
  });
  expect((await request(f.app).get('/rc/accounts')).status).toBe(401);
  expect((await request(f.app).get('/rc/accounts/RC-003/context?version=2')).status).toBe(401);
  expect(f.bridge.context).not.toHaveBeenCalled();
  expect(f.store.listForHolder).not.toHaveBeenCalled();
  expect(f.store.getById).not.toHaveBeenCalled();
});

it('keeps personal list and selection routes on the same authenticated RC mount', async () => {
  const f = setup();
  const list = await request(f.app).get('/rc/accounts');
  expect(list.status).toBe(200);
  expect(list.body.value).toEqual([
    { id: 'RC-003', projectId: 'site', projectName: 'Site', version: 2 },
  ]);
  const selected = await request(f.app).get('/rc/accounts/RC-003/context?version=2');
  expect(selected.status).toBe(200);
  expect(selected.body.value).toEqual({ id: 'RC-003', projectId: 'site', version: 2 });
  expect(f.bridge.context).toHaveBeenCalledWith('b', 'session');
  expect(f.store.getById).toHaveBeenCalledWith('t', 'RC-003');
  expect(f.foundation.verifyUserGroupAccess).toHaveBeenCalledWith(
    { tenantId: 't', userId: 'b', leafUserId: 'leaf-b' },
    'site',
  );
});

it('wires the authenticated server-side RC preference endpoint to persistent storage', async () => {
  const f = setup();
  const selected = await request(f.app)
    .put('/rc/accounts/selection')
    .set('Origin', 'http://localhost')
    .send({ id: 'RC-003', version: 2 });
  expect(selected.status).toBe(200);
  expect(selected.body.value).toEqual({
    id: 'RC-003',
    projectId: 'site',
    projectName: 'Site',
    version: 2,
  });
  expect(f.store.setSelectionPreference).toHaveBeenCalledWith('t', 'b', 'RC-003', 2);
  expect((await request(f.app).get('/rc/accounts/selection')).body.value).toEqual({
    state: 'auto',
    selection: { id: 'RC-003', projectId: 'site', projectName: 'Site', version: 2 },
  });
});

it('creates an RC only for the selected verified project', async () => {
  const f = setup();
  const result = await request(f.app)
    .post('/rc/accounts/ensure')
    .set('Origin', 'http://localhost')
    .send({ projectId: 'site' });
  expect(result.status).toBe(204);
  expect(f.foundation.listGroups).toHaveBeenCalledWith(actor);
  expect(f.store.ensureForHolderProjects).toHaveBeenCalledWith('t', 'b', 'leaf-b', 'session', [
    'site',
  ]);
  expect(f.foundation.verifyUserGroupAccess).toHaveBeenCalledWith(
    { tenantId: 't', userId: 'b', leafUserId: 'leaf-b' },
    'site',
  );
});

it.each([
  { groups: [] },
  { groups: [{ groupId: 'site', state: 'STALE', snapshot: { version: 'v1' } }] },
])('does not provision partial or unavailable project authority', async ({ groups }) => {
  const f = setup();
  f.foundation.listGroups.mockResolvedValue(groups);
  const result = await request(f.app)
    .post('/rc/accounts/ensure')
    .set('Origin', 'http://localhost')
    .send({ projectId: 'site' });
  expect(result.status).toBe(503);
  expect(result.body).toEqual({ ok: false, error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE' });
  expect(f.store.ensureForHolderProjects).not.toHaveBeenCalled();
});

it('does not let an unrelated stale project block the selected verified project', async () => {
  const f = setup();
  f.foundation.listGroups.mockResolvedValue([
    { groupId: 'site', state: 'FRESH', snapshot: { version: 'v1' } },
    { groupId: 'other', state: 'STALE' },
  ]);
  expect(
    (
      await request(f.app)
        .post('/rc/accounts/ensure')
        .set('Origin', 'http://localhost')
        .send({ projectId: 'site' })
    ).status,
  ).toBe(204);
  expect(f.store.ensureForHolderProjects).toHaveBeenCalledWith('t', 'b', 'leaf-b', 'session', [
    'site',
  ]);
});

it('automatically provisions only the saved single-site room', async () => {
  const f = setup();
  const response = await request(f.app)
    .post('/rc/accounts/auto')
    .set('Origin', 'http://localhost')
    .send({ projectId: 'site' });
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    ok: true,
    value: { ok: true, status: 'ready', projectId: 'site' },
  });
  expect(f.store.ensureForHolderProjects).toHaveBeenCalledWith(
    't',
    'b',
    'leaf-b',
    'session',
    ['site'],
    'site',
  );
});
it('never provisions all sites when the saved room is multi-site', async () => {
  const f = setup();
  f.foundation.getSavedRoom.mockResolvedValueOnce({
    type: 'all-group',
    groupIds: ['site', 'other'],
    state: 'READY',
  });
  const response = await request(f.app)
    .post('/rc/accounts/auto')
    .set('Origin', 'http://localhost')
    .send({ projectId: 'site' });
  expect(response.status).toBe(409);
  expect(response.body).toEqual({ ok: false, error: 'RC_SELECTION_CHANGED' });
  expect(f.store.ensureForHolderProjects).not.toHaveBeenCalled();
});

it('does not provision when another tab has changed the saved site', async () => {
  const f = setup();
  f.foundation.getSavedRoom.mockResolvedValueOnce({
    type: 'single',
    groupIds: ['other'],
    state: 'READY',
  });
  const response = await request(f.app)
    .post('/rc/accounts/auto')
    .set('Origin', 'http://localhost')
    .send({ projectId: 'site' });
  expect(response.status).toBe(409);
  expect(response.body).toEqual({ ok: false, error: 'RC_SELECTION_CHANGED' });
  expect(f.store.ensureForHolderProjects).not.toHaveBeenCalled();
});
it('maps a transactional late site change to a safe conflict', async () => {
  const f = setup();
  f.store.ensureForHolderProjects.mockRejectedValueOnce(
    Object.assign(new Error('private database detail'), { code: 'RC_PROVISION_SELECTION_CHANGED' }),
  );
  const response = await request(f.app)
    .post('/rc/accounts/auto')
    .set('Origin', 'http://localhost')
    .send({ projectId: 'site' });
  expect(response.status).toBe(409);
  expect(response.body).toEqual({ ok: false, error: 'RC_SELECTION_CHANGED' });
});

it('rejects cross-origin auto provisioning before accessing the session', async () => {
  const f = setup();
  const response = await request(f.app)
    .post('/rc/accounts/auto')
    .set('Origin', 'https://other.example');
  expect(response.status).toBe(403);
  expect(f.bridge.context).not.toHaveBeenCalled();
  expect(f.store.ensureForHolderProjects).not.toHaveBeenCalled();
});

it('rejects non-LEAF users and missing sessions before querying RC data', async () => {
  const f = setup();
  f.isLeafUser.mockReturnValueOnce(false);
  expect((await request(f.app).get('/rc/accounts/RC-003/context?version=2')).status).toBe(401);
  f.getSessionId.mockReturnValueOnce(undefined);
  expect((await request(f.app).get('/rc/accounts/RC-003/context?version=2')).status).toBe(401);
  expect(f.bridge.context).not.toHaveBeenCalled();
  expect(f.store.getById).not.toHaveBeenCalled();
});

it('preserves denied membership and unavailable LEAF errors', async () => {
  const f = setup();
  f.foundation.verifyUserGroupAccess.mockRejectedValueOnce(
    new FoundationError('ACCESS_NO_GROUP_ACCESS'),
  );
  expect((await request(f.app).get('/rc/accounts/RC-003/context?version=2')).status).toBe(403);
  f.foundation.verifyUserGroupAccess.mockRejectedValueOnce(new Error('private detail'));
  const unavailable = await request(f.app).get('/rc/accounts/RC-003/context?version=2');
  expect(unavailable.status).toBe(503);
  expect(unavailable.body).toEqual({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
});
