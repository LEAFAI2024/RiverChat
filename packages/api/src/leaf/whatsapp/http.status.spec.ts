import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';

describe('WhatsApp HTTP source ownership errors', () => {
  afterEach(() => jest.restoreAllMocks());

  test('runs the User Role feature gate before reading WhatsApp accounts', async () => {
    const context = jest.fn();
    const featureChecks: Array<[string, string]> = [];
    const app = express();
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool: {} as Pool,
        bindings: '[]',
        publicOrigin: 'http://localhost:33090',
        requireAuth(_req, _res, next) {
          next();
        },
        authorizeFeature(req, res, _next) {
          featureChecks.push([req.method, req.path]);
          res.status(403).json({
            success: false,
            error_code: 'LEAF_FEATURE_DENIED',
            code: 'LEAF_FEATURE_DENIED',
            write_allowed: false,
          });
        },
        async context() {
          context();
          return { tenantId: 'tenant', riverUserId: 'user' };
        },
        async authorizeWrite() {},
        reportFailure() {},
      }),
    );

    const response = await request(app).get('/whatsapp/accounts').expect(403);

    expect(response.body.error_code).toBe('LEAF_FEATURE_DENIED');
    expect(featureChecks).toEqual([['GET', '/accounts']]);
    expect(context).not.toHaveBeenCalled();
  });

  test('resolves a private registered account for its holder instead of the enrollment sentinel owner', async () => {
    const accountId = randomUUID();
    const lineId = randomUUID();
    const holder = 'private-holder';
    const storedBinding: WhatsAppBinding = {
      tenantId: 'tenant-private',
      riverUserId: `company-line:${lineId}`,
      accountId,
      label: 'Private line',
      storePath: 'C:/private-test-source',
      timeZone: 'Asia/Singapore',
    };
    const holderBinding: WhatsAppBinding = {
      ...storedBinding,
      riverUserId: holder,
      privateLine: true,
    };
    const resolveBinding = jest.fn(async (owner: { tenantId: string; riverUserId: string }) => {
      if (owner.tenantId !== storedBinding.tenantId || owner.riverUserId !== holder)
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return holderBinding;
    });
    const readChats = jest.spyOn(WhatsAppStore.prototype, 'chats').mockResolvedValue({
      items: [
        {
          id: 'private-chat@s.whatsapp.net',
          title: 'Private conversation',
          lastMessageAt: '2026-11-02T00:00:00.000Z',
          mode: 'off',
        },
      ],
      nextCursor: null,
    });
    jest.spyOn(WhatsAppStore.prototype, 'bootstrap').mockResolvedValue();
    jest.spyOn(WhatsAppStore.prototype, 'ensureAccount').mockResolvedValue();
    const app = express()
      .use(express.json())
      .use(
        '/whatsapp',
        createWhatsAppRouter({
          pool: {} as Pool,
          bindings: JSON.stringify([storedBinding]),
          resolveBindings: async () => [storedBinding],
          resolveBinding,
          publicOrigin: 'http://localhost:33090',
          requireAuth(_req, _res, next) {
            next();
          },
          async context(req) {
            return {
              tenantId: storedBinding.tenantId,
              riverUserId: req.get('x-test-user') ?? '',
            };
          },
          async authorizeWrite() {},
          reportFailure() {},
        }),
      );

    const allowed = await request(app)
      .get(`/whatsapp/accounts/${accountId}/chats`)
      .set('x-test-user', holder)
      .expect(200);
    expect(allowed.body.items).toEqual([
      expect.objectContaining({ id: 'private-chat@s.whatsapp.net' }),
    ]);
    expect(resolveBinding).toHaveBeenCalledWith(
      { tenantId: storedBinding.tenantId, riverUserId: holder },
      accountId,
      undefined,
    );

    await request(app)
      .get(`/whatsapp/accounts/${accountId}/chats`)
      .set('x-test-user', 'other-user')
      .expect(404);
    expect(readChats).toHaveBeenCalledTimes(1);

    const preferenceClient = { query: jest.fn() } as unknown as PoolClient;
    const writePreferences = jest
      .spyOn(WhatsAppStore.prototype, 'preferences')
      .mockImplementation(async (_owner, _accountId, chatId, _input, authorize) => {
        await authorize?.(preferenceClient);
        return {
          chatId,
          pinned: false,
          dailySummaryEnabled: false,
          readPosition: null,
          unreadCount: null,
          unreadScope: 'captured_history',
        };
      });
    await request(app)
      .patch(`/whatsapp/accounts/${accountId}/chats/private-chat@s.whatsapp.net/preferences`)
      .set('x-test-user', holder)
      .set('origin', 'http://localhost:33090')
      .send({ pinned: true })
      .expect(200);
    expect(writePreferences).toHaveBeenCalledTimes(1);
    expect(resolveBinding).toHaveBeenLastCalledWith(
      { tenantId: storedBinding.tenantId, riverUserId: holder },
      accountId,
      preferenceClient,
    );
  });

  test.each([
    ['WHATSAPP_SOURCE_UNCLAIMED', 409],
    ['WHATSAPP_BINDING_CONFLICT', 409],
  ])('returns a safe conflict response for %s', async (code, status) => {
    const reported: string[] = [];
    const app = express();
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool: {} as Pool,
        bindings: '[]',
        publicOrigin: 'http://localhost:33090',
        requireAuth(_req, _res, next) {
          next();
        },
        async context() {
          throw new FoundationError(code);
        },
        async authorizeWrite() {},
        reportFailure(value) {
          reported.push(value);
        },
      }),
    );

    const response = await request(app).get('/whatsapp/accounts').expect(status);
    expect(response.body).toEqual({
      success: false,
      error_code: code,
      write_allowed: false,
    });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(reported).toEqual([code]);
  });

  test('does not expose unexpected error details', async () => {
    const app = express();
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool: {} as Pool,
        bindings: '[]',
        publicOrigin: 'http://localhost:33090',
        requireAuth(_req, _res, next) {
          next();
        },
        async context() {
          throw new Error('private source path');
        },
        async authorizeWrite() {},
        reportFailure() {},
      }),
    );

    const response = await request(app).get('/whatsapp/accounts').expect(500);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_REQUEST_FAILED',
      write_allowed: false,
    });
    expect(JSON.stringify(response.body)).not.toContain('private source path');
  });
});

