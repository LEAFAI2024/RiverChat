import express from 'express';
import request from 'supertest';
import { FoundationError } from '../foundation/types';
import { createResidentLookupRouter } from './resident-http';

const readAt = '2026-10-08T01:00:00.000Z';
const house = 'ID: 123 | Unit: A-1 | Address: Test | Status: active | id_group: 764';
const member =
  'ID: 456 | id_house: 123 | Name: Resident | Phone: 0123456789 | Owner: 1 | Tenant: 0';

describe('community resident HTTP admission', () => {
  let allowed: boolean;
  let revokeAfterRead: boolean;
  let sourceCalls: number;
  let app: express.Express;
  beforeEach(() => {
    allowed = true;
    revokeAfterRead = false;
    sourceCalls = 0;
    app = express();
    app.use(
      '/residents',
      createResidentLookupRouter({
        requireAuth(req, res, next) {
          if (!req.get('x-test-user')) return void res.status(401).end();
          next();
        },
        async context(req) {
          return {
            tenantId: 'test-tenant',
            riverUserId: req.get('x-test-user')!,
            leafUserId: '1',
            sessionId: 'test-session',
          };
        },
        async authorize(_owner, groupId) {
          if (!allowed || groupId !== '764') throw new FoundationError('PERMISSION_DENIED');
        },
        createReader() {
          return async (name) => {
            sourceCalls++;
            if (revokeAfterRead && name === 'leaf_find_house_members') allowed = false;
            const tool = name === 'leaf_find_houses' ? 'find_houses' : 'find_house_members';
            return {
              sourceTool: tool,
              groupId: '764',
              sourceReadAt: readAt,
              completeness: 'bounded_source_response',
              content: [name === 'leaf_find_houses' ? house : member],
            };
          };
        },
        reportFailure() {},
      }),
    );
  });
  const get = (groupId = '764') => request(app).get(`/residents/groups/${groupId}?unitId=A-1`);

  test('does not call MCP before authentication or Visitor permission', async () => {
    const unauthenticated = await get();
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers['cache-control']).toBe('no-store');
    const unauthorized = await get('765').set('x-test-user', 'u');
    expect(unauthorized.status).toBe(403);
    expect(unauthorized.headers['cache-control']).toBe('no-store');
    expect(sourceCalls).toBe(0);
  });

  test('returns a bounded result for an exact unit', async () => {
    const response = await get().set('x-test-user', 'u');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      groupId: '764',
      unitId: 'A-1',
      houseId: '123',
      sourceLimit: 50,
      coverage: 'bounded_source_response',
      items: [{ memberId: '456', name: 'Resident', phone: '0123456789' }],
    });
    expect(sourceCalls).toBe(2);
  });

  test('rejects missing or unexpected query parameters', async () => {
    expect((await request(app).get('/residents/groups/764').set('x-test-user', 'u')).status).toBe(
      400,
    );
    expect((await get().query({ extra: 'value' }).set('x-test-user', 'u')).status).toBe(400);
    expect(sourceCalls).toBe(0);
  });

  test('fails before source read when Visitor access is denied', async () => {
    allowed = false;
    expect((await get().set('x-test-user', 'u')).status).toBe(403);
    expect(sourceCalls).toBe(0);
  });

  test('does not return resident data when Visitor access is revoked during source reads', async () => {
    revokeAfterRead = true;
    const response = await get().set('x-test-user', 'u');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ success: false, write_allowed: false });
    expect(response.body.items).toBeUndefined();
    expect(sourceCalls).toBe(2);
  });
});
