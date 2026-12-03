import express from 'express';
import request from 'supertest';
import { createOnboardingCompleteHandler } from './onboardingComplete';

const readProfile = jest.fn();
const hasJoinRequest = jest.fn();
const hasFounderReceipt = jest.fn();
const complete = jest.fn();
const app = express();
app.use(express.json());
app.use((req, _res, next) => { if (req.headers['x-user']) Object.assign(req, { user: { id: req.headers['x-user'] } }); next(); });
app.post('/', createOnboardingCompleteHandler({ readProfile, hasJoinRequest, hasFounderReceipt, complete, reportFailure: jest.fn() }));
const id = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const companyId = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { jest.resetAllMocks(); readProfile.mockResolvedValue({ name: 'Example', contactPhone: '12345' }); complete.mockResolvedValue(true); });
it('requires a signed-in user and a saved profile', async () => {
  await request(app).post('/').send({ mode: 'personal' }).expect(401);
  readProfile.mockResolvedValueOnce({ name: 'Example' });
  await request(app).post('/').set('x-user', id).send({ mode: 'personal' }).expect(409);
  expect(complete).not.toHaveBeenCalled();
  await request(app).post('/').set('x-user', id).send({ mode: 'personal' }).expect(200);
  expect(complete).toHaveBeenCalledWith(id, 'personal');
});
it('requires an existing request or founder receipt and rejects client-supplied roles', async () => {
  await request(app).post('/').set('x-user', id).send({ mode: 'company', companyId, role: 'ADMIN' }).expect(400);
  hasJoinRequest.mockResolvedValue(false);
  await request(app).post('/').set('x-user', id).send({ mode: 'company', companyId }).expect(409);
  expect(complete).not.toHaveBeenCalled();
  hasJoinRequest.mockResolvedValue(true);
  await request(app).post('/').set('x-user', id).send({ mode: 'company', companyId }).expect(200);
  expect(complete).toHaveBeenCalledWith(id, 'company');
});
it('checks a founder receipt against the current actor and selected company', async () => {
  const operationId = '22222222-2222-4222-8222-222222222222';
  hasJoinRequest.mockResolvedValue(false); hasFounderReceipt.mockResolvedValue(true);
  await request(app).post('/').set('x-user', id).send({ mode: 'company', companyId, operationId }).expect(200);
  expect(hasFounderReceipt).toHaveBeenCalledWith(id, companyId, operationId);
});
