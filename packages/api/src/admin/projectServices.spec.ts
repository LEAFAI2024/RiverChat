import express from 'express';
import request from 'supertest';
import { createProjectServiceHandlers } from './projectServices';

const actor = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const access = {
  userId: actor,
  ownerUserId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
  isOwner: false,
  policyRevision: 1,
  assignments: [
    {
      tenantId: 'tenant',
      scopeType: 'project' as const,
      scopeId: 'project-a',
      active: true,
      revision: 1,
    },
  ],
};
const readAdministrationAccess = jest.fn(async () => access);
const services = {
  read: jest.fn(async () => ({ riverchat: true, browser: null })),
  set: jest.fn(async () => {}),
};
const scopeExists = jest.fn(async () => true);
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  if (req.headers['x-test-user']) Object.assign(req, { user: { id: req.headers['x-test-user'] } });
  next();
});
const handlers = createProjectServiceHandlers({
  readAdministrationAccess,
  tenantId: () => 'tenant',
  scopeExists,
  services,
  reportUnavailable: jest.fn(),
});
app.get('/:groupId', handlers.read);
app.put('/:groupId', handlers.update);
beforeEach(() => {
  jest.clearAllMocks();
});
it('allows only an active assignment for the exact project and binds the actor', async () => {
  await request(app).get('/project-a').expect(401);
  await request(app)
    .put('/project-b')
    .set('x-test-user', actor)
    .send({ service: 'browser', enabled: true })
    .expect(403);
  expect(services.set).not.toHaveBeenCalled();
  await request(app)
    .put('/project-a')
    .set('x-test-user', actor)
    .send({ service: 'browser', enabled: true })
    .expect(200);
  expect(services.set).toHaveBeenCalledWith({
    groupId: 'project-a',
    actorUserId: actor,
    service: 'browser',
    enabled: true,
    audit: {
      auditId: expect.any(String),
      policyRevision: 1,
      authority: 'project',
      assignmentRevision: 1,
    },
  });
});
it('rechecks authorization each time and rejects injected fields', async () => {
  readAdministrationAccess.mockResolvedValueOnce({ ...access, assignments: [] });
  await request(app).get('/project-a').set('x-test-user', actor).expect(403);
  await request(app)
    .put('/project-a')
    .set('x-test-user', actor)
    .send({ service: 'browser', enabled: true, tenantId: 'other' })
    .expect(400);
  expect(services.read).not.toHaveBeenCalled();
  expect(services.set).not.toHaveBeenCalled();
});
it('preserves the distinction between disabled and not configured', async () => {
  const result = await request(app).get('/project-a').set('x-test-user', actor).expect(200);
  expect(result.body.services).toEqual({ riverchat: true, browser: null });
});
