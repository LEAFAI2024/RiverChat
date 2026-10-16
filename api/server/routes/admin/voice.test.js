const express = require('express');
const request = require('supertest');

const mockRequireJwtAuth = jest.fn((req, res, next) => {
  if (req.get('X-Test-Authenticated') !== 'yes') return res.status(401).end();
  return next();
});
const mockRequireCapability = jest.fn((capability) => (req, res, next) => {
  const held = (req.get('X-Test-Capability') || '').split(',');
  if (!held.includes(capability)) return res.status(403).json({ success: false });
  return next();
});
const mockVoiceAdminRouter = express.Router();
const mockVoiceHandlers = {
  getGlobal: jest.fn((_req, res) => res.json({ enabled: false })),
  putGlobal: jest.fn((_req, res) => res.json({ enabled: true })),
  testEngine: jest.fn((_req, res) => res.json({ connected: true })),
};
mockVoiceAdminRouter.get('/global', mockVoiceHandlers.getGlobal);
mockVoiceAdminRouter.put('/global', mockVoiceHandlers.putGlobal);
mockVoiceAdminRouter.post('/engine/test', mockVoiceHandlers.testEngine);

jest.mock('@librechat/data-schemas', () => ({
  SystemCapabilities: {
    ACCESS_ADMIN: 'access:admin',
    READ_CONFIGS: 'read:configs',
    MANAGE_CONFIGS: 'manage:configs',
  },
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability: mockRequireCapability,
}));
jest.mock('~/server/middleware', () => ({ requireJwtAuth: mockRequireJwtAuth }));
jest.mock('~/server/services/leaf', () => ({ voiceAdminRouter: mockVoiceAdminRouter }));

function createApp() {
  delete require.cache[require.resolve('./voice')];
  const app = express();
  app.use('/api/admin/voice', require('./voice'));
  return app;
}

beforeEach(() => jest.clearAllMocks());

it('requires admin access before any voice setting read or write and disables caching', async () => {
  const app = createApp();
  const unauthenticated = await request(app).get('/api/admin/voice/global').expect(401);
  const missingAdmin = await request(app)
    .get('/api/admin/voice/global')
    .set('X-Test-Authenticated', 'yes')
    .expect(403);
  const missingManage = await request(app)
    .put('/api/admin/voice/global')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin,read:configs')
    .expect(403);

  for (const response of [unauthenticated, missingAdmin, missingManage]) {
    expect(response.headers['cache-control']).toBe('no-store');
  }
  expect(mockVoiceHandlers.getGlobal).not.toHaveBeenCalled();
  expect(mockVoiceHandlers.putGlobal).not.toHaveBeenCalled();
  expect(mockRequireJwtAuth).toHaveBeenCalled();
  expect(mockRequireCapability).toHaveBeenCalledWith('access:admin');
  expect(mockRequireCapability).toHaveBeenCalledWith('read:configs');
  expect(mockRequireCapability).toHaveBeenCalledWith('manage:configs');
});

it('denies unsupported methods before reaching the settings router', async () => {
  const app = createApp();
  const result = await request(app)
    .post('/api/admin/voice/global')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin')
    .expect(405);
  expect(result.body).toEqual({
    success: false,
    error_code: 'METHOD_NOT_ALLOWED',
    write_allowed: false,
  });
  expect(result.headers['cache-control']).toBe('no-store');
  expect(mockVoiceHandlers.getGlobal).not.toHaveBeenCalled();
  expect(mockVoiceHandlers.putGlobal).not.toHaveBeenCalled();
  expect(mockVoiceHandlers.testEngine).not.toHaveBeenCalled();
});

it('routes reads and writes only with their respective configuration capability', async () => {
  const app = createApp();
  const read = await request(app)
    .get('/api/admin/voice/global')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin,read:configs')
    .expect(200);
  const denied = await request(app)
    .put('/api/admin/voice/global')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin,read:configs')
    .expect(403);
  const written = await request(app)
    .put('/api/admin/voice/global')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin,manage:configs')
    .expect(200);
  expect(read.body.enabled).toBe(false);
  expect(denied.body.success).toBe(false);
  expect(written.body.enabled).toBe(true);
  expect(mockVoiceHandlers.getGlobal).toHaveBeenCalledTimes(1);
  expect(mockVoiceHandlers.putGlobal).toHaveBeenCalledTimes(1);
});

it('requires manage capability for the Engine connection test', async () => {
  const app = createApp();
  await request(app)
    .post('/api/admin/voice/engine/test')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin,read:configs')
    .expect(403);
  const allowed = await request(app)
    .post('/api/admin/voice/engine/test')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin,manage:configs')
    .expect(200);
  expect(allowed.body.connected).toBe(true);
  expect(mockVoiceHandlers.testEngine).toHaveBeenCalledTimes(1);

  const trailingSlash = await request(app)
    .post('/api/admin/voice/engine/test/')
    .set('X-Test-Authenticated', 'yes')
    .set('X-Test-Capability', 'access:admin,manage:configs')
    .expect(200);
  expect(trailingSlash.body.connected).toBe(true);
  expect(mockVoiceHandlers.testEngine).toHaveBeenCalledTimes(2);
});
