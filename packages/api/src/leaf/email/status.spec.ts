import express from 'express';
import request from 'supertest';
import type { RequestHandler } from 'express';
import { createPrivateEmailStatusRouter, privateEmailStatusNoStore } from './status';

it.each([true, false])(
  'reports configured=%s without exposing deployment details',
  async (configured) => {
    const app = express();
    const requireAuth: RequestHandler = (req, res, next) => {
      if (req.header('x-test-auth') === 'allowed') next();
      else res.sendStatus(401);
    };
    app.use('/status', createPrivateEmailStatusRouter({ requireAuth, configured }));

    const unauthenticated = await request(app).get('/status').expect(401);
    expect(unauthenticated.headers['cache-control']).toBe('no-store');
    const response = await request(app).get('/status').set('x-test-auth', 'allowed').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ configured });
    expect(JSON.stringify(response.body)).not.toMatch(/url|key|secret|credential/i);
  },
);

it.each([401, 403, 503])(
  'keeps no-store on outer authentication/authorization failures (%i)',
  async (status) => {
    const app = express();
    app.use('/status', privateEmailStatusNoStore, (_req, res) => {
      res.sendStatus(status);
    });

    const response = await request(app).get('/status').expect(status);
    expect(response.headers['cache-control']).toBe('no-store');
  },
);
