const express = require('express');
const request = require('supertest');
const { readFailureTrace } = require('../readFailureTrace');

test('records a failed user request without sensitive inputs and preserves its response', async () => {
  const logger = { warn: jest.fn() };
  const app = express();
  app.get('/api/user', readFailureTrace('/api/user', logger), (_req, res) => res.status(503).json({ ok: false }));
  const res = await request(app).get('/api/user?private=do-not-log').set('Authorization', 'Bearer do-not-log');
  expect(res.status).toBe(503);
  expect(res.body).toEqual({ ok: false });
  expect(res.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
  expect(logger.warn).toHaveBeenCalledWith(`[access-read] request failed method=GET path=/api/user status=503 failure_kind=http_5xx request_id=${res.headers['x-request-id']}`);
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('do-not-log');
});

test('does not log successful responses', async () => {
  const logger = { warn: jest.fn() };
  const app = express();
  app.get('/api/user', readFailureTrace('/api/user', logger), (_req, res) => res.sendStatus(200));
  const res = await request(app).get('/api/user');
  expect(res.status).toBe(200);
  expect(res.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
  expect(logger.warn).not.toHaveBeenCalled();
});
