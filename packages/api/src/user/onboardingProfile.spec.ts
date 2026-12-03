import express from 'express';
import request from 'supertest';
import { createOnboardingProfileHandler } from './onboardingProfile';

const save = jest.fn();
const app = express();
app.use(express.json());
app.use((req, _res, next) => { if (req.headers['x-user']) Object.assign(req, { user: { id: req.headers['x-user'] } }); next(); });
app.patch('/profile', createOnboardingProfileHandler({ save, reportFailure: jest.fn() }));
beforeEach(() => jest.resetAllMocks());
it('saves only the authenticated user profile and does not accept role or identity claims', async () => {
  const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  await request(app).patch('/profile').send({ name: 'User', phone: '0123456789' }).expect(401);
  await request(app).patch('/profile').set('x-user', userId).send({ name: 'User', phone: '0123456789', role: 'ADMIN' }).expect(400);
  expect(save).not.toHaveBeenCalled();
  save.mockResolvedValue({ name: 'User', contactPhone: '0123456789' });
  await request(app).patch('/profile').set('x-user', userId).send({ name: 'User', phone: '0123456789' }).expect(200);
  expect(save).toHaveBeenCalledWith(userId, { name: 'User', contactPhone: '0123456789' });
});
it('does not claim success when persistence does not match', async () => {
  save.mockResolvedValue({ name: 'Other', contactPhone: '0123456789' });
  await request(app).patch('/profile').set('x-user', 'aaaaaaaaaaaaaaaaaaaaaaaa').send({ name: 'User', phone: '0123456789' }).expect(503);
});
