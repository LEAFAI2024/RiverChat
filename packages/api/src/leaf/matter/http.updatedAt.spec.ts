import express from 'express';
import request from 'supertest';
import { createMatterReadRouter } from './http';

it('preserves persisted source and last-updated timestamps in list responses', async () => {
  const sourceOccurredAt = '2026-11-25T00:00:00Z';
  const updatedAt = '2026-12-04T09:10:00.000Z';
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({
        owner: { tenantId: 't', riverUserId: 'u', leafUserId: 'l', sessionId: 's' },
        scope: { type: 'personal', id: 'u' },
      }),
      call: async () => ({
        status: 200,
        body: {
          items: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              title: 'Matter',
              status: 'open',
              version: 1,
              sourceOccurredAt,
              updatedAt,
            },
          ],
          nextCursor: null,
          total: 1,
          open: 1,
        },
      }),
    }),
  );

  const response = await request(app).get('/personal').expect(200);

  expect(response.body.items[0]).toMatchObject({ sourceOccurredAt, updatedAt });
});
