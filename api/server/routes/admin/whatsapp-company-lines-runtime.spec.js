const express = require('express');
const request = require('supertest');

jest.mock('@librechat/data-schemas', () => ({
  SystemCapabilities: {
    ACCESS_ADMIN: 'access:admin',
    READ_USERS: 'read:users',
    MANAGE_USERS: 'manage:users',
  },
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability: () => (_req, _res, next) => next(),
}));
jest.mock('~/server/middleware', () => ({ requireJwtAuth: (_req, _res, next) => next() }));
jest.mock('~/server/services/leaf', () => ({}));

test('keeps the API bootable and returns unavailable when the runtime lacks company-line support', async () => {
  const app = express();
  app.use('/api/admin/whatsapp-company-lines', require('./whatsapp-company-lines'));

  const response = await request(app).get('/api/admin/whatsapp-company-lines/lines');

  expect(response.status).toBe(503);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_NOT_DEPLOYED',
    write_allowed: false,
  });
});
