import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, renameSync, symlinkSync } from 'node:fs';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';
import { canonicalWhatsAppSource } from './bindings';
import { createWhatsAppRouter } from './http';
import * as avatarModule from './avatars';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

// Real PostgreSQL + SQLite + HTTP boundary; authentication here is an explicit
// synthetic test adapter, not proof of the native production login/session.
integration('personal WhatsApp HTTP ownership and capture integration', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 3000,
  });
  const tenantId = `whatsapp-http-${randomUUID()}`;
  const origin = 'http://localhost:33090';
  let directory: string;
  let source: DatabaseSync;
  let binding: WhatsAppBinding;
  let app: express.Express;
  let revoked = false;
  let quarantined = false;
  const reported: string[] = [];
  const owned: WhatsAppBinding[] = [];
  let rejectNextBatchAfterChecks = 0;
  let writeChecks = 0;
  const route = (suffix = '') => `/whatsapp/accounts/${binding.accountId}${suffix}`;
  const auth = <T extends request.Test>(test: T, user = 'synthetic-owner'): T =>
    test.set('x-test-user', user).set('origin', origin) as T;

  beforeAll(async () => {
    const actual = (await pool.query('SELECT current_database() AS database')).rows[0].database;
    if (actual !== 'leaf_foundation_test') throw new Error('TEST_DATABASE_MISMATCH');
    directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-http-'));
    source = new DatabaseSync(join(directory, 'wacli.db'));
    source.exec(`CREATE TABLE messages (
      rowid INTEGER PRIMARY KEY, chat_jid TEXT, msg_id TEXT, chat_name TEXT,
      sender_jid TEXT, ts INTEGER, from_me INTEGER, text TEXT, media_type TEXT,
      media_caption TEXT, filename TEXT, mime_type TEXT, deleted_at INTEGER, display_text TEXT);
      CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT);
      CREATE TABLE contacts (jid TEXT, system_name TEXT, full_name TEXT,
        push_name TEXT, business_name TEXT, first_name TEXT);`);
    const insert = source.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (let i = 1; i <= 121; i++)
      insert.run(
        i,
        '60111111111@s.whatsapp.net',
        `m-${i}`,
        'Synthetic chat',
        '60111111111@s.whatsapp.net',
        1791252000 + i,
        i % 2,
        `Synthetic message ${i}`,
        null,
        null,
        null,
        null,
        null,
        null,
      );
    binding = {
      tenantId,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Synthetic personal account',
      storePath: directory,
      timeZone: 'Asia/Singapore',
    };
    owned.push(binding);
    app = createApp([binding]);
  });
  function createApp(
    bindings: WhatsAppBinding[],
    routePool: Pool = pool,
    afterFinalContext?: (client: PoolClient) => void,
    includeReplyText?: () => Promise<boolean>,
    companyOnly = false,
  ) {
    const instance = express();
    instance.use(express.json());
    instance.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool: routePool,
        bindings: JSON.stringify(bindings),
        avatars: { executablePath: 'mock-avatar-reader', executableSha256: '0'.repeat(64) },
        ...(companyOnly
          ? {
              companyLines: {
                isCompanyAccount: async () => true,
                resolveReadScope: async (owner: { tenantId: string }, accountId: string) => ({
                  tenantId: owner.tenantId,
                  lineId: accountId,
                  identityGeneration: 1,
                  providerAccountReference: 'synthetic-company-line',
                }),
              } as never,
            }
          : {}),
        includeReplyText,
        publicOrigin: origin,
        requireAuth(req, res, next) {
          if (!req.get('x-test-user')) {
            res.status(401).end();
            return;
          }
          next();
        },
        async context(req, client) {
          if (revoked) throw new FoundationError('SESSION_INVALID');
          await (client ?? routePool).query('SELECT 1');
          if (client) afterFinalContext?.(client);
          return { tenantId, riverUserId: req.get('x-test-user')! };
        },
        async authorizeWrite(req, owner, client) {
          await client.query('SELECT 1');
          writeChecks++;
          if (rejectNextBatchAfterChecks > 0 && writeChecks > rejectNextBatchAfterChecks)
            revoked = true;
          if (revoked || req.get('x-test-user') !== owner.riverUserId)
            throw new FoundationError('SESSION_INVALID');
        },
        async assertLegacySourceWritable(_req, owner, accountId) {
          if (
            quarantined &&
            owner.tenantId === tenantId &&
            owner.riverUserId === binding.riverUserId &&
            accountId === binding.accountId
          )
            throw new FoundationError('WHATSAPP_ACCOUNT_QUARANTINED');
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
      for (const account of owned)
        await pool.query(
          'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
          [tenantId, account.riverUserId, account.accountId],
        );
    } finally {
      await pool.end();
      source?.close();
      if (directory) rmSync(directory, { recursive: true, force: true });
    }
  });

  test('requires authentication, hides accounts from another user, and does not publish local paths', async () => {
    await request(app).get('/whatsapp/accounts').expect(401);
    const other = await auth(request(app).get('/whatsapp/accounts'), 'synthetic-other').expect(200);
    expect(other.body.accounts).toEqual([]);
    const owned = await auth(request(app).get('/whatsapp/accounts')).expect(200);
    expect(owned.body.accounts).toHaveLength(1);
    expect(owned.body.capabilities).toEqual({
      autoReply: false,
      dailySummary: false,
      mediaRetrieval: false,
      manualSend: false,
    });
    expect(JSON.stringify(owned.body)).not.toContain(directory);
    for (const suffix of ['/chats', '/chats/60111111111@s.whatsapp.net/messages']) {
      const forbidden = await auth(request(app).get(route(suffix)), 'synthetic-other').expect(404);
      expect(forbidden.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
    }
    await auth(request(app).post(route('/sync')), 'synthetic-other')
      .send({})
      .expect(404);
  });

  test('avatar batches preserve captured chats and exact account contacts while isolating unknown JIDs', async () => {
    await auth(request(app).get('/whatsapp/accounts')).expect(200);
    await pool.query(
      `UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$4
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      [tenantId, binding.riverUserId, binding.accountId, canonicalWhatsAppSource(binding)],
    );
    const capturedChatId = '60111111111@s.whatsapp.net';
    await pool.query(
      `INSERT INTO leaf_whatsapp.chats (tenant_id,river_user_id,account_id,chat_id)
       VALUES ($1,$2,$3,$4)`,
      [tenantId, binding.riverUserId, binding.accountId, capturedChatId],
    );
    const contactId = '60222222222@s.whatsapp.net';
    const unknownId = '60333333333@s.whatsapp.net';
    source.prepare('INSERT INTO contacts(jid,full_name) VALUES(?,?)').run(contactId, 'Synthetic');
    const readAvatars = jest
      .spyOn(avatarModule, 'readWhatsAppAvatars')
      .mockImplementation(async (_config, _binding, ids) =>
        ids.map((chatId) => ({ chatId, dataUrl: 'data:image/png;base64,AAAA' })),
      );
    try {
      const response = await auth(request(app).post(route('/avatars')))
        .send({ chatIds: [capturedChatId, contactId, unknownId] })
        .expect(200);
      expect(response.body.items).toEqual([
        { chatId: capturedChatId, dataUrl: 'data:image/png;base64,AAAA' },
        { chatId: contactId, dataUrl: 'data:image/png;base64,AAAA' },
        { chatId: unknownId, errorCode: 'WHATSAPP_AVATAR_CONTACT_UNAVAILABLE' },
      ]);
      expect(readAvatars).toHaveBeenCalledWith(
        expect.objectContaining({ executablePath: 'mock-avatar-reader' }),
        { ...binding, storePath: dirname(canonicalWhatsAppSource(binding)) },
        [capturedChatId, contactId],
      );
      const duplicate = await auth(request(app).post(route('/avatars')))
        .send({ chatIds: [contactId, contactId] })
        .expect(400);
      expect(duplicate.body.error_code).toBe('WHATSAPP_AVATAR_INPUT_INVALID');
    } finally {
      readAvatars.mockRestore();
      await pool.query(
        `DELETE FROM leaf_whatsapp.chats
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4`,
        [tenantId, binding.riverUserId, binding.accountId, capturedChatId],
      );
    }
  });

  test('avatar contact lookup cannot cross accounts or tenants and still rejects company lines', async () => {
    const contactId = '60222222222@s.whatsapp.net';
    source.prepare('INSERT INTO contacts(jid,full_name) VALUES(?,?)').run(contactId, 'Synthetic');
    const otherDirectory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-http-other-'));
    const otherSource = new DatabaseSync(join(otherDirectory, 'wacli.db'));
    otherSource.exec('CREATE TABLE contacts (jid TEXT PRIMARY KEY)');
    const otherBinding: WhatsAppBinding = {
      ...binding,
      accountId: randomUUID(),
      label: 'Other personal account',
      storePath: otherDirectory,
    };
    owned.push(otherBinding);
    const readAvatars = jest
      .spyOn(avatarModule, 'readWhatsAppAvatars')
      .mockImplementation(async (_config, _binding, ids) =>
        ids.map((chatId) => ({ chatId, dataUrl: 'data:image/png;base64,AAAA' })),
      );
    try {
      const otherAccountApp = createApp([binding, otherBinding]);
      await auth(request(otherAccountApp).get('/whatsapp/accounts')).expect(200);
      await pool.query(
        `UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$4
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
        [
          tenantId,
          otherBinding.riverUserId,
          otherBinding.accountId,
          canonicalWhatsAppSource(otherBinding),
        ],
      );
      const otherAccount = await auth(
        request(otherAccountApp).post(`/whatsapp/accounts/${otherBinding.accountId}/avatars`),
      )
        .send({ chatIds: [contactId] })
        .expect(200);
      expect(otherAccount.body.items).toEqual([
        { chatId: contactId, errorCode: 'WHATSAPP_AVATAR_CONTACT_UNAVAILABLE' },
      ]);
      expect(readAvatars).not.toHaveBeenCalled();

      const crossTenantBinding: WhatsAppBinding = {
        ...binding,
        tenantId: 'another-tenant',
        accountId: randomUUID(),
        label: 'Other tenant account',
      };
      const crossTenantApp = createApp([crossTenantBinding]);
      const crossTenant = await auth(
        request(crossTenantApp).post(`/whatsapp/accounts/${crossTenantBinding.accountId}/avatars`),
      )
        .send({ chatIds: [contactId] })
        .expect(404);
      expect(crossTenant.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');

      const companyApp = createApp([binding], pool, undefined, undefined, true);
      const company = await auth(request(companyApp).post(route('/avatars')))
        .send({ chatIds: [contactId] })
        .expect(404);
      expect(company.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
      expect(readAvatars).not.toHaveBeenCalled();
    } finally {
      readAvatars.mockRestore();
      otherSource.close();
      rmSync(otherDirectory, { recursive: true, force: true });
    }
  });

  test('rechecks a claimed source when its configured alias is retargeted mid-request', async () => {
    const contactId = '60444444444@s.whatsapp.net';
    const sourceDirectory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-avatar-source-'));
    const sourceFixture = new DatabaseSync(join(sourceDirectory, 'wacli.db'));
    sourceFixture.exec('CREATE TABLE contacts (jid TEXT PRIMARY KEY)');
    sourceFixture.prepare('INSERT INTO contacts(jid) VALUES(?)').run(contactId);
    const otherDirectory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-avatar-target-'));
    const otherSource = new DatabaseSync(join(otherDirectory, 'wacli.db'));
    otherSource.exec('CREATE TABLE contacts (jid TEXT PRIMARY KEY)');
    const alias = join(directory, `avatar-source-${randomUUID()}`);
    symlinkSync(sourceDirectory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const aliasBinding: WhatsAppBinding = {
      ...binding,
      accountId: randomUUID(),
      label: 'Synthetic aliased account',
      storePath: alias,
    };
    const targetBinding: WhatsAppBinding = {
      ...binding,
      accountId: randomUUID(),
      label: 'Synthetic claimed target account',
      storePath: otherDirectory,
    };
    owned.push(aliasBinding, targetBinding);
    const readAvatars = jest
      .spyOn(avatarModule, 'readWhatsAppAvatars')
      .mockImplementation(async (_config, _binding, ids) =>
        ids.map((chatId) => ({ chatId, dataUrl: 'data:image/png;base64,AAAA' })),
      );
    const originalVerifySource = WhatsAppStore.prototype.verifySource;
    let retargeted = false;
    const verify = jest
      .spyOn(WhatsAppStore.prototype, 'verifySource')
      .mockImplementation(async function (this: WhatsAppStore, ...args) {
        await originalVerifySource.apply(this, args);
        if (retargeted) return;
        retargeted = true;
        rmSync(alias, { recursive: true, force: true });
        symlinkSync(otherDirectory, alias, process.platform === 'win32' ? 'junction' : 'dir');
      });
    try {
      const sourceApp = createApp([aliasBinding, targetBinding]);
      await auth(request(sourceApp).get('/whatsapp/accounts')).expect(200);
      await pool.query(
        `UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$4
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
        [
          tenantId,
          aliasBinding.riverUserId,
          aliasBinding.accountId,
          canonicalWhatsAppSource(aliasBinding),
        ],
      );
      await pool.query(
        `UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$4
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
        [
          tenantId,
          targetBinding.riverUserId,
          targetBinding.accountId,
          canonicalWhatsAppSource(targetBinding),
        ],
      );

      const rejected = await auth(
        request(sourceApp).post(`/whatsapp/accounts/${aliasBinding.accountId}/avatars`),
      )
        .send({ chatIds: [contactId] })
        .expect(409);
      expect(rejected.body.error_code).toBe('WHATSAPP_BINDING_CONFLICT');
      expect(retargeted).toBe(true);
      expect(readAvatars).not.toHaveBeenCalled();
    } finally {
      verify.mockRestore();
      readAvatars.mockRestore();
      rmSync(alias, { recursive: true, force: true });
      sourceFixture.close();
      otherSource.close();
      rmSync(sourceDirectory, { recursive: true, force: true });
      rmSync(otherDirectory, { recursive: true, force: true });
    }
  });

  test('rejects CSRF origins and forged owner/source inputs before capture', async () => {
    await auth(request(app).post(route('/sync')))
      .set('origin', 'https://other.invalid')
      .send({})
      .expect(403);
    const forged = await auth(request(app).post(route('/sync')))
      .send({ riverUserId: 'synthetic-other', storePath: directory })
      .expect(400);
    expect(forged.body.error_code).toBe('WHATSAPP_SYNC_INPUT_INVALID');
    const chats = await auth(request(app).get(route('/chats'))).expect(200);
    expect(chats.body.items).toEqual([]);
  });

  test('quarantined legacy account remains readable but cannot sync into the legacy source store', async () => {
    quarantined = true;
    try {
      const rejected = await auth(request(app).post(route('/sync')))
        .send({})
        .expect(423);
      expect(rejected.body).toMatchObject({
        error_code: 'WHATSAPP_ACCOUNT_QUARANTINED',
        write_allowed: false,
      });
      expect((await auth(request(app).get(route('/chats'))).expect(200)).body.items).toEqual([]);
    } finally {
      quarantined = false;
    }
  });

  test('captures all source pages, retrieves every message and repeats without duplicates', async () => {
    const synced = await auth(request(app).post(route('/sync')))
      .send({})
      .expect(200);
    expect(synced.body).toEqual({
      captured: 121,
      reconciled: 0,
      sourceCursor: 121,
      source: 'local_wacli_store',
      callSourceError: 'WHATSAPP_CALL_SOURCE_UNAVAILABLE',
    });
    await auth(request(app).post(route('/sync')))
      .send({})
      .expect(200);
    const chats = await auth(request(app).get(route('/chats'))).expect(200);
    expect(chats.body.items).toMatchObject([
      { id: '60111111111@s.whatsapp.net', title: 'Synthetic chat' },
    ]);
    const items: { id: string }[] = [];
    let cursor: string | null = null;
    do {
      const test = auth(request(app).get(route('/chats/60111111111@s.whatsapp.net/messages')));
      const page: request.Response = await (cursor ? test.query({ cursor }) : test).expect(200);
      expect(page.body.items.length).toBeLessThanOrEqual(50);
      items.push(...page.body.items);
      cursor = page.body.nextCursor;
    } while (cursor !== null);
    expect(items).toHaveLength(121);
    expect(new Set(items.map(({ id }) => id)).size).toBe(121);
  });

  test('manual sync includes the separate reply body only when configured', async () => {
    const chat = '60123456789@s.whatsapp.net';
    source.prepare('UPDATE messages SET chat_jid = ?, sender_jid = ?').run(chat, chat);
    source.exec('ALTER TABLE messages ADD COLUMN quoted_msg_id TEXT');
    source
      .prepare('UPDATE messages SET quoted_msg_id = ?, text = ?, display_text = ? WHERE rowid = ?')
      .run('m-1', 'Synthetic reply', 'Synthetic quote\nSynthetic reply', 121);
    const disabled = createApp([binding], pool, undefined, async () => false);
    await auth(request(disabled).get('/whatsapp/accounts')).expect(200);
    const initialSync = await auth(request(disabled).post(route('/sync'))).send({});
    expect(initialSync.body).toMatchObject({ source: 'local_wacli_store' });
    expect(initialSync.status).toBe(200);
    const getMessages = (instance: express.Express) =>
      auth(request(instance).get(route(`/chats/${encodeURIComponent(chat)}/messages`)));
    const before = await getMessages(disabled);
    expect(before.body).toHaveProperty('items');
    expect(before.status).toBe(200);
    const findReply = (body: { items: { id: string; replyText?: string }[] }) =>
      body.items.find(({ id }) => id === 'm-121');
    expect(findReply(before.body)).toMatchObject({ id: 'm-121' });
    expect(findReply(before.body)).not.toHaveProperty('replyText');
    const enabled = createApp([binding], pool, undefined, async () => true);
    await auth(request(enabled).post(route('/sync')))
      .send({})
      .expect(200);
    const after = await getMessages(enabled).expect(200);
    expect(findReply(after.body)).toMatchObject({ replyText: 'Synthetic reply' });
    source
      .prepare('UPDATE messages SET chat_jid = ?, sender_jid = ?')
      .run('60111111111@s.whatsapp.net', '60111111111@s.whatsapp.net');
    source
      .prepare(
        'UPDATE messages SET quoted_msg_id = NULL, text = ?, display_text = NULL WHERE rowid = ?',
      )
      .run('Synthetic message 121', 121);
    source.exec('ALTER TABLE messages DROP COLUMN quoted_msg_id');
    await pool.query(
      'DELETE FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND account_id=$2 AND chat_id=$3',
      [tenantId, binding.accountId, chat],
    );
    await pool.query(
      'DELETE FROM leaf_whatsapp.chats WHERE tenant_id=$1 AND account_id=$2 AND chat_id=$3',
      [tenantId, binding.accountId, chat],
    );
  });

  test('returns controlled CAS errors and refuses unimplemented reply/summary capabilities', async () => {
    const settings = {
      mode: 'off',
      dailySummaryEnabled: false,
      voiceTranscriptionEnabled: false,
      summaryTime: '22:00',
      timeZone: 'Asia/Singapore',
    };
    const updated = await auth(request(app).patch(route('/settings')))
      .send({ settings, expectedRevision: 1 })
      .expect(200);
    expect(updated.body.settings.mode).toBe('off');
    const stale = await auth(request(app).patch(route('/settings')))
      .send({ settings, expectedRevision: 1 })
      .expect(409);
    expect(stale.body.error_code).toBe('WHATSAPP_REVISION_CONFLICT');
    for (const unsupported of [
      { ...settings, mode: 'auto' },
      { ...settings, dailySummaryEnabled: true },
    ]) {
      const rejected = await auth(request(app).patch(route('/settings')))
        .send({ settings: unsupported, expectedRevision: 2 })
        .expect(400);
      expect(rejected.body.error_code).toBe('WHATSAPP_SETTINGS_INVALID');
    }
    await auth(request(app).patch(route('/settings')))
      .send({ settings, expectedRevision: 2, tenantId: 'forged' })
      .expect(400);
  });

  test('does not serve stored content after the verified LEAF session is revoked', async () => {
    revoked = true;
    try {
      const denied = await auth(
        request(app).get(route('/chats/60111111111@s.whatsapp.net/messages')),
      ).expect(401);
      expect(denied.body.error_code).toBe('SESSION_INVALID');
      expect(denied.headers['cache-control']).toBe('no-store');
    } finally {
      revoked = false;
    }
  });

  test('retries initialization after a reported database bootstrap failure', async () => {
    const fault = jest
      .spyOn(WhatsAppStore.prototype, 'bootstrap')
      .mockRejectedValueOnce(new Error('Synthetic bootstrap interruption'));
    try {
      const fresh = createApp([binding]);
      const failed = await auth(request(fresh).get('/whatsapp/accounts')).expect(500);
      expect(failed.body.error_code).toBe('WHATSAPP_REQUEST_FAILED');
      await auth(request(fresh).get('/whatsapp/accounts')).expect(200);
      expect(fault).toHaveBeenCalledTimes(2);
    } finally {
      fault.mockRestore();
    }
  });

  test('does not report a completed sync when session revocation interrupts later batches', async () => {
    const insert = source.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (let i = 122; i <= 501; i++)
      insert.run(
        i,
        '60111111111@s.whatsapp.net',
        `m-${i}`,
        'Synthetic chat',
        '60111111111@s.whatsapp.net',
        1791252000 + i,
        i % 2,
        `Synthetic message ${i}`,
        null,
        null,
        null,
        null,
        null,
        null,
      );
    writeChecks = 0;
    // Two canonical claim checks, one pre-read fence, then two checks for the first batch.
    rejectNextBatchAfterChecks = 5;
    try {
      const interrupted = await auth(request(app).post(route('/sync')))
        .send({})
        .expect(401);
      expect(interrupted.body.error_code).toBe('SESSION_INVALID');
      expect(interrupted.body).not.toHaveProperty('captured');
      const persisted = await pool.query(
        `SELECT count(*) AS count FROM leaf_whatsapp.messages
        WHERE tenant_id=$1 AND account_id=$2 AND NOT removed`,
        [tenantId, binding.accountId],
      );
      expect(persisted.rows[0].count).toBe('250');
    } finally {
      revoked = false;
      rejectNextBatchAfterChecks = 0;
    }
  });

  test('finishes three source batches and final context with only one pool connection', async () => {
    const single = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 1,
      connectionTimeoutMillis: 500,
    });
    try {
      const instance = createApp([binding], single);
      const synced = await auth(request(instance).post(route('/sync')))
        .timeout({ response: 5000, deadline: 7000 })
        .send({})
        .expect(200);
      expect(synced.body).toEqual({
        captured: 501,
        reconciled: 0,
        sourceCursor: 501,
        source: 'local_wacli_store',
        callSourceError: 'WHATSAPP_CALL_SOURCE_UNAVAILABLE',
      });
      const persisted = await single.query(
        'SELECT count(*) AS count FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND account_id=$2 AND NOT removed',
        [tenantId, binding.accountId],
      );
      expect(persisted.rows[0].count).toBe('501');
    } finally {
      await single.end();
    }
  });
  test('preserves the whole-sync advisory lock across replicas and reports contention', async () => {
    const lock = await pool.connect();
    const key = JSON.stringify([tenantId, binding.riverUserId, binding.accountId]);
    try {
      await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [key]);
      const rejected = await auth(request(createApp([binding])).post(route('/sync')))
        .send({})
        .expect(409);
      expect(rejected.body.error_code).toBe('WHATSAPP_SYNC_RUNNING');
      expect(rejected.body).not.toHaveProperty('captured');
    } finally {
      await lock.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key]);
      lock.release();
    }
  });
  test('reports unlock failure and destroys the held connection instead of returning it to the pool', async () => {
    const single = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 1,
      connectionTimeoutMillis: 500,
    });
    let injected = false;
    let queryFault: jest.SpyInstance | undefined;
    let release: jest.SpyInstance | undefined;
    try {
      writeChecks = 0;
      const instance = createApp([binding], single, (client) => {
        if (injected || writeChecks < 9) return;
        injected = true;
        release = jest.spyOn(client, 'release');
        const actualQuery = client.query.bind(client);
        queryFault = jest
          .spyOn(client, 'query')
          .mockImplementation((...args: Parameters<typeof client.query>) => {
            if (typeof args[0] === 'string' && args[0].includes('pg_advisory_unlock'))
              throw new Error('Synthetic unlock failure');
            return actualQuery(...args);
          });
      });
      const failed = await auth(request(instance).post(route('/sync')))
        .send({})
        .expect(500);
      expect(failed.body.error_code).toBe('WHATSAPP_SYNC_UNLOCK_FAILED');
      expect(failed.body).not.toHaveProperty('captured');
      expect(release).toHaveBeenCalledWith(true);
      expect(single.totalCount).toBe(0);
      queryFault?.mockRestore();
      release?.mockRestore();
      await auth(request(instance).post(route('/sync')))
        .timeout({ response: 5000, deadline: 7000 })
        .send({})
        .expect(200);
    } finally {
      queryFault?.mockRestore();
      release?.mockRestore();
      await single.end();
    }
  });

  test('rejects a historical source alias under another owner before importing payloads', async () => {
    const alias = join(directory, 'source-alias');
    symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const other = {
      ...binding,
      accountId: randomUUID(),
      riverUserId: 'synthetic-second',
      storePath: alias,
      label: 'Synthetic alias account',
    };
    owned.push(other);
    const replica = createApp([other]);
    const path = `/whatsapp/accounts/${other.accountId}`;
    const rejected = await auth(request(replica).post(`${path}/sync`), other.riverUserId)
      .send({})
      .expect(409);
    expect(rejected.body.error_code).toBe('WHATSAPP_BINDING_CONFLICT');
    const inbox = await auth(request(replica).get(`${path}/chats`), other.riverUserId).expect(200);
    expect(inbox.body.items).toEqual([]);
  });

  test('propagates schema rejection instead of reporting a successful old-source import', async () => {
    source.exec('DROP TABLE message_payload_purges');
    const failed = await auth(request(app).post(route('/sync')))
      .send({})
      .expect(503);
    expect(failed.body.error_code).toBe('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    expect(failed.body).not.toHaveProperty('captured');
    expect(reported).toContain('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  });

  test('keeps authorized captured history readable when the local source goes offline', async () => {
    source.close();
    const file = join(directory, 'wacli.db');
    const offline = join(directory, 'fixture-offline.db');
    renameSync(file, offline);
    try {
      const history = await auth(
        request(app).get(route('/chats/60111111111@s.whatsapp.net/messages')),
      ).expect(200);
      expect(history.body.items).toHaveLength(50);
      await auth(
        request(app).get(route('/chats/60111111111@s.whatsapp.net/messages')),
        'synthetic-other',
      ).expect(404);
      const failed = await auth(request(app).post(route('/sync')))
        .send({})
        .expect(503);
      expect(failed.body.error_code).toBe('WHATSAPP_SOURCE_UNAVAILABLE');
    } finally {
      renameSync(offline, file);
      source = new DatabaseSync(file);
    }
  });
});
