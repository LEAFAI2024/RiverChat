const express = require('express');
const request = require('supertest');

const workIdPushRouter = express.Router();
workIdPushRouter.post('/', (_req, res) => res.status(202).json({ accepted: true }));

afterEach(() => {
  delete process.env.LEAF_LOGIN_ENABLED;
  jest.resetModules();
  jest.dontMock('~/server/services/leaf');
});

test('mounts the PMS push receiver only when LEAF login runtime is enabled', async () => {
  process.env.LEAF_LOGIN_ENABLED = 'true';
  jest.doMock('~/server/services/leaf', () => ({ workIdPushRouter }));
  const app = express();
  app.use('/api/integrations/pms', require('./pms'));

  const response = await request(app)
    .post('/api/integrations/pms/work-ids')
    .send({ id_group: '764', new_task_list: [2032] });

  expect(response.status).toBe(202);
  expect(response.body).toEqual({ accepted: true });
});

test('does not load the LEAF runtime when the integration is disabled', async () => {
  const loadRuntime = jest.fn();
  jest.doMock('~/server/services/leaf', loadRuntime);
  const app = express();
  app.use('/api/integrations/pms', require('./pms'));

  const response = await request(app)
    .post('/api/integrations/pms/work-ids')
    .send({ id_group: '764', new_task_list: [2032] });

  expect(response.status).toBe(404);
  expect(loadRuntime).not.toHaveBeenCalled();
});
