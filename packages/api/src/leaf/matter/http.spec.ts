import { createHash } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createMatterReadRouter } from './http';
import { projectMatterCandidates } from './candidates';

const owner = { tenantId: 't', riverUserId: 'u', leafUserId: 'l', sessionId: 's' };
const scope = { type: 'personal' as const, id: 'u' };
const first = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';

it('projects and counts only AI matters whose source remains authorized', async () => {
  const source = {
    sourceInstance: 'pms',
    conversationId: 'c',
    messageId: 'm',
    revision: createHash('sha256').update('source').digest('hex'),
  };
  const app = express();
  app.use(
    createMatterReadRouter({
      requireAuth: (_req, _res, next) => next(),
      authorize: async () => {},
      resolve: async () => ({ owner, scope }),
      call: async () => ({ status: 200, body: { items: [], nextCursor: null, total: 0, open: 0 } }),
      projectCandidates: async () =>
        projectMatterCandidates(
          [
            {
              id: first,
              title: 'Allowed',
              status: 'open',
              version: 1,
              intentSummary: 'Follow up',
              source,
            },
            {
              id: second,
              title: 'Denied',
              status: 'open',
              version: 1,
              intentSummary: 'Private',
              source: { ...source, conversationId: 'denied' },
            },
          ],
          {
            tenantId: 't',
            actorId: 'u',
            sourceInstance: 'pms',
            authorizeSource: async (id) => (id === 'c' ? 'allowed' : 'denied'),
            getMatterSource: async () => ({
              tenantId: 't',
              user: 'u',
              conversationId: 'c',
              messageId: 'm',
              isCreatedByUser: true,
              text: 'source',
            }),
          },
        ),
    }),
  );
  const response = await request(app).get('/personal').expect(200);
  expect(response.body.total).toBe(1);
  expect(response.body.open).toBe(1);
  expect(response.body.items.map((item: { title: string }) => item.title)).toEqual(['Allowed']);
  expect(JSON.stringify(response.body)).not.toContain('Denied');
});
