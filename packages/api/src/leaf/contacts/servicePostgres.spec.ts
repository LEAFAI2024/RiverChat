import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WhatsAppBinding } from '../whatsapp/types';
import { canonicalWhatsAppSource } from '../whatsapp/bindings';
import { WhatsAppStore } from '../whatsapp/store';
import { FoundationError } from '../foundation/types';
import { ContactsRegistry } from './registry';
import { ContactsReferenceService } from './service';
import type { ContactsReferenceContext } from './service';

const integration = process.env.LEAF_CONTACTS_PG_TEST === '1' ? describe : describe.skip;

// Synthetic owners in the existing deliberately isolated DB, not native-login proof.
integration('Contacts source-to-registry with real PostgreSQL and SQLite', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 4,
    connectionTimeoutMillis: 3000,
  });
  const store = new WhatsAppStore(pool);
  const registry = new ContactsRegistry(pool);
  const service = new ContactsReferenceService(store, registry);
  const jid = '60111111111@s.whatsapp.net';
  let verified = false;
  let directory: string;
  let source: DatabaseSync;
  let binding: WhatsAppBinding;
  let context: ContactsReferenceContext;
  let checks: number;
  let rejectAfter: number | undefined;
  let removeSourceAfter: number | undefined;
  let extraBindings: WhatsAppBinding[];

  beforeAll(async () => {
    const actual = (await pool.query('SELECT current_database() AS database,current_user AS role'))
      .rows[0];
    if (actual?.database !== 'leaf_foundation_test' || actual.role !== 'leaf_test')
      throw new Error('CONTACTS_TEST_DATABASE_MISMATCH');
    verified = true;
    await store.bootstrap();
    await registry.bootstrap();
  });

  beforeEach(async () => {
    if (!verified) throw new Error('CONTACTS_TEST_DATABASE_NOT_VERIFIED');
    directory = mkdtempSync(join(tmpdir(), 'leaf-contacts-service-pg-'));
    source = new DatabaseSync(join(directory, 'wacli.db'));
    source.exec(`CREATE TABLE contacts (jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
      full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
    source
      .prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)')
      .run(jid, 'Synthetic name', 1791252000);
    binding = {
      tenantId: `contacts-service-test-${randomUUID()}`,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Synthetic Contacts source',
      storePath: directory,
      timeZone: 'Asia/Singapore',
    };
    await store.ensureAccount(binding, 'off');
    await store.claimSource(binding, binding.accountId, canonicalWhatsAppSource(binding));
    checks = 0;
    rejectAfter = undefined;
    removeSourceAfter = undefined;
    extraBindings = [];
    context = {
      owner: { tenantId: binding.tenantId, riverUserId: binding.riverUserId },
      binding,
      assertActive: () => undefined,
      authorize: async () => {
        checks += 1;
        if (checks === removeSourceAfter)
          source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
        if (checks === rejectAfter) throw new FoundationError('SESSION_INVALID');
      },
    };
  });

  afterEach(async () => {
    for (const extra of extraBindings ?? []) {
      await pool.query(
        'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [extra.tenantId, extra.riverUserId, extra.accountId],
      );
    }
    if (verified && binding) {
      await pool.query(
        'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [binding.tenantId, binding.riverUserId, binding.accountId],
      );
      const remaining = (
        await pool.query(
          `SELECT
        (SELECT count(*) FROM leaf_contacts.contacts WHERE tenant_id=$1)::int AS contacts,
        (SELECT count(*) FROM leaf_contacts.interactions WHERE tenant_id=$1)::int AS interactions`,
          [binding.tenantId],
        )
      ).rows[0];
      if (remaining?.contacts !== 0 || remaining?.interactions !== 0)
        throw new Error('CONTACTS_TEST_CLEANUP_FAILED');
    }
    if (source) source.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  afterAll(async () => pool.end());

  const count = async (table: 'contacts' | 'interactions') => {
    const result = await pool.query(
      `SELECT count(*)::int AS total FROM leaf_contacts.${table} WHERE tenant_id=$1`,
      [binding.tenantId],
    );
    return result.rows[0].total;
  };
  const capture = async () =>
    store.capture(binding, binding.accountId, {
      messages: [
        {
          id: 'message-one',
          chatId: jid,
          timestamp: '2026-10-07T01:02:03Z',
          fromMe: false,
          text: 'Synthetic private content, never copied into Contacts.',
        },
      ],
      removals: [],
      sourceCursor: 1,
    });

  test('exact registration survives a new service instance without copying source names', async () => {
    const registered = await service.register(context, jid);
    const resumed = new ContactsReferenceService(
      new WhatsAppStore(pool),
      new ContactsRegistry(pool),
    );
    expect(await resumed.read(context, jid)).toEqual(registered);
    expect(await resumed.register(context, jid)).toEqual(registered);
    expect(await count('contacts')).toBe(1);
    const row = (
      await pool.query('SELECT * FROM leaf_contacts.contacts WHERE contact_id=$1', [
        registered.contactId,
      ])
    ).rows[0];
    expect(row).not.toHaveProperty('names');
    expect(row).not.toHaveProperty('phone');
    expect(JSON.stringify(row)).not.toContain('Synthetic name');
  });

  test('late authorization failure rolls back source registration', async () => {
    rejectAfter = 2;
    await expect(service.register(context, jid)).rejects.toThrow('SESSION_INVALID');
    expect(checks).toBe(2);
    expect(await count('contacts')).toBe(0);
  });

  test('source deletion cannot restore a stale registry contact', async () => {
    await service.register(context, jid);
    source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
    await expect(service.read(context, jid)).rejects.toThrow('WHATSAPP_CONTACT_NOT_FOUND');
    expect(await count('contacts')).toBe(1); // Reference retained, not presented as a live source.
  });

  test.each([1, 2])('registration rolls back source deletion at authorization %i', async (at) => {
    removeSourceAfter = at;
    await expect(service.register(context, jid)).rejects.toThrow('WHATSAPP_CONTACT_NOT_FOUND');
    expect(checks).toBe(at);
    expect(await count('contacts')).toBe(0);
  });

  test.each([1, 2])('read rejects source deletion at authorization %i', async (at) => {
    await service.register(context, jid);
    checks = 0;
    removeSourceAfter = at;
    await expect(service.read(context, jid)).rejects.toThrow('WHATSAPP_CONTACT_NOT_FOUND');
    expect(checks).toBe(at);
    expect(await count('contacts')).toBe(1); // Preserve reference, not current source proof.
  });

  test.each([1, 2, 3, 4])(
    'interaction rejects source deletion at authorization %i without committing',
    async (at) => {
      await service.register(context, jid);
      await capture();
      checks = 0;
      removeSourceAfter = at;
      await expect(service.recordInteraction(context, jid, 'message-one')).rejects.toThrow(
        'WHATSAPP_CONTACT_NOT_FOUND',
      );
      expect(checks).toBe(at);
      expect(await count('contacts')).toBe(1);
      expect(await count('interactions')).toBe(0);
    },
  );

  test('records exact real captured-message references, not its private content', async () => {
    const contact = await service.register(context, jid);
    await capture();
    const interaction = await service.recordInteraction(context, jid, 'message-one');
    expect(interaction.contactId).toBe(contact.contactId);
    expect(interaction.messageId).toBe('message-one');
    expect(await service.recordInteraction(context, jid, 'message-one')).toEqual(interaction);
    expect(await count('interactions')).toBe(1);
    const row = (
      await pool.query('SELECT * FROM leaf_contacts.interactions WHERE interaction_id=$1', [
        interaction.interactionId,
      ])
    ).rows[0];
    expect(row).not.toHaveProperty('payload');
    expect(JSON.stringify(row)).not.toContain('Synthetic private content');
  });

  test('missing or removed messages do not become successful interaction records', async () => {
    await service.register(context, jid);
    await expect(service.recordInteraction(context, jid, 'message-one')).rejects.toThrow(
      'CONTACTS_MESSAGE_SOURCE_MISSING',
    );
    await capture();
    await store.capture(binding, binding.accountId, {
      messages: [],
      removals: [{ chatId: jid, messageId: 'message-one' }],
      sourceCursor: 2,
    });
    await expect(service.recordInteraction(context, jid, 'message-one')).rejects.toThrow(
      'CONTACTS_MESSAGE_SOURCE_MISSING',
    );
    expect(await count('interactions')).toBe(0);
  });

  test('late authorization failure rolls back an interaction after a valid contact read', async () => {
    await service.register(context, jid);
    await capture();
    checks = 0;
    rejectAfter = 4; // Read transaction's two fences, then interaction's two fences.
    await expect(service.recordInteraction(context, jid, 'message-one')).rejects.toThrow(
      'SESSION_INVALID',
    );
    expect(checks).toBe(4);
    expect(await count('interactions')).toBe(0);
  });

  test('history spans three pages with timestamp ties, distinct contacts and microsecond order', async () => {
    const otherJid = '999@lid';
    source
      .prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)')
      .run(otherJid, 'Synthetic other contact', 1791252000);
    await service.register(context, jid);
    await service.register(context, otherJid);
    const messages = Array.from({ length: 103 }, (_, index) => ({
      id: `history-${index}`,
      chatId: jid,
      timestamp:
        index < 2 ? `2026-10-07T01:02:03.12345${7 - index}Z` : '2026-10-07T01:02:03.123456Z',
      fromMe: false,
      text: 'Synthetic private history body',
    }));
    await store.capture(binding, binding.accountId, {
      messages: [...messages, { ...messages[0], id: 'other-contact-message', chatId: otherJid }],
      removals: [],
      sourceCursor: 1,
    });
    const recorded = [];
    for (const message of messages)
      recorded.push(await service.recordInteraction(context, jid, message.id));
    await service.recordInteraction(context, otherJid, 'other-contact-message');
    const one = await service.listInteractions(context, jid);
    const two = await service.listInteractions(context, jid, one.nextCursor!);
    const three = await service.listInteractions(context, jid, two.nextCursor!);
    expect([one.items.length, two.items.length, three.items.length]).toEqual([50, 50, 3]);
    expect(three.nextCursor).toBeNull();
    const expected = recorded.sort((a, b) => {
      if (a.timestamp === b.timestamp) return a.interactionId < b.interactionId ? 1 : -1;
      return a.timestamp < b.timestamp ? 1 : -1;
    });
    expect([...one.items, ...two.items, ...three.items]).toEqual(expected);
    expect(JSON.stringify(one)).not.toMatch(/Synthetic|phone|names|text|payload/);
    expect((await service.listInteractions(context, otherJid)).items).toHaveLength(1);
    await expect(service.listInteractions(context, otherJid, one.nextCursor!)).rejects.toThrow(
      'CONTACTS_CURSOR_INVALID',
    );
  }, 30000);

  test('history isolates existing accounts and owners even when their JIDs and message IDs match', async () => {
    const main = await service.register(context, jid);
    await capture();
    await service.recordInteraction(context, jid, 'message-one');
    for (const change of [
      { accountId: randomUUID() },
      { riverUserId: 'foreign-owner', accountId: randomUUID() },
      { tenantId: `contacts-foreign-${randomUUID()}`, accountId: randomUUID() },
    ]) {
      const path = mkdtempSync(join(directory, 'peer-'));
      const peer = { ...binding, ...change, storePath: path };
      extraBindings.push(peer);
      const database = new DatabaseSync(join(path, 'wacli.db'));
      try {
        database.exec(`CREATE TABLE contacts (jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
          full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
        database.prepare('INSERT INTO contacts(jid,updated_at) VALUES(?,?)').run(jid, 1791252000);
      } finally {
        database.close();
      }
      await store.ensureAccount(peer, 'off');
      await store.claimSource(peer, peer.accountId, canonicalWhatsAppSource(peer));
      const peerContext = {
        ...context,
        owner: { tenantId: peer.tenantId, riverUserId: peer.riverUserId },
        binding: peer,
      };
      const link = await service.register(peerContext, jid);
      await store.capture(peer, peer.accountId, {
        messages: [
          { id: 'message-one', chatId: jid, timestamp: '2026-10-07T01:02:03Z', fromMe: false },
        ],
        removals: [],
        sourceCursor: 1,
      });
      await service.recordInteraction(peerContext, jid, 'message-one');
      expect(link.contactId).not.toBe(main.contactId);
      expect(
        (await service.listInteractions(peerContext, jid)).items.map((row) => row.contactId),
      ).toEqual([link.contactId]);
    }
    expect(
      (await service.listInteractions(context, jid)).items.map((row) => row.contactId),
    ).toEqual([main.contactId]);
  });

  test('history fails after a captured source message is removed', async () => {
    await service.register(context, jid);
    await capture();
    await service.recordInteraction(context, jid, 'message-one');
    await store.capture(binding, binding.accountId, {
      messages: [],
      removals: [{ chatId: jid, messageId: 'message-one' }],
      sourceCursor: 2,
    });
    await expect(service.listInteractions(context, jid)).rejects.toThrow(
      'CONTACTS_INTERACTION_SOURCE_INVALID',
    );
    expect(await count('interactions')).toBe(1);
  });

  test.each(['missing timestamp', 'different timestamp', 'numeric ID', 'nanosecond timestamp'])(
    'record rejects %s source evidence before creating an unreadable interaction',
    async (scenario) => {
      await service.register(context, jid);
      const messageId = scenario === 'numeric ID' ? '123' : 'message-one';
      await store.capture(binding, binding.accountId, {
        messages: [
          {
            id: messageId,
            chatId: jid,
            timestamp:
              scenario === 'nanosecond timestamp'
                ? '2026-10-07T01:02:03.123456789Z'
                : '2026-10-07T01:02:03Z',
            fromMe: false,
          },
        ],
        removals: [],
        sourceCursor: 1,
      });
      const values = [binding.tenantId, binding.riverUserId, binding.accountId, jid, messageId];
      if (scenario === 'missing timestamp')
        await pool.query(
          `UPDATE leaf_whatsapp.messages SET payload=payload-'timestamp'
          WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4 AND message_id=$5`,
          values,
        );
      if (scenario === 'different timestamp')
        await pool.query(
          `UPDATE leaf_whatsapp.messages SET payload=jsonb_set(payload,'{timestamp}','"2026-10-07T01:02:04Z"'::jsonb)
          WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4 AND message_id=$5`,
          values,
        );
      if (scenario === 'numeric ID')
        await pool.query(
          `UPDATE leaf_whatsapp.messages SET payload=jsonb_set(payload,'{id}','123'::jsonb)
          WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4 AND message_id=$5`,
          values,
        );
      await expect(service.recordInteraction(context, jid, messageId)).rejects.toThrow(
        'CONTACTS_MESSAGE_SOURCE_INVALID',
      );
      expect(await count('interactions')).toBe(0);
      expect(await service.listInteractions(context, jid)).toEqual({ items: [], nextCursor: null });
    },
  );

  test.each([
    { id: 'foreign-message' },
    { chatId: '999@lid' },
    { timestamp: '2026-10-07T01:02:03.000001Z' },
    { timestamp: 'invalid' },
  ])('history fails on corrupt captured source payload %j', async (change) => {
    await service.register(context, jid);
    await capture();
    await service.recordInteraction(context, jid, 'message-one');
    await pool.query(
      `UPDATE leaf_whatsapp.messages SET payload=payload || $6::jsonb
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4 AND message_id=$5`,
      [
        binding.tenantId,
        binding.riverUserId,
        binding.accountId,
        jid,
        'message-one',
        JSON.stringify(change),
      ],
    );
    await expect(service.listInteractions(context, jid)).rejects.toThrow(
      'CONTACTS_INTERACTION_SOURCE_INVALID',
    );
  });

  test.each([1, 2])(
    'history rejects source deletion at transaction authorization %i',
    async (at) => {
      await service.register(context, jid);
      await capture();
      await service.recordInteraction(context, jid, 'message-one');
      checks = 0;
      removeSourceAfter = at;
      await expect(service.listInteractions(context, jid)).rejects.toThrow(
        'WHATSAPP_CONTACT_NOT_FOUND',
      );
      expect(checks).toBe(at);
    },
  );

  test('history exposes no page after late authorization failure or a missing exact link', async () => {
    await expect(service.listInteractions(context, jid)).rejects.toThrow(
      'CONTACTS_SOURCE_LINK_NOT_FOUND',
    );
    await service.register(context, jid);
    await capture();
    await service.recordInteraction(context, jid, 'message-one');
    checks = 0;
    rejectAfter = 2;
    await expect(service.listInteractions(context, jid)).rejects.toThrow('SESSION_INVALID');
    expect(checks).toBe(2);
    rejectAfter = undefined;
    await expect(service.listInteractions(context, jid, 'corrupt-cursor')).rejects.toThrow(
      'CONTACTS_CURSOR_INVALID',
    );
  });
});
