import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import type { WhatsAppChat, WhatsAppPage } from 'librechat-data-provider';
import type { WhatsAppChatFilter, WhatsAppChatSort } from 'librechat-data-provider';
import type { WhatsAppMessage } from 'librechat-data-provider';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import type { WhatsAppHttpOptions } from './http';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

interface TimedChat {
  source: WhatsAppMessage;
  microsecond: number;
  kind: WhatsAppChatFilter;
}

integration(
  'WhatsApp chronological sort on real isolated PostgreSQL and synthetic-auth HTTP',
  () => {
    const pool = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 3,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
    });
    const store = new WhatsAppStore(pool);
    const tenantId = `whatsapp-chronological-${randomUUID()}`;
    const riverUserId = `synthetic-owner-${randomUUID()}`;
    const binding = (owner: WhatsAppOwner): WhatsAppBinding => ({
      ...owner,
      accountId: randomUUID(),
      label: 'Synthetic chronological test',
      storePath: join(tmpdir(), `leaf-chronological-unused-${randomUUID()}`),
      timeZone: 'Asia/Singapore',
    });
    const primary = binding({ tenantId, riverUserId });
    const sibling = binding(primary);
    const otherUser = binding({ tenantId, riverUserId: `synthetic-other-${randomUUID()}` });
    const otherTenant = binding({ tenantId: `${tenantId}-other`, riverUserId });
    const bindings = [primary, sibling, otherUser, otherTenant];
    const owned: WhatsAppBinding[] = [];
    const sourceDirectories: string[] = [];
    const reported: string[] = [];
    let verified = false;
    let app: express.Express;
    let simpleApp: express.Express;
    function timed(
      chatId: string,
      microsecond: number,
      kind: WhatsAppChatFilter,
      title = 'Needle synthetic',
    ): TimedChat {
      return {
        microsecond,
        kind,
        source: {
          id: 'source',
          chatId,
          timestamp: `2026-10-07T10:00:00.${String(microsecond).padStart(6, '0')}Z`,
          fromMe: false,
          text: 'Synthetic chronological fixture',
          chatTitle: title,
        },
      };
    }
    const groupTies = Array.from({ length: 121 }, (_, i) =>
      timed(
        `${120363000000 + i}@g.us`,
        123450,
        'group',
        i < 65 ? `Needle ${120 - i}` : `Other ${120 - i}`,
      ),
    );
    const microseconds = Array.from({ length: 60 }, (_, i) =>
      timed(`${60100000000 + 59 - i}@s.whatsapp.net`, 123400 + i, 'direct'),
    );
    const direct = [
      ...Array.from({ length: 61 }, (_, i) =>
        timed(`${60000000000 + i}@s.whatsapp.net`, 123449, 'direct'),
      ),
      ...Array.from({ length: 61 }, (_, i) => timed(`${90000000000 + i}@lid`, 123449, 'direct')),
    ];
    const latest = timed('120363999001@g.us', 123460, 'group', 'Aardvark latest outgoing');
    latest.source = {
      ...latest.source,
      id: 'a-outgoing-latest',
      fromMe: true,
      timestamp: '2026-10-07T18:00:00.123460+08:00',
    };
    const noTitle = timed('60100000100@s.whatsapp.net', 123399, 'direct');
    delete noTitle.source.chatTitle;
    const fixtures = [
      ...groupTies,
      ...microseconds,
      ...direct,
      latest,
      noTitle,
      ...[60100000200, 60100000201, 60100000202, 60100000203].map((id) =>
        timed(`${id}@s.whatsapp.net`, 123450, 'direct'),
      ),
    ];
    const capture = (account: WhatsAppBinding, messages: WhatsAppMessage[]) =>
      store.capture(account, account.accountId, { messages, removals: [], sourceCursor: 1 });
    const read = (
      sort: WhatsAppChatSort = 'newest',
      cursor?: string,
      kind: WhatsAppChatFilter = 'all',
      search?: string,
      account = primary,
    ) => store.chats(account, account.accountId, cursor, search, kind, sort);
    const ids = (page: WhatsAppPage<WhatsAppChat>) => page.items.map((item) => item.id);
    function expected(
      sort: WhatsAppChatSort,
      kind: WhatsAppChatFilter = 'all',
      search?: string,
    ): string[] {
      const selected = fixtures.filter(
        (fixture) =>
          (kind === 'all' || fixture.kind === kind) &&
          (search === undefined || fixture.source.chatTitle?.includes(search)),
      );
      selected.sort(
        (a, b) =>
          a.microsecond - b.microsecond ||
          Buffer.compare(Buffer.from(a.source.chatId), Buffer.from(b.source.chatId)),
      );
      if (sort === 'newest') selected.reverse();
      return selected.map((fixture) => fixture.source.chatId);
    }
    function requireCursor(page: WhatsAppPage<WhatsAppChat>): string {
      if (page.nextCursor === null) throw new Error('CHRONOLOGICAL_TEST_REQUIRES_CURSOR');
      return page.nextCursor;
    }
    async function collect(
      sort: WhatsAppChatSort,
      kind: WhatsAppChatFilter = 'all',
      search?: string,
    ): Promise<WhatsAppChat[]> {
      const items: WhatsAppChat[] = [];
      let cursor: string | undefined;
      for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
        const page = await read(sort, cursor, kind, search);
        expect(page.items.length).toBeLessThanOrEqual(50);
        items.push(...page.items);
        if (page.nextCursor === null) return items;
        cursor = page.nextCursor;
      }
      throw new Error('CHRONOLOGICAL_TEST_PAGINATION_DID_NOT_TERMINATE');
    }
    const route = (accountId = primary.accountId) => `/whatsapp/accounts/${accountId}/chats`;
    const http = (
      query: string,
      account = primary,
      accountId = account.accountId,
      instance = app,
    ) =>
      request(instance)
        .get(`${route(accountId)}?${query}`)
        .set('x-test-user', account.riverUserId)
        .set('x-test-tenant', account.tenantId);

    beforeAll(async () => {
      const check = await pool.query<{ database: string; role: string }>(
        'SELECT current_database() AS database,current_user AS role',
      );
      if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
        throw new Error('CHRONOLOGICAL_TEST_REQUIRES_ISOLATED_DATABASE');
      verified = true;
      await store.bootstrap();
      for (const account of bindings) {
        mkdirSync(account.storePath);
        sourceDirectories.push(account.storePath);
        const database = new DatabaseSync(join(account.storePath, 'wacli.db'));
        try {
          database.exec(`CREATE TABLE contacts(jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
            full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
        } finally {
          database.close();
        }
        owned.push(account);
        await store.ensureAccount(account);
        await store.claimSource(account, account.accountId, join(account.storePath, 'wacli.db'));
      }
      await capture(primary, [
        ...fixtures.map((fixture) => fixture.source).reverse(),
        {
          ...latest.source,
          id: 'z-historical',
          timestamp: '2001-01-01T00:00:00Z',
          fromMe: false,
          chatTitle: 'Zulu historical',
        },
        { ...timed('60100000300@s.whatsapp.net', 123999, 'all').source, id: 'removed' },
      ]);
      await store.capture(primary, primary.accountId, {
        messages: [],
        removals: [{ chatId: '60100000300@s.whatsapp.net', messageId: 'removed' }],
        sourceCursor: 2,
      });
      for (const account of [sibling, otherUser, otherTenant])
        await capture(account, [
          {
            ...groupTies[0].source,
            id: 'private',
            timestamp: '2000-01-01T00:00:00Z',
            chatTitle: 'Private scope',
          },
        ]);
      app = makeApp('extended');
      simpleApp = makeApp('simple');
    });
    function makeApp(
      queryParser: 'extended' | 'simple',
      preferredAccount?: WhatsAppHttpOptions['preferredAccount'],
      configured: WhatsAppBinding[] = bindings,
    ) {
      const instance = express();
      instance.set('query parser', queryParser);
      instance.use(
        '/whatsapp',
        createWhatsAppRouter({
          pool,
          bindings: JSON.stringify(configured),
          preferredAccount,
          publicOrigin: 'http://synthetic-chronological.invalid',
          requireAuth(req, res, next) {
            if (
              !bindings.some(
                (account) =>
                  account.tenantId === req.get('x-test-tenant') &&
                  account.riverUserId === req.get('x-test-user'),
              )
            ) {
              res.status(401).end();
              return;
            }
            next();
          },
          async context(req) {
            const tenant = req.get('x-test-tenant');
            const user = req.get('x-test-user');
            if (!tenant || !user) throw new FoundationError('SESSION_INVALID');
            return { tenantId: tenant, riverUserId: user };
          },
          async authorizeWrite() {
            throw new Error('CHRONOLOGICAL_GET_MUST_NOT_AUTHORIZE_WRITES');
          },
          reportFailure(code) {
            reported.push(code);
          },
        }),
      );
      return instance;
    }
    afterAll(async () => {
      try {
        if (verified)
          for (const account of owned) {
            const values = [account.tenantId, account.riverUserId, account.accountId];
            await pool.query(
              'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
              values,
            );
            const remaining = await pool.query<{ count: string }>(
              `SELECT count(*) AS count FROM (
          SELECT 1 FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
          UNION ALL SELECT 1 FROM leaf_whatsapp.chats WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
          UNION ALL SELECT 1 FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3) scoped`,
              values,
            );
            if (remaining.rows[0].count !== '0')
              throw new Error('CHRONOLOGICAL_TEST_SCOPED_ROWS_NOT_REMOVED');
          }
      } finally {
        await pool.end();
        for (const directory of sourceDirectories) rmSync(directory, { recursive: true });
      }
    });

    test.each(['newest', 'oldest'] as const)(
      '%s traverses all timestamps and ID ties across every page with exact microseconds',
      async (sort) => {
        const items = await collect(sort);
        expect(items.map((item) => item.id)).toEqual(expected(sort));
        expect(new Set(items.map((item) => item.id)).size).toBe(fixtures.length);
        expect(items.find((item) => item.id === latest.source.chatId)).toMatchObject({
          lastMessageAt: latest.source.timestamp,
          title: latest.source.chatTitle,
        });
        expect(items.some((item) => item.id === '60100000300@s.whatsapp.net')).toBe(false);
        const first = await read(sort);
        const cursor = JSON.parse(Buffer.from(requireCursor(first), 'base64url').toString()) as {
          at: string;
          id: string;
        };
        const last = first.items[first.items.length - 1];
        const fixture = fixtures.find((item) => item.source.chatId === last.id);
        if (!fixture) throw new Error('CHRONOLOGICAL_TEST_MISSING_EXACT_FIXTURE');
        expect(cursor.at).toBe(
          `2026-10-07T10:00:00.${String(fixture.microsecond).padStart(6, '0')}Z`,
        );
        expect(cursor.id).toBe(last.id);
      },
    );
    test.each(['group', 'direct'] as const)(
      'oldest applies %s and search before pagination',
      async (kind) => {
        const items = await collect('oldest', kind, 'Needle');
        expect(items.map((item) => item.id)).toEqual(expected('oldest', kind, 'Needle'));
        expect(items.length).toBeGreaterThan(50);
        const opposite = await collect('newest', kind, 'Needle');
        expect(opposite.map((item) => item.id)).toEqual(
          [...items].reverse().map((item) => item.id),
        );
      },
    );
    test('keeps newest and omitted sort identical with the historical cursor scope and continuation', async () => {
      const omitted = await store.chats(primary, primary.accountId);
      expect(await read('newest')).toEqual(omitted);
      const cursor = requireCursor(omitted);
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { scope: string };
      expect(decoded.scope).toBe(
        createHash('sha256')
          .update(JSON.stringify(['chats', tenantId, riverUserId, primary.accountId]))
          .digest('hex'),
      );
      expect(await read('newest', cursor)).toEqual(
        await store.chats(primary, primary.accountId, cursor),
      );
      expect((await http('').expect(200)).body).toEqual(
        (await http('sort=newest').expect(200)).body,
      );
    });
    test.each(['newest', 'oldest'] as const)(
      'rejects %s cursor reuse with the opposite sort, filter, search or owner/account',
      async (sort) => {
        const cursor = requireCursor(await read(sort, undefined, 'group', 'Needle'));
        const opposite = sort === 'newest' ? 'oldest' : 'newest';
        await expect(read(opposite, cursor, 'group', 'Needle')).rejects.toThrow(
          'WHATSAPP_CURSOR_INVALID',
        );
        for (const kind of ['all', 'direct'] as const)
          await expect(read(sort, cursor, kind, 'Needle')).rejects.toThrow(
            'WHATSAPP_CURSOR_INVALID',
          );
        await expect(read(sort, cursor, 'group', 'Other')).rejects.toThrow(
          'WHATSAPP_CURSOR_INVALID',
        );
        for (const account of [sibling, otherUser, otherTenant])
          await expect(read(sort, cursor, 'group', 'Needle', account)).rejects.toThrow(
            'WHATSAPP_CURSOR_INVALID',
          );
        expect(await read(sort, cursor, 'group', '  Needle  ')).toEqual(
          await read(sort, cursor, 'group', 'Needle'),
        );
        const response = await http(
          `sort=${opposite}&kind=group&search=Needle&cursor=${cursor}`,
        ).expect(400);
        expect(response.body).toEqual({
          success: false,
          error_code: 'WHATSAPP_CURSOR_INVALID',
          write_allowed: false,
        });
      },
    );
    test.each(['newest', 'oldest'] as const)(
      'HTTP paginates %s over the full filtered source, preserving ownership and no-store',
      async (sort) => {
        const collected: string[] = [];
        let cursor: string | undefined;
        for (let pageNumber = 0; pageNumber < 4; pageNumber++) {
          const response = await http(
            `sort=${sort}&kind=group&search=Needle${cursor ? `&cursor=${cursor}` : ''}`,
          ).expect(200);
          expect(response.headers['cache-control']).toBe('no-store');
          const page = response.body as WhatsAppPage<WhatsAppChat>;
          expect(page.items.length).toBeLessThanOrEqual(50);
          collected.push(...ids(page));
          if (page.nextCursor === null) break;
          cursor = page.nextCursor;
        }
        expect(collected).toEqual(expected(sort, 'group', 'Needle'));
        expect((await http(`sort=${sort}&search=Private`).expect(200)).body.items).toEqual([]);
        for (const account of [otherUser, otherTenant]) {
          const response = await http(`sort=${sort}`, account, primary.accountId).expect(404);
          expect(response.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
        }
        await request(app).get(`${route()}?sort=${sort}`).expect(401);
      },
    );
    test.each([
      'sort=',
      'sort=asc',
      'sort=NEWEST',
      'sort=null',
      'sort=oldest&sort=newest',
      'sort[]=oldest',
      'sort[key]=oldest',
      'sort[0]=oldest',
      'sort[__proto__]=oldest',
      'sort[constructor]=oldest',
      'sort[toString]=oldest',
      'sort%5Bkey%5D=oldest',
      'sort=oldest&sort[x]=newest',
      'sort=%00',
      "sort=oldest' OR 1=1 --",
    ])(
      'fails closed for malformed sort query %s with both Express query parsers',
      async (query) => {
        for (const instance of [app, simpleApp]) {
          const response = await http(query, primary, primary.accountId, instance).expect(400);
          expect(response.body).toEqual({
            success: false,
            error_code: 'WHATSAPP_CHAT_SORT_INVALID',
            write_allowed: false,
          });
          expect(response.body).not.toHaveProperty('items');
        }
        expect(reported).toContain('WHATSAPP_CHAT_SORT_INVALID');
      },
    );
    test('validates direct store sort inputs before any database access', async () => {
      const unreachable = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
      try {
        const validation = new WhatsAppStore(unreachable);
        for (const invalid of [null, '', 'asc', 'NEWEST', 1, ['oldest'], { sort: 'oldest' }]) {
          const unsafe: WhatsAppChatSort = JSON.parse(JSON.stringify(invalid));
          await expect(
            validation.chats(primary, primary.accountId, undefined, undefined, 'all', unsafe),
          ).rejects.toThrow('WHATSAPP_CHAT_SORT_INVALID');
        }
      } finally {
        await unreachable.end();
      }
    });
    const accountsHttp = (instance: express.Express) =>
      request(instance)
        .get('/whatsapp/accounts')
        .set('x-test-user', riverUserId)
        .set('x-test-tenant', tenantId);

    test('adds only the callback-provided owned preferred account after listing the actual scoped accounts', async () => {
      const seen: WhatsAppOwner[] = [];
      const instance = makeApp('simple', async (owner) => {
        seen.push(owner);
        return sibling.accountId;
      });
      const response = await accountsHttp(instance).expect(200);
      expect(seen).toEqual([{ tenantId, riverUserId }]);
      expect(response.body.preferredAccountId).toBe(sibling.accountId);
      expect(response.body.accounts.map((account: { id: string }) => account.id).sort()).toEqual(
        [primary.accountId, sibling.accountId].sort(),
      );
      expect(response.headers['cache-control']).toBe('no-store');
      expect(JSON.stringify(response.body)).not.toContain(otherUser.accountId);
      expect(JSON.stringify(response.body)).not.toContain(otherTenant.accountId);
      expect(JSON.stringify(response.body)).not.toContain(primary.storePath);
    });

    test('omits preference when the callback is absent or returns undefined, with no first-account inference', async () => {
      const absent = await accountsHttp(app).expect(200);
      const unspecified = await accountsHttp(makeApp('simple', async () => undefined)).expect(200);
      expect(unspecified.body).toEqual(absent.body);
      expect(absent.body).not.toHaveProperty('preferredAccountId');
      expect(absent.body.accounts).toHaveLength(2);
      const empty = await accountsHttp(makeApp('simple', async () => undefined, [])).expect(200);
      expect(empty.body.accounts).toEqual([]);
      expect(empty.body).not.toHaveProperty('preferredAccountId');
    });

    test('fails closed without leaking unconfigured, foreign-user, foreign-tenant or invalid callback IDs', async () => {
      for (const id of [
        randomUUID(),
        otherUser.accountId,
        otherTenant.accountId,
        '',
        'external-source-id',
      ]) {
        const response = await accountsHttp(makeApp('simple', async () => id)).expect(400);
        expect(response.body).toEqual({
          success: false,
          error_code: 'WHATSAPP_ACCOUNTS_INVALID',
          write_allowed: false,
        });
        expect(response.body).not.toHaveProperty('accounts');
        expect(response.body).not.toHaveProperty('preferredAccountId');
        if (id !== '') expect(JSON.stringify(response.body)).not.toContain(id);
      }
      const unlisted = await accountsHttp(
        makeApp('simple', async () => sibling.accountId, [primary]),
      ).expect(400);
      expect(unlisted.body.error_code).toBe('WHATSAPP_ACCOUNTS_INVALID');
      expect(JSON.stringify(unlisted.body)).not.toContain(sibling.accountId);
      const empty = await accountsHttp(makeApp('simple', async () => primary.accountId, [])).expect(
        400,
      );
      expect(empty.body.error_code).toBe('WHATSAPP_ACCOUNTS_INVALID');
      expect(JSON.stringify(empty.body)).not.toContain(primary.accountId);
      expect(reported).toContain('WHATSAPP_ACCOUNTS_INVALID');
    });

    test('does not return accounts or inferred preference when the preference callback fails', async () => {
      const response = await accountsHttp(
        makeApp('simple', async () => {
          throw new Error(`Synthetic preference failure: ${otherUser.accountId}`);
        }),
      ).expect(500);
      expect(response.body).toEqual({
        success: false,
        error_code: 'WHATSAPP_REQUEST_FAILED',
        write_allowed: false,
      });
      expect(JSON.stringify(response.body)).not.toContain(otherUser.accountId);
      expect(response.body).not.toHaveProperty('accounts');
    });

    test('oldest still selects the latest actual message after capture and exposes the remaining one after removal', async () => {
      const update: WhatsAppMessage = {
        ...noTitle.source,
        id: 'new-update',
        timestamp: '2026-10-07T10:00:00.123999Z',
        chatTitle: 'Newest source update',
      };
      await capture(primary, [update]);
      try {
        const oldest = await collect('oldest');
        expect(oldest[oldest.length - 1]).toMatchObject({
          id: noTitle.source.chatId,
          lastMessageAt: update.timestamp,
          title: update.chatTitle,
        });
        expect((await read('newest')).items[0].id).toBe(noTitle.source.chatId);
      } finally {
        await store.capture(primary, primary.accountId, {
          messages: [],
          removals: [{ chatId: update.chatId, messageId: update.id }],
          sourceCursor: 3,
        });
      }
      expect((await read('oldest')).items[0]).toMatchObject({
        id: noTitle.source.chatId,
        lastMessageAt: noTitle.source.timestamp,
      });
    });
  },
);
