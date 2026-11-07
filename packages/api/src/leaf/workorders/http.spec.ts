import { z } from 'zod';
import { Pool } from 'pg';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createServer } from 'node:http';
import {
  workOrderListResponseSchema,
  workOrderMutationResponseSchema,
  workOrderCategoriesResponseSchema,
  workOrderUsersResponseSchema,
} from 'librechat-data-provider';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { LeafConversationStore } from '../login/conversations';
import { LeafFoundation } from '../foundation/service';
import { FoundationError } from '../foundation/types';
import { LeafLoginBridge } from '../login/bridge';
import { LeafLoginClient } from '../login/client';
import { WorkOrderSearchService } from './search';
import { LeafDraftStore } from '../login/drafts';
import { createLeafRouter } from '../login/http';
import { LeafRemoteClient } from '../mcp/tools';
import { WorkOrderService } from './service';

describe('WorkOrders loopback HTTP with explicit external auth/DB/PMS unit fixtures', () => {
  const origin = 'https://fixture.example';
  const owner = {
    tenantId: 'fixture',
    riverUserId: 'native',
    leafUserId: '41',
    sessionId: 'fixture-session',
  };
  const orderFixture = {
    id_work_order: 1016,
    id_group: 764,
    title: 'Fixture inspection',
    status: 'pending',
    priority: 'normal',
    created_by_name: 'System',
    content: 'Inspect the fixture',
    entry_date: '2026-10-07 09:30:00',
    date: null,
    due_date: null,
    id_category: '0',
  };
  const listPage = JSON.stringify({
    items: [orderFixture],
    next_cursor: null,
    has_more: false,
    snapshot_at: '2026-10-16T00:00:00Z',
    total: 1,
  });
  const pool = new Pool({ connectionString: 'postgres://fixture:fixture@127.0.0.1:1/fixture' });
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      getUserAccess: async () => {
        throw new Error('unexpected source access call');
      },
    },
  });
  const bridge = new LeafLoginBridge({
    pool,
    foundation,
    tenantId: 'fixture',
    encryptionKey: Buffer.alloc(32),
    sessionTtlMs: 60000,
    loginClient: new LeafLoginClient({
      baseUrl: 'http://127.0.0.1:1/api/',
      getAppSecret: () => 'unit fixture',
    }),
    provisionUser: async () => {
      throw new Error('unexpected user document mutation');
    },
  });
  let server: Server;
  let base: string;
  let responseTexts: string[];
  let sent: string[];
  let deniesGroup = false;
  let searchError: string | undefined;

  beforeAll(async () => {
    const source = new LeafRemoteClient(
      'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools',
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => undefined,
      Object.assign(
        async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const request = z
            .object({ id: z.string(), params: z.object({ name: z.string() }) })
            .parse(JSON.parse(String(init?.body)));
          sent.push(request.params.name);
          const text = responseTexts.shift();
          if (text === undefined) throw new Error('unexpected external request');
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: request.id,
              result: { content: [{ type: 'text', text }] },
            }),
          );
        },
        { preconnect: fetch.preconnect },
      ),
    );
    const app = express();
    app.use(express.json(), cookieParser());
    app.use(
      '/api/auth/leaf',
      createLeafRouter({
        bridge,
        foundation,
        drafts: new LeafDraftStore(pool, foundation),
        conversations: new LeafConversationStore(pool, foundation),
        workOrders: new WorkOrderService(source, foundation, bridge),
        workOrderSearch: new WorkOrderSearchService(foundation, async () => {
          if (searchError) throw new FoundationError(searchError);
          return {
            rows: [
              {
                source: 'work_orders',
                id: orderFixture.id_work_order,
                groupId: '764',
                title: orderFixture.title,
                status: orderFixture.status,
                entryDate: '2026-10-07',
                sourceReadAt: '2026-10-26T12:00:00.000Z',
                assignees: [{ assignmentId: 9, userId: 41, name: 'Fixture user' }],
                sourceJson: JSON.stringify({ item: orderFixture }),
              },
            ],
            sourceCompleteness: 'not_established',
            syncStatus: {
              lastAttemptStatus: 'partial',
              lastAttemptAt: null,
              lastCompletedAt: null,
            },
          };
        }),
        ready: Promise.resolve(),
        loginReady: Promise.resolve(),
        publicOrigin: origin,
        secureCookies: true,
        loginLimiter: (_req, _res, next) => next(),
        checkBan: (_req, _res, next) => next(),
        requireAuth: (req, res, next) => {
          if (req.get('Authorization') !== 'Unit native') {
            res.sendStatus(401);
            return;
          }
          next();
        },
        getNativeUserId: () => 'native',
        issueNativeSession: async () => {
          throw new Error('unexpected login');
        },
        reportFailure: () => undefined,
      }),
    );
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/leaf/work-orders/764`;
  });

  beforeEach(() => {
    responseTexts = [];
    sent = [];
    deniesGroup = false;
    searchError = undefined;
    jest.spyOn(bridge, 'context').mockImplementation(async (nativeId, sessionId) => {
      if (nativeId !== owner.riverUserId || sessionId !== owner.sessionId)
        throw new FoundationError('SESSION_INVALID');
      return owner;
    });
    jest.spyOn(foundation, 'createScope').mockImplementation(async (_owner, input) => {
      if (deniesGroup || input.groupIds[0] !== '764')
        throw new FoundationError('GROUP_NOT_AUTHORIZED');
      return {
        scopeId: 'fixture',
        type: 'single',
        groupIds: ['764'],
        snapshotVersions: [{ groupId: '764', version: 'v1' }],
        expiresAt: new Date().toISOString(),
      };
    });
    jest.spyOn(bridge, 'refresh').mockResolvedValue({
      success: true,
      reason: 'high-risk',
      requestId: 'fixture',
      groups: [{ groupId: '764', success: true, version: 'v1' }],
    });
    jest.spyOn(foundation, 'listGroups').mockResolvedValue([
      {
        groupId: '764',
        name: 'Fixture',
        roles: [],
        state: 'FRESH',
        lastError: null,
        snapshot: {
          version: 'v1',
          capturedAt: new Date().toISOString(),
          payloadHash: 'fixture',
          payload: {
            user_id: 41,
            group_id: 764,
            packages: [
              {
                package_id: 1,
                package_code: 'PMS',
                package_name: 'PMS',
                roles: [{ id: 1, role_code: 'fixture', role_name: 'Fixture' }],
                modules: [],
              },
            ],
          },
        },
      },
    ]);
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await pool.end();
  });

  function call(
    path = '',
    method = 'GET',
    body?: object,
    extra?: { authorization?: string; cookie?: string; origin?: string },
  ) {
    return fetch(base + path, {
      method,
      headers: {
        Authorization: extra?.authorization ?? 'Unit native',
        Cookie: extra?.cookie ?? 'leaf_bridge=fixture-session',
        Origin: extra?.origin ?? origin,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  test('list and exact detail return verified source data; list response remains no-store', async () => {
    responseTexts = [listPage, JSON.stringify({ item: orderFixture })];
    const list = await call();
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    const listBody = workOrderListResponseSchema.parse(await list.json());
    expect(listBody.orders).toHaveLength(1);
    expect(listBody.completeness).toBe('source_limited');
    expect(listBody.sourceReadAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(listBody).toMatchObject({ total: 1, hasMore: false, nextCursor: null });
    const detail = await call('/1016');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      groupId: '764',
      completeness: 'full',
      order: { id: 1016, content: 'Inspect the fixture', entryDate: '2026-10-07 09:30:00' },
    });
    expect(sent).toEqual(['get_work_orders', 'get_work_orders']);
  });

  test('search route is not interpreted as an exact ID and preserves capture metadata', async () => {
    const response = await call('/search?query=INSPECT&limit=25&offset=0');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      completeness: 'captured_work_orders',
      groupId: '764',
      sourceCompleteness: 'not_established',
      orders: [{ kind: 'work_order', id: 1016 }],
      assignment: 'mine',
      page: { total: 1, hasMore: false },
    });
    expect(sent).toEqual([]);
  });

  test.each([
    'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    'INVALID_STORED_WORK_PAYLOAD',
    'STORED_WORK_REFERENCE_IDENTITY_MISMATCH',
    'INVALID_STORED_WORK',
  ])('reports stored data corruption as server failure: %s', async (code) => {
    searchError = code;
    const response = await call('/search?query=inspection');
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error_code: code, write_allowed: false });
  });

  test.each([
    'WORK_ORDER_SEARCH_ROW_INVALID',
    'WORK_ORDER_SEARCH_DETAIL_INVALID',
    'WORK_ORDER_SEARCH_ROW_MISMATCH',
    'WORK_ORDER_SEARCH_RESPONSE_INVALID',
  ])('maps safe source diagnosis to 502: %s', async (code) => {
    searchError = code;
    const response = await call('/search?query=inspection');
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error_code: code, write_allowed: false });
  });

  test('reports a changed search snapshot as a conflict', async () => {
    searchError = 'WORK_ORDER_SEARCH_SNAPSHOT_CHANGED';
    const response = await call('/search?query=inspection');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: searchError, write_allowed: false });
  });

  test('reports an oversized work snapshot as unavailable', async () => {
    searchError = 'WORK_SQL_SNAPSHOT_TOO_LARGE';
    const response = await call('/search?query=inspection');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: searchError, write_allowed: false });
  });

  test('search checks authentication, session, Group read access and strict parameters', async () => {
    expect(
      (await call('/search?query=fixture', 'GET', undefined, { authorization: '' })).status,
    ).toBe(401);
    expect((await call('/search?query=fixture', 'GET', undefined, { cookie: '' })).status).toBe(
      401,
    );
    deniesGroup = true;
    expect((await call('/search?query=fixture')).status).toBe(403);
    deniesGroup = false;
    for (const suffix of [
      '?query=x&limit=-1',
      '?query=x&limit=51',
      '?query=x&offset=1.5',
      '?query=x&query=y',
      '?query=x&groupId=765',
      '?query=x&assignment=team',
    ]) {
      expect((await call(`/search${suffix}`)).status).toBe(400);
    }
    expect(sent).toEqual([]);
  });

  test('the list route accepts and forwards a source cursor', async () => {
    responseTexts = [
      JSON.stringify({
        items: [orderFixture],
        next_cursor: 'next-page',
        has_more: true,
        snapshot_at: '2026-10-16T00:00:00Z',
        total: 2,
      }),
    ];
    const response = await call('?cursor=opaque-source-cursor');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      total: 2,
      hasMore: true,
      nextCursor: 'next-page',
    });
    expect(sent).toEqual(['get_work_orders']);
  });

  test('POST accepts observedAt write envelopes; PATCH is blocked when exact preflight data is invalid', async () => {
    responseTexts = ['{"success":true,"id_work_order":1165}', '{}'];
    const create = await call('', 'POST', { title: 'Fixture' });
    expect(create.status).toBe(200);
    expect(workOrderMutationResponseSchema.parse(await create.json()).workOrderId).toBe(1165);
    const patch = await call('/1016', 'PATCH', { status: 'completed' });
    expect(patch.status).toBe(502);
    expect(await patch.json()).toMatchObject({
      error_code: 'INVALID_WORK_RESPONSE',
      write_allowed: false,
    });
    expect(sent).toEqual(['create_work_order', 'get_work_orders']);
  });

  test('rejects wrong origin, missing native authentication and bridge session before PMS', async () => {
    expect(
      (await call('', 'POST', { title: 'Fixture' }, { origin: 'https://other.example' })).status,
    ).toBe(403);
    expect((await call('', 'GET', undefined, { authorization: '' })).status).toBe(401);
    const missing = await call('', 'GET', undefined, { cookie: '' });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({
      success: false,
      error_code: 'SESSION_INVALID',
      write_allowed: false,
    });
    expect(sent).toHaveLength(0);
  });

  test('denied group has HTTP 403, unsupported PATCH has HTTP 400', async () => {
    deniesGroup = true;
    expect((await call()).status).toBe(403);
    deniesGroup = false;
    const unsupported = await call('/1016', 'PATCH', { id_category: 7 });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({
      error_code: 'WORK_ORDER_UNSUPPORTED_FIELD',
      write_allowed: false,
    });
    expect(sent).toHaveLength(0);
  });

  test('uncertain write returns HTTP 502 with no retry and never fake success', async () => {
    responseTexts = ['Unverified upstream success wording'];
    const result = await call('', 'POST', { title: 'Fixture' });
    expect(result.status).toBe(502);
    expect(await result.json()).toEqual({
      success: false,
      error_code: 'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
      write_allowed: false,
      writeOutcome: 'unknown',
      retryAllowed: false,
      sourceMessage: 'The source response could not be verified.',
    });
    expect(sent).toEqual(['create_work_order']);
  });

  test('independent category and user paths precede exact ID route and validate shared contracts', async () => {
    responseTexts = [
      '[{"id_main_category":8,"id_group":0,"category_name":"Fixture","is_obsolete":0,"subcategories":[{"id_sub_category":98,"id_main_category":8,"id_group":0,"category_name":"Child","is_obsolete":0}]}]',
      '[{"id_user":42,"legalname":"Fixture candidate","email":"private@example.invalid","roles":[{"id_role":7,"role_name":"Fixture role"}]}]',
    ];
    const response = await call('/categories');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const result = workOrderCategoriesResponseSchema.parse(await response.json());
    expect(result.categories[0].subcategories[0].mainCategoryId).toBe(8);
    const usersResponse = await call('/users');
    expect(usersResponse.status).toBe(200);
    const users = workOrderUsersResponseSchema.parse(await usersResponse.json());
    expect(users.users[0].id).toBe(42);
    expect(users.users[0].email).toBe('private@example.invalid');
    expect(sent).toEqual(['get_main_category', 'get_users_by_group']);
  });

  test('assignee GET stops when exact WorkOrder detail is invalid', async () => {
    responseTexts = ['{}'];
    const response = await call('/1016/assignees');
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error_code: 'INVALID_WORK_RESPONSE',
      write_allowed: false,
    });
    expect(sent).toEqual(['get_work_orders']);
  });

  test('manual assignment PUT is blocked when exact WorkOrder detail is invalid', async () => {
    responseTexts = ['{}'];
    const response = await call('/1016/assignees', 'PUT', { user_ids: [42], mode: 'replace' });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error_code: 'INVALID_WORK_RESPONSE',
      write_allowed: false,
    });
    expect(sent).toEqual(['get_work_orders']);
  });

  test('assignment origin/session/group denial blocks PMS and unsupported clearing returns 400', async () => {
    expect(
      (
        await call(
          '/1016/assignees',
          'PUT',
          { user_ids: [42], mode: 'replace' },
          { origin: 'https://other.example' },
        )
      ).status,
    ).toBe(403);
    expect((await call('/1016/assignees', 'GET', undefined, { cookie: '' })).status).toBe(401);
    deniesGroup = true;
    expect((await call('/categories')).status).toBe(403);
    expect((await call('/users')).status).toBe(403);
    expect((await call('/1016/assignees')).status).toBe(403);
    expect((await call('/1016/assignees', 'PUT', { user_ids: [42], mode: 'replace' })).status).toBe(
      403,
    );
    deniesGroup = false;
    const response = await call('/1016/assignees', 'PUT', { user_ids: [], mode: 'replace' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error_code: 'WORK_ORDER_INVALID_INPUT',
      write_allowed: false,
    });
    expect(sent).toHaveLength(0);
  });
});
