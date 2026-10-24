import express from 'express';
import request from 'supertest';
import { createActionLogRouter } from './http';

const scope = { tenantId: 'tenant', userId: 'owner', authorizedProjectIds: ['764'] };
const context = jest.fn(async () => scope);
const read = jest.fn(async () => ({ items: [] }));
const app = () =>
  express().use(
    '/actions',
    createActionLogRouter({
      requireAuth: (_req, _res, next) => next(),
      context,
      read,
    }),
  );
beforeEach(() => jest.clearAllMocks());

it('uses only the verified owner and currently allowed Project scope', async () => {
  await request(app()).get('/actions?cursor=page').expect(200, { items: [] });
  expect(read).toHaveBeenCalledWith({ ...scope, cursor: 'page' });
});

it('rejects client-selected owner, tenant or Project overrides', async () => {
  await request(app()).get('/actions?userId=other').expect(400);
  expect(read).not.toHaveBeenCalled();
});

it('keeps session failure distinct and does not read any records', async () => {
  context.mockRejectedValueOnce(Object.assign(new Error('private'), { code: 'SESSION_INVALID' }));
  await request(app()).get('/actions').expect(401, { error_code: 'SESSION_INVALID' });
  expect(read).not.toHaveBeenCalled();
});

it('does not turn a database outage into an empty page or disclose its diagnostic', async () => {
  read.mockRejectedValueOnce(new Error('private database query and credential'));
  const response = await request(app()).get('/actions').expect(503);
  expect(response.body).toEqual({ error_code: 'ACTION_LOG_READ_FAILED' });
  expect(JSON.stringify(response.body)).not.toContain('private');
});
