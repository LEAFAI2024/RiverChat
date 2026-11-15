import express from 'express';
import request from 'supertest';
import { createPrivateEmailReviewModeRouter } from './reviewModeHttp';

const id = '0123456789abcdef01234567';
const actor = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'session',
  surface: 'human' as const,
  projectId: null,
};

it('requires authentication and CSRF, uses the verified owner, and returns the stored choice', async () => {
  let mode: 'risk_policy' | 'manual_review' = 'risk_policy';
  const read = jest.fn(async () => mode);
  const write = jest.fn(async (_owner, _id, choice: typeof mode) => {
    mode = choice;
    return true;
  });
  const app = express();
  app.use(
    createPrivateEmailReviewModeRouter({
      requireAuth: (req, res, next) => {
        if (req.header('auth') === 'yes') return next();
        res.sendStatus(401);
      },
      requireCsrf: (req, res, next) => {
        if (req.header('csrf') === 'yes') return next();
        res.sendStatus(403);
      },
      authorize: async () => {},
      resolveActor: async () => actor,
      read,
      write,
    }),
  );
  await request(app).get(`/${id}/review-mode`).expect(401);
  await request(app)
    .patch(`/${id}/review-mode`)
    .set('auth', 'yes')
    .send({ mode: 'manual_review' })
    .expect(403);
  await request(app)
    .patch(`/${id}/review-mode`)
    .set('auth', 'yes')
    .set('csrf', 'yes')
    .send({ mode: 'anything' })
    .expect(400);
  expect(write).not.toHaveBeenCalled();
  const result = await request(app)
    .patch(`/${id}/review-mode`)
    .set('auth', 'yes')
    .set('csrf', 'yes')
    .send({ mode: 'manual_review' })
    .expect(200);
  expect(result.body).toEqual({ mode: 'manual_review' });
  expect(result.headers['cache-control']).toBe('no-store');
  expect(write).toHaveBeenCalledWith({ tenantId: 'tenant', userId: 'owner' }, id, 'manual_review');
  await request(app)
    .get(`/${id}/review-mode`)
    .set('auth', 'yes')
    .expect(200, { mode: 'manual_review' });
});

it('does not expose or modify another mailbox and sanitizes repository failures', async () => {
  const app = express();
  const read = jest.fn().mockResolvedValue(null);
  app.use(
    createPrivateEmailReviewModeRouter({
      requireAuth: (_req, _res, next) => next(),
      requireCsrf: (_req, _res, next) => next(),
      authorize: async () => {},
      resolveActor: async () => actor,
      read,
      write: async () => false,
    }),
  );
  await request(app).get(`/${id}/review-mode`).expect(404);
  await request(app).patch(`/${id}/review-mode`).send({ mode: 'manual_review' }).expect(404);
  read.mockRejectedValue(new Error('private diagnostic'));
  const result = await request(app).get(`/${id}/review-mode`).expect(503);
  expect(result.text).not.toContain('private diagnostic');
});
