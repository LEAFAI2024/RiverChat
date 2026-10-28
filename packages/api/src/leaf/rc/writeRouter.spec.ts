import express from 'express';
import request from 'supertest';
import { createRcAdminWriteRouter } from './writeRouter';

const context = { tenantId: 'tenant', actorUserId: 'admin' };
const account = { tenantId: 'tenant', id: 'RC-003', projectId: 'site', holderId: 'A', version: 2 };
const body = {
  projectId: 'site',
  fromUserId: 'A',
  toUserId: 'B',
  expectedVersion: 2,
  requestId: 'request',
  reason: 'handover',
};

function setup() {
  const deps = {
    resolveContext: jest.fn().mockResolvedValue(context),
    authorizeManage: jest.fn().mockResolvedValue(true),
    get: jest.fn().mockResolvedValue(account),
    findReceipt: jest.fn().mockResolvedValue(null),
    getRecipientLeafId: jest.fn().mockResolvedValue('leaf-B'),
    verifyRecipient: jest.fn().mockResolvedValue(true),
    write: jest.fn().mockResolvedValue({ ok: true, replayed: false, resultingVersion: 3 }),
  };
  const app = express();
  app.use(express.json());
  app.use('/admin/rc', createRcAdminWriteRouter(deps));
  return { app, deps };
}

it('creates an unassigned account for an authorized manager', async () => {
  const f = setup();
  f.deps.write.mockResolvedValueOnce({ ok: true, replayed: false, resultingVersion: 0 });
  const response = await request(f.app).post('/admin/rc').send({
    accountId: 'RC-003',
    projectId: 'site',
    toUserId: null,
    requestId: 'request',
    reason: 'new role',
  });
  expect(response.status).toBe(201);
  expect(f.deps.verifyRecipient).not.toHaveBeenCalled();
  expect(f.deps.write).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: 'tenant',
      actorId: 'admin',
      operation: 'create',
      expectedVersion: null,
      toLeafUserId: null,
    }),
  );
});

it('uses the trusted tenant and checks recipient LEAF access before assignment', async () => {
  const f = setup();
  const response = await request(f.app).post('/admin/rc/RC-003/assignment').send(body);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ ok: true, replayed: false, resultingVersion: 3 });
  expect(f.deps.verifyRecipient).toHaveBeenCalledWith('tenant', 'B', 'leaf-B', 'site');
  expect(f.deps.write).toHaveBeenCalledWith({
    ...body,
    operation: 'assign',
    accountId: 'RC-003',
    tenantId: 'tenant',
    actorId: 'admin',
    toLeafUserId: 'leaf-B',
  });
});

it('checks management permission before returning a historical receipt', async () => {
  const f = setup();
  f.deps.authorizeManage.mockResolvedValueOnce(false);
  expect((await request(f.app).post('/admin/rc/RC-003/assignment').send(body)).status).toBe(403);
  expect(f.deps.findReceipt).not.toHaveBeenCalled();
  f.deps.findReceipt.mockResolvedValueOnce({ ok: true, replayed: true, resultingVersion: 3 });
  const response = await request(f.app).post('/admin/rc/RC-003/assignment').send(body);
  expect(response.body).toEqual({ ok: true, replayed: true, resultingVersion: 3 });
  expect(f.deps.write).not.toHaveBeenCalled();
  expect(f.deps.verifyRecipient).not.toHaveBeenCalled();
});

it('allows an authorized administrator to be assigned only after recipient verification', async () => {
  const f = setup();
  const response = await request(f.app)
    .post('/admin/rc/RC-003/assignment')
    .send({ ...body, toUserId: 'admin' });
  expect(response.status).toBe(200);
  expect(f.deps.verifyRecipient).toHaveBeenCalledWith('tenant', 'admin', 'leaf-B', 'site');
  f.deps.verifyRecipient.mockResolvedValueOnce(false);
  expect(
    (
      await request(f.app)
        .post('/admin/rc/RC-003/assignment')
        .send({ ...body, toUserId: 'admin' })
    ).status,
  ).toBe(403);
});

it('rejects tenant spoofing, revoked recipient and stale assignment', async () => {
  const f = setup();
  expect(
    (
      await request(f.app)
        .post('/admin/rc/RC-003/assignment')
        .send({ ...body, tenantId: 'other' })
    ).status,
  ).toBe(400);
  f.deps.verifyRecipient.mockResolvedValueOnce(false);
  expect((await request(f.app).post('/admin/rc/RC-003/assignment').send(body)).status).toBe(403);
  f.deps.get.mockResolvedValueOnce({ ...account, tenantId: 'other' });
  expect((await request(f.app).post('/admin/rc/RC-003/assignment').send(body)).status).toBe(409);
  expect(f.deps.write).not.toHaveBeenCalled();
});

it('does not expose underlying failures and rechecks admin rights before writing', async () => {
  const f = setup();
  f.deps.authorizeManage.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await request(f.app).post('/admin/rc/RC-003/assignment').send(body)).status).toBe(403);
  expect(f.deps.write).not.toHaveBeenCalled();
  f.deps.get.mockRejectedValueOnce(new Error('private DB details'));
  const response = await request(f.app).post('/admin/rc/RC-003/assignment').send(body);
  expect(response.status).toBe(503);
  expect(response.body).toEqual({ ok: false, error: 'RC_WRITE_UNAVAILABLE' });
});
