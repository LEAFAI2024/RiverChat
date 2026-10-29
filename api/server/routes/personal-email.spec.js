const mockGetAppConfig = jest.fn();
const mockGuard = jest.fn((_req, res) =>
  res.status(503).json({ error_code: 'PERSONAL_EMAIL_OWNER_BINDING_UNAVAILABLE' }),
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
    listMailboxes: pass,
    listMessages: pass,
    getMessage: pass,
  };
});

test.each([
  ['post', '/account'],
  ['get', '/mailboxes'],
  ['get', '/messages'],
  ['get', '/messages/1'],
])('blocks %s %s before a personal email operation', async (method, path) => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(require('./personal-email'));
  const response = await request(app)[method](path);
  expect(response.status).toBe(503);
  expect(response.body.error_code).toBe('PERSONAL_EMAIL_OWNER_BINDING_UNAVAILABLE');
  expect(mockConnect).not.toHaveBeenCalled();
});

test('permits disconnect while owner binding is unavailable', async () => {
  const express = require('express');
  const request = require('supertest');
  const app = express();
  app.use(require('./personal-email'));
  const response = await request(app).delete('/account');
  expect(response.status).toBe(200);
  expect(mockDisconnect).toHaveBeenCalled();
});

jest.mock('@librechat/api', () => ({
  createPersonalEmailHandlers: mockCreateHandlers,
  encryptCredential: jest.fn(),
  decryptCredential: jest.fn(),
}));
jest.mock('@librechat/data-schemas', () => ({ logger: { error: jest.fn() }, tenantStorage: {} }));
jest.mock('~/server/middleware', () => ({ requireJwtAuth: (_req, _res, next) => next() }));
jest.mock('~/models', () => ({}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: mockGetAppConfig }));

test('reads the Nextcloud email URL from the loaded interface configuration', async () => {
  mockGetAppConfig.mockResolvedValue({
    interfaceConfig: { nextcloud: { emailUrl: 'https://cloud.example.com/apps/mail' } },
  });
  jest.isolateModules(() => require('./personal-email'));
  const deps = mockCreateHandlers.mock.calls[0][0];
  await expect(deps.getEmailUrl()).resolves.toBe('https://cloud.example.com/apps/mail');
  expect(mockGetAppConfig).toHaveBeenCalledWith({ baseOnly: true });
});