describe('WhatsApp source-batch failure diagnostics', () => {
  afterEach(() => jest.restoreAllMocks());

  test('reports a safe schema field while keeping source values out of the response and log', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-invalid-source-'));
    const source = new DatabaseSync(join(directory, 'wacli.db'));
    source.exec(`CREATE TABLE messages (
      rowid INTEGER PRIMARY KEY, chat_jid TEXT, msg_id TEXT, chat_name TEXT,
      sender_jid TEXT, ts INTEGER, from_me INTEGER, text TEXT, media_type TEXT,
      media_caption TEXT, filename TEXT, mime_type TEXT, deleted_at INTEGER, display_text TEXT);
      CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT);`);
    const privateSenderId = 'private-sender-id@unsupported.example';
    const privateMessageText = 'private message body';
    source
      .prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        1,
        '12025550123@s.whatsapp.net',
        'private-message-id',
        'Private chat name',
        privateSenderId,
        1791252000,
        0,
        privateMessageText,
        null,
        null,
        null,
        null,
        null,
        null,
      );
    source.close();

    const binding: WhatsAppBinding = {
      tenantId: 'diagnostic-tenant',
      riverUserId: 'diagnostic-owner',
      accountId: randomUUID(),
      label: 'Archive',
      storePath: directory,
      timeZone: 'UTC',
    };
    const connection = {
      query: jest.fn(async (sql: string) => ({
        rows: [sql.includes('pg_try_advisory_lock') ? { locked: true } : { unlocked: true }],
        rowCount: 1,
      })),
      release: jest.fn(),
    };
    const pool = {
      connect: jest.fn(async () => connection),
    } as unknown as Pool;
    jest.spyOn(WhatsAppStore.prototype, 'bootstrap').mockResolvedValue();
    jest
      .spyOn(WhatsAppStore.prototype, 'ensureAccount')
      .mockImplementation(async () => undefined as never);
    jest.spyOn(WhatsAppStore.prototype, 'claimSource').mockResolvedValue();

    const reports: Array<{ code: string; diagnostic?: unknown }> = [];
    const app = express();
    app.use(express.json());
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool,
        bindings: JSON.stringify([binding]),
        publicOrigin: 'http://localhost:33090',
        requireAuth(_req, _res, next) {
          next();
        },
        async context() {
          return {
            tenantId: binding.tenantId,
            riverUserId: binding.riverUserId,
          };
        },
        async authorizeWrite() {},
        reportFailure(code, diagnostic) {
          reports.push({
            code,
            ...(diagnostic === undefined ? {} : { diagnostic }),
          });
        },
      }),
    );

    try {
      const response = await request(app)
        .post(`/whatsapp/accounts/${binding.accountId}/sync`)
        .set('origin', 'http://localhost:33090')
        .send({})
        .expect(400);

      expect(response.body).toEqual({
        success: false,
        error_code: 'WHATSAPP_INVALID_SOURCE_BATCH',
        write_allowed: false,
      });
      expect(reports).toEqual([
        {
          code: 'WHATSAPP_INVALID_SOURCE_BATCH',
          diagnostic: {
            subsystem: 'whatsapp',
            phase: 'source_batch_validation',
            source_batch_issue_count: 1,
            source_batch_issues: [
              { field: 'messages[].senderId', issue: 'custom', recordIndex: 0 },
            ],
            source_batch_truncated: false,
          },
        },
      ]);
      const serializedFailure = JSON.stringify({
        body: response.body,
        reports,
      });
      for (const privateValue of [
        privateSenderId,
        privateMessageText,
        'private-message-id',
        'Private chat name',
      ])
        expect(serializedFailure).not.toContain(privateValue);
      expect(connection.release).toHaveBeenCalledWith(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
