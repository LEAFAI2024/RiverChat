import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, runAsSystem, tenantStorage } from '@librechat/data-schemas';
import { createCalendarHandlers } from './handlers';

let server: MongoMemoryServer;
const user = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();
const event = {
  title: 'Inspection',
  start: '2026-11-09T01:00:00Z',
  end: '2026-11-09T02:00:00Z',
  timezone: 'Asia/Singapore',
  allDay: false,
};
const requestId = '0f359940-950e-48b1-a59c-00a0cb86e632';

function app(userId: string, tenantId = 'tenant-a') {
  const api = express();
  api.use(express.json());
  api.use((req, _res, next) => {
    Object.assign(req, { user: { id: userId } });
    tenantStorage.run({ userId, tenantId }, next);
  });
  const handlers = createCalendarHandlers(createMethods(mongoose), {
    getScope: () => ({ userId, tenantId }),
    runStorage: runAsSystem,
  });
  api.get('/events', handlers.list);
  api.post('/events', handlers.create);
  api.patch('/events/:id', handlers.update);
  api.delete('/events/:id', handlers.remove);
  return api;
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
}, 60000);
afterAll(async () => {
  await mongoose.disconnect();
  await server?.stop();
}, 60000);

it('creates, reads, updates and deletes only within the authenticated owner and tenant', async () => {
  const created = await request(app(user)).post('/events').send({ requestId, event }).expect(201);
  const eventId = created.body.id;
  await request(app(user)).post('/events').send({ requestId, event }).expect(200);
  await request(app(user))
    .post('/events')
    .send({ requestId, event: { ...event, title: 'Different' } })
    .expect(409);
  const query = { from: '2026-11-09T00:00:00Z', to: '2026-11-10T00:00:00Z' };
  expect(
    (await request(app(user)).get('/events').query(query).expect(200)).body.events,
  ).toHaveLength(1);
  expect(
    (await request(app(other)).get('/events').query(query).expect(200)).body.events,
  ).toHaveLength(0);
  expect(
    (await request(app(user, 'tenant-b')).get('/events').query(query).expect(200)).body.events,
  ).toHaveLength(0);
  await request(app(other)).patch(`/events/${eventId}`).send({ revision: 0, event }).expect(404);
  await request(app(user)).patch(`/events/${eventId}`).send({ revision: 0, event }).expect(200);
  await request(app(user)).delete(`/events/${eventId}`).send({ revision: 0 }).expect(409);
  await request(app(user)).delete(`/events/${eventId}`).send({ revision: 1 }).expect(200);
});

it('rejects invalid dates, unexpected fields and unbounded ranges', async () => {
  await request(app(user))
    .post('/events')
    .send({ requestId, event: { ...event, end: event.start } })
    .expect(400);
  await request(app(user))
    .post('/events')
    .send({ requestId, event: { ...event, userId: other } })
    .expect(400);
  await request(app(user))
    .get('/events')
    .query({ from: '2026-01-01T00:00:00Z', to: '2028-01-01T00:00:00Z' })
    .expect(400);
  const invalidCursor = await request(app(user))
    .get('/events')
    .query({
      from: '2026-11-09T00:00:00Z',
      to: '2026-11-10T00:00:00Z',
      cursorStart: '2026-11-09T01:00:00Z',
    })
    .expect(400);
  expect(invalidCursor.status).toBe(400);
});

it('rejects a scope that does not match the authenticated user', async () => {
  const api = express();
  api.use(express.json());
  api.use((req, _res, next) => {
    Object.assign(req, { user: { id: user } });
    tenantStorage.run({ userId: user, tenantId: 'tenant-a' }, next);
  });
  const handlers = createCalendarHandlers(createMethods(mongoose), {
    getScope: () => ({ userId: other, tenantId: 'tenant-a' }),
    runStorage: runAsSystem,
  });
  api.post('/events', handlers.create);
  const response = await request(api).post('/events').send({ requestId, event }).expect(403);
  expect(response.status).toBe(403);
});

it('requires authentication and does not expose storage failures', async () => {
  const api = express();
  api.use(express.json());
  const handlers = createCalendarHandlers(createMethods(mongoose), {
    getScope: () => ({ userId: user, tenantId: 'tenant-a' }),
    runStorage: async () => {
      throw new Error('private provider diagnostic');
    },
  });
  api.post('/events', handlers.create);
  await request(api).post('/events').send({ requestId, event }).expect(401);
  const authenticated = express();
  authenticated.use(express.json());
  authenticated.use((req, _res, next) => {
    Object.assign(req, { user: { id: user } });
    next();
  });
  authenticated.post('/events', handlers.create);
  const response = await request(authenticated)
    .post('/events')
    .send({ requestId, event })
    .expect(500);
  expect(response.body).toEqual({ error: 'CALENDAR_OPERATION_FAILED' });
});
