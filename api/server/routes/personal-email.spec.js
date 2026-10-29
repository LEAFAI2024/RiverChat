const mockGetAppConfig = jest.fn();
const mockGuard = jest.fn((req, res, next) =>
  req.headers['x-test-owner'] === 'yes'
    ? next()
    : res.status(409).json({ error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' }),
);
const mockConnect = jest.fn((_req, res) => res.status(200).end());
const mockDisconnect = jest.fn((_req, res) => res.status(200).end());
const mockCreateHandlers = jest.fn(() => {
  const pass = (_req, _res, next) => next();
  return {
    noStore: pass,
    tenantContext: pass,
    checkAccess: pass,
    requireVerifiedOwnerBinding: mockGuard,
    connect: mockConnect,
    disconnect: mockDisconnect,
    listMailboxes: (_req, res) => res.status(200).json({ mailboxes: [] }),
    listMessages: (_req, res) => res.status(200).json({ messages: [] }),
    getMessage: (_req, res) => res.status(200).json({ html: '' }),
  };
});

test.each([
  ['get', '/mailboxes'],
  ['get', '/messages'],
  ['get', '/messages/1'],
])('blocks %s %s before a personal email operation', async (method, path) => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(require('./personal-email'));
  const response = await request(app)[method](path);
  expect(response.status).toBe(409);
  expect(response.body.error_code).toBe('PERSONAL_EMAIL_NOT_CONNECTED');
  expect(mockConnect).not.toHaveBeenCalled();
});

test('allows mailbox listing only after the owner guard succeeds', async () => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(require('./personal-email'));
  const response = await request(app).get('/mailboxes').set('x-test-owner', 'yes');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ mailboxes: [] });
});

test('does not expose user-managed credential disconnect', async () => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(require('./personal-email'));
  const response = await request(app).delete('/account');
  expect(response.status).toBe(404);
  expect(mockDisconnect).not.toHaveBeenCalled();
});

test('does not expose user-managed credential connection', async () => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(require('./personal-email'));
  expect((await request(app).post('/account')).status).toBe(404);
  expect(mockConnect).not.toHaveBeenCalled();
});

jest.mock('@librechat/api', () => ({
  createPersonalEmailHandlers: mockCreateHandlers,
  createAdminPersonalEmailHandler: jest.fn(() => (_req, res) => res.status(201).json({ success: true })),
  createAdminPersonalEmailRemoveHandler: jest.fn(() => (_req, res) => res.status(200).json({ success: true })),
  encryptCredential: jest.fn(),
  decryptCredential: jest.fn(),
}));
jest.mock('@librechat/data-schemas', () => ({ logger: { error: jest.fn() }, tenantStorage: {}, SystemCapabilities: { ACCESS_ADMIN: 'access', MANAGE_USERS: 'manage' } }));
jest.mock('~/server/middleware', () => ({ requireJwtAuth: (_req, _res, next) => next() }));
jest.mock('~/server/middleware/roles/capabilities', () => ({ requireCapability: () => (req, res, next) => req.headers['x-test-admin'] === 'yes' ? next() : res.status(403).end() }));
jest.mock('~/models', () => ({}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: mockGetAppConfig }));

test('does not permit a non-admin to assign an owner', async () => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(express.json(), require('./personal-email'));
  const response = await request(app).post('/admin/account').send({ appPassword: 'test-password' });
  expect(response.status).toBe(403);
  expect(response.text).not.toContain('test-password');
});

test('does not permit a non-admin to remove an owner', async () => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(express.json(), require('./personal-email'));
  expect((await request(app).post('/admin/account/remove').send({ ownerId: 'a', nextcloudUserId: 'b' })).status).toBe(403);
});

test('reads the Nextcloud email URL from the loaded interface configuration', async () => {
  mockGetAppConfig.mockResolvedValue({
    interfaceConfig: { nextcloud: { emailUrl: 'https://cloud.example.com/apps/mail' } },
  });
  jest.isolateModules(() => require('./personal-email'));
  const deps = mockCreateHandlers.mock.calls[0][0];
  await expect(deps.getEmailUrl()).resolves.toBe('https://cloud.example.com/apps/mail');
  expect(mockGetAppConfig).toHaveBeenCalledWith({ baseOnly: true });
});
