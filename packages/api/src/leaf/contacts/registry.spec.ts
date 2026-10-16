import { Client, Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { QueryResult } from 'pg';
import type { WhatsAppContact } from 'librechat-data-provider';
import type { WhatsAppBinding } from '../whatsapp/types';
import { WhatsAppStore } from '../whatsapp/store';
import { FoundationError } from '../foundation/types';
import { ContactsRegistry } from './registry';

const owner = { tenantId: 'contacts-test', riverUserId: 'synthetic-owner' };
const accountId = 'synthetic-account';
const jid = '123456@s.whatsapp.net';
const contactId = randomUUID();
const interactionId = randomUUID();
const at = '2026-10-07T01:02:03.123456Z';
const source: WhatsAppContact = {
  id: jid,
  accountId,
  source: 'whatsapp',
  scope: 'personal',
  names: { full_name: 'Synthetic private name' },
  phone: '+synthetic-private-phone',
  updatedAt: '2026-10-07T01:02:03Z',
};
const account = { canonical_source_ref: 'C:\\synthetic-contacts-test\\wacli.db' };
const link = { contact_id: contactId, account_id: accountId, source_jid: jid };
const message = { source_message_id: 'message-one', source_chat_id: jid, source_at: at, at };
const interaction = {
  interaction_id: interactionId,
  contact_id: contactId,
  account_id: accountId,
  chat_id: jid,
  message_id: 'message-one',
  at,
};

function historyRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...interaction,
    interaction_id: `00000000-0000-4000-8000-${(count - index).toString(16).padStart(12, '0')}`,
    message_id: `history-${index}`,
  }));
}

function historySources(rows: ReturnType<typeof historyRows>) {
  return rows.map((row) => ({
    message_id: row.message_id,
    chat_id: row.chat_id,
    source_message_id: row.message_id,
    source_chat_id: row.chat_id,
    source_at: row.at,
    at: row.at,
    removed: false,
  }));
}

function result(rows: object[] = []): QueryResult<object> {
  return { rows, rowCount: rows.length, command: 'TEST', oid: 0, fields: [] };
}

/** Scripted pg clients test transaction boundaries; these are not PostgreSQL acceptance evidence. */
function clientWith(responses: (object[] | Error)[]) {
  const client = Object.assign(new Client({ host: '127.0.0.1', port: 1 }), { release: jest.fn() });
  const query = jest
    .fn<Promise<QueryResult<object>>, [string, string[]?]>()
    .mockResolvedValue(result());
  jest.spyOn(client, 'query').mockImplementation(query);
  query.mockResolvedValueOnce(result());
  for (const response of responses) {
    if (response instanceof Error) query.mockRejectedValueOnce(response);
    else query.mockResolvedValueOnce(result(response));
  }
  return { client, query };
}

describe('bounded Contacts callable persistence foundation', () => {
  let pool: Pool;
  let registry: ContactsRegistry;
  let connect: jest.SpyInstance;
  beforeEach(() => {
    pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    registry = new ContactsRegistry(pool);
    connect = jest.spyOn(pool, 'connect');
  });
  afterEach(async () => {
    await pool.end();
  });

  function use(responses: (object[] | Error)[]) {
    const script = clientWith(responses);
    connect.mockResolvedValue(script.client);
    return script;
  }

  test.each(['tenantId', 'riverUserId'])(
    'rejects invalid owner %s before connecting',
    async (field) => {
      for (const value of [undefined, null, '', ' ', ' padded', 'nul\0', 'x'.repeat(257)]) {
        const input = JSON.parse(JSON.stringify({ ...owner, [field]: value }));
        await expect(registry.registerWhatsApp(input, accountId, source)).rejects.toMatchObject({
          code: 'CONTACTS_INVALID_OWNER',
        });
      }
      expect(connect).not.toHaveBeenCalled();
    },
  );

  test('rejects absent owner and invalid account before connecting', async () => {
    for (const input of [null, undefined]) {
      await expect(
        registry.registerWhatsApp(
          JSON.parse(JSON.stringify({ owner: input })).owner,
          accountId,
          source,
        ),
      ).rejects.toThrow('CONTACTS_INVALID_OWNER');
    }
    for (const value of [undefined, null, '', ' ', ' padded', 'nul\0', 'x'.repeat(257)]) {
      const input = JSON.parse(JSON.stringify({ value }));
      await expect(registry.readWhatsApp(owner, input.value, jid)).rejects.toThrow(
        'CONTACTS_INVALID_ACCOUNT',
      );
    }
    expect(connect).not.toHaveBeenCalled();
  });

  test.each(['id', 'accountId', 'source', 'scope', 'names', 'updatedAt'])(
    'rejects missing/null/empty source descriptor %s',
    async (field) => {
      for (const value of [undefined, null, '', ' ']) {
        const input: WhatsAppContact = JSON.parse(JSON.stringify({ ...source, [field]: value }));
        await expect(registry.registerWhatsApp(owner, accountId, input)).rejects.toBeInstanceOf(
          FoundationError,
        );
        await expect(registry.registerWhatsApp(owner, accountId, input)).rejects.toThrow(
          'CONTACTS_SOURCE_DESCRIPTOR_INVALID',
        );
      }
      expect(connect).not.toHaveBeenCalled();
    },
  );

  test.each([
    { accountId: 'another-account' },
    { source: 'google' },
    { scope: 'community' },
    { id: '123@g.us' },
    { id: '123@c.us' },
    { id: ' 123@lid' },
    { id: '123@lid\0' },
    { updatedAt: 'invalid' },
    { names: { full_name: 'nul\0' } },
    { names: { guessed: 'value' } },
    { communityId: 'unverified' },
  ])('rejects mismatched or unsupported descriptor %j', async (change) => {
    const input: WhatsAppContact = JSON.parse(JSON.stringify({ ...source, ...change }));
    await expect(registry.registerWhatsApp(owner, accountId, input)).rejects.toThrow(
      'CONTACTS_SOURCE_DESCRIPTOR_INVALID',
    );
    expect(connect).not.toHaveBeenCalled();
  });

  test('uses an additive advisory-locked bootstrap with exact scoped foreign keys', async () => {
    const { client, query } = use([[], []]);
    await registry.bootstrap();
    expect(query.mock.calls[0][0]).toBe('BEGIN');
    expect(query.mock.calls[1][0]).toContain(
      "pg_advisory_xact_lock(hashtext('leaf_contacts.bootstrap'))",
    );
    const sql = String(query.mock.calls[2][0]);
    expect(sql).toContain('CREATE SCHEMA IF NOT EXISTS leaf_contacts');
    expect(sql).toContain('UNIQUE (tenant_id,river_user_id,account_id,source_jid)');
    expect(sql).toContain('REFERENCES leaf_whatsapp.accounts');
    expect(sql).toContain('REFERENCES leaf_whatsapp.messages');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS contacts_interactions_page');
    expect(sql).toContain('contact_id,source_timestamp DESC,interaction_id DESC');
    expect(sql).not.toMatch(/DROP|ALTER|UPDATE|INSERT/i);
    expect(sql).not.toMatch(/phone|name|payload|content|community/i);
    expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('COMMIT');
    expect(client.release).toHaveBeenCalledWith(false);
  });

  test('registers only exact source keys and a local UUID without copying private fields', async () => {
    const { query, client } = use([[account], [], [link]]);
    const authorize = jest.fn(async () => {});
    const registered = await registry.registerWhatsApp(owner, accountId, source, authorize);
    expect(registered).toEqual({
      contactId,
      accountId,
      jid,
      source: 'whatsapp',
      scope: 'personal',
    });
    expect(query.mock.calls[1][1]).toEqual([owner.tenantId, owner.riverUserId, accountId]);
    expect(query.mock.calls[1][0]).toContain('FOR SHARE');
    expect(query.mock.calls[2][1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      accountId,
      jid,
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    ]);
    expect(JSON.stringify(query.mock.calls)).not.toMatch(
      /Synthetic private name|synthetic-private-phone|updatedAt|full_name/,
    );
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(authorize).toHaveBeenNthCalledWith(1, client);
    expect(authorize.mock.invocationCallOrder[0]).toBeLessThan(query.mock.invocationCallOrder[1]);
    expect(authorize.mock.invocationCallOrder[1]).toBeGreaterThan(
      query.mock.invocationCallOrder[3],
    );
    expect(authorize.mock.invocationCallOrder[1]).toBeLessThan(query.mock.invocationCallOrder[4]);
  });

  test('repeated exact registration returns the existing identity', async () => {
    const first = use([[account], [], [link]]);
    const one = await registry.registerWhatsApp(owner, accountId, source);
    const second = use([[account], [], [link]]);
    const two = await registry.registerWhatsApp(owner, accountId, { ...source, names: {} });
    expect(two).toEqual(one);
    for (const script of [first, second]) {
      expect(script.query.mock.calls[2][0]).toContain(
        'ON CONFLICT (tenant_id,river_user_id,account_id,source_jid) DO NOTHING',
      );
      expect(script.query.mock.calls[3][1]).toEqual([
        owner.tenantId,
        owner.riverUserId,
        accountId,
        jid,
      ]);
    }
  });

  test.each([null, '', 'relative/source', 'nul\0'])(
    'rejects unclaimed or invalid canonical account %j',
    async (canonical) => {
      const { query, client } = use([[{ canonical_source_ref: canonical }]]);
      await expect(registry.registerWhatsApp(owner, accountId, source)).rejects.toThrow(
        'CONTACTS_SOURCE_ACCOUNT_UNVERIFIED',
      );
      expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('ROLLBACK');
      expect(query.mock.calls.some((call) => String(call[0]).includes('INSERT'))).toBe(false);
      expect(client.release).toHaveBeenCalledWith(false);
    },
  );

  test('rejects an account owned elsewhere without creating it', async () => {
    const { query } = use([[]]);
    await expect(registry.registerWhatsApp(owner, accountId, source)).rejects.toThrow(
      'WHATSAPP_ACCOUNT_NOT_FOUND',
    );
    expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('ROLLBACK');
    expect(query.mock.calls).toHaveLength(3);
  });

  test('reads an exact owner/account/JID source link without latest or identity lookups', async () => {
    const { query } = use([[account], [link]]);
    await expect(registry.readWhatsApp(owner, accountId, jid)).resolves.toMatchObject({
      contactId,
      jid,
    });
    expect(query.mock.calls[2][1]).toEqual([owner.tenantId, owner.riverUserId, accountId, jid]);
    expect(String(query.mock.calls[2][0])).not.toMatch(/ORDER BY|LIMIT|phone|name/i);
    use([[account], []]);
    await expect(registry.readWhatsApp(owner, accountId, jid)).rejects.toThrow(
      'CONTACTS_SOURCE_LINK_NOT_FOUND',
    );
  });

  test('captures a direct chat interaction with only the actual message reference and timestamp', async () => {
    const { query } = use([[account], [link], [message], [], [interaction]]);
    await expect(
      registry.addWhatsAppInteraction(owner, accountId, contactId, jid, 'message-one'),
    ).resolves.toEqual({
      interactionId,
      contactId,
      accountId,
      chatId: jid,
      messageId: 'message-one',
      timestamp: at,
      source: 'whatsapp',
      scope: 'personal',
    });
    expect(query.mock.calls[3][1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      accountId,
      jid,
      'message-one',
    ]);
    expect(query.mock.calls[3][0]).toContain('AND NOT removed');
    expect(query.mock.calls[3][0]).toContain('FOR SHARE');
    expect(query.mock.calls[3][0]).toContain("payload->'id' AS source_message_id");
    expect(query.mock.calls[3][0]).toContain("payload->'timestamp' AS source_at");
    expect(query.mock.calls[4][1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      accountId,
      jid,
      'message-one',
      contactId,
      at,
      expect.any(String),
    ]);
    expect(query.mock.calls[4][0]).not.toMatch(/payload|text|content|name|phone/i);
  });

  test.each([{ account_id: 'different-account' }, { source_jid: '999@lid' }])(
    'rejects a syntactically valid but mismatched returned link %j',
    async (change) => {
      use([[account], [{ ...link, ...change }]]);
      await expect(registry.readWhatsApp(owner, accountId, jid)).rejects.toThrow(
        'CONTACTS_SOURCE_LINK_INVALID',
      );
      const { query } = use([[account], [], [{ ...link, ...change }]]);
      await expect(registry.registerWhatsApp(owner, accountId, source)).rejects.toThrow(
        'CONTACTS_SOURCE_LINK_INVALID',
      );
      expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('ROLLBACK');
    },
  );

  test.each([{ account_id: 'different-account' }, { contact_id: randomUUID() }])(
    'rejects a mismatched selected interaction contact %j',
    async (change) => {
      const { query } = use([[account], [{ ...link, ...change }]]);
      await expect(
        registry.addWhatsAppInteraction(owner, accountId, contactId, jid, 'message-one'),
      ).rejects.toThrow('CONTACTS_SOURCE_LINK_INVALID');
      expect(
        query.mock.calls.some((call) => String(call[0]).includes('leaf_whatsapp.messages')),
      ).toBe(false);
    },
  );

  test('interaction source references are idempotent and are reverified on every call', async () => {
    use([[account], [link], [message], [], [interaction]]);
    const one = await registry.addWhatsAppInteraction(
      owner,
      accountId,
      contactId,
      jid,
      'message-one',
    );
    const { query } = use([[account], [link], [message], [], [interaction]]);
    const two = await registry.addWhatsAppInteraction(
      owner,
      accountId,
      contactId,
      jid,
      'message-one',
    );
    expect(two).toEqual(one);
    expect(query.mock.calls[4][0]).toContain(
      'ON CONFLICT (tenant_id,river_user_id,account_id,chat_id,message_id) DO NOTHING',
    );
    use([[account], [link], []]);
    await expect(
      registry.addWhatsAppInteraction(owner, accountId, contactId, jid, 'message-one'),
    ).rejects.toThrow('CONTACTS_MESSAGE_SOURCE_MISSING');
  });

  test('rejects groups, aliases, missing message IDs and invalid contact UUIDs before connecting', async () => {
    for (const [selected, chat, messageId] of [
      [contactId, '123@g.us', 'one'],
      [contactId, '123@c.us', 'one'],
      [contactId, jid, ''],
      ['', jid, 'one'],
      [contactId, jid, 'nul\0'],
    ]) {
      await expect(
        registry.addWhatsAppInteraction(owner, accountId, selected, chat, messageId),
      ).rejects.toThrow('CONTACTS_INTERACTION_INVALID');
    }
    await expect(registry.readWhatsApp(owner, accountId, '123@g.us')).rejects.toThrow(
      'CONTACTS_INVALID_JID',
    );
    expect(connect).not.toHaveBeenCalled();
  });

  test('does not equate a different direct JID with the selected contact', async () => {
    const { query } = use([[account], [link]]);
    await expect(
      registry.addWhatsAppInteraction(owner, accountId, contactId, '999@lid', 'message-one'),
    ).rejects.toThrow('CONTACTS_INTERACTION_CHAT_MISMATCH');
    expect(
      query.mock.calls.some((call) => String(call[0]).includes('leaf_whatsapp.messages')),
    ).toBe(false);
  });

  test('rejects an unregistered selected contact', async () => {
    use([[account], []]);
    await expect(
      registry.addWhatsAppInteraction(owner, accountId, contactId, jid, 'message-one'),
    ).rejects.toThrow('CONTACTS_SOURCE_LINK_NOT_FOUND');
  });

  test.each([
    { source_message_id: 'other' },
    { source_chat_id: '999@lid' },
    { source_message_id: 123 },
    { source_chat_id: 123 },
    { source_at: undefined },
    { source_at: null },
    { source_at: 'invalid' },
    { source_at: '2026-10-07T01:02:04.123456Z' },
    { source_at: '2026-10-07T01:02:03.123456789Z' },
    { at: null },
    { at: 'invalid' },
  ])('rejects invalid captured source %j without inserting', async (change) => {
    const { query } = use([[account], [link], [{ ...message, ...change }]]);
    await expect(
      registry.addWhatsAppInteraction(owner, accountId, contactId, jid, 'message-one'),
    ).rejects.toThrow('CONTACTS_MESSAGE_SOURCE_INVALID');
    expect(query.mock.calls.some((call) => String(call[0]).includes('INSERT'))).toBe(false);
  });

  test.each([
    { contact_id: randomUUID() },
    { at: '2026-10-08T00:00:00.000000Z' },
    { interaction_id: 'invalid' },
  ])('rolls back conflicting stored interaction %j', async (change) => {
    const { query } = use([[account], [link], [message], [], [{ ...interaction, ...change }]]);
    await expect(
      registry.addWhatsAppInteraction(owner, accountId, contactId, jid, 'message-one'),
    ).rejects.toThrow('CONTACTS_INTERACTION_SOURCE_CONFLICT');
    expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('ROLLBACK');
  });

  test.each(['before', 'after'])(
    'session authorization failure %s writes rolls back',
    async (when) => {
      const { query, client } = use(when === 'before' ? [] : [[account], [], [link]]);
      let checks = 0;
      const authorize = async () => {
        checks += 1;
        if (checks === (when === 'before' ? 1 : 2)) throw new FoundationError('SESSION_INVALID');
      };
      await expect(registry.registerWhatsApp(owner, accountId, source, authorize)).rejects.toThrow(
        'SESSION_INVALID',
      );
      expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('ROLLBACK');
      expect(query.mock.calls.some((call) => call[0] === 'COMMIT')).toBe(false);
      expect(client.release).toHaveBeenCalledWith(false);
    },
  );

  test('interaction authorization fails closed after its source queries and insert', async () => {
    const { query } = use([[account], [link], [message], [], [interaction]]);
    let checks = 0;
    await expect(
      registry.addWhatsAppInteraction(owner, accountId, contactId, jid, 'message-one', async () => {
        if (++checks === 2) throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('ROLLBACK');
  });

  test('propagates query failure and discards connection when rollback also fails', async () => {
    const writeError = new Error('synthetic insert failure');
    const rollbackError = new Error('synthetic rollback failure');
    const { client } = use([[account], writeError, rollbackError]);
    await expect(registry.registerWhatsApp(owner, accountId, source)).rejects.toMatchObject({
      code: 'CONTACTS_ROLLBACK_FAILED',
      errors: [writeError, rollbackError],
    });
    expect(client.release).toHaveBeenCalledWith(true);
  });

  test('propagates the actual query failure when rollback succeeds', async () => {
    const error = new Error('synthetic insert failure');
    const { query, client } = use([[account], error]);
    await expect(registry.registerWhatsApp(owner, accountId, source)).rejects.toBe(error);
    expect(query.mock.calls[query.mock.calls.length - 1][0]).toBe('ROLLBACK');
    expect(client.release).toHaveBeenCalledWith(false);
  });

  test('concurrent owners use isolated pg clients and never share source identities', async () => {
    const first = clientWith([[account], [], [link]]);
    const otherId = randomUUID();
    const second = clientWith([[account], [], [{ ...link, contact_id: otherId }]]);
    connect.mockResolvedValueOnce(first.client).mockResolvedValueOnce(second.client);
    const other = { ...owner, tenantId: 'other-tenant', riverUserId: 'other-owner' };
    const [one, two] = await Promise.all([
      registry.registerWhatsApp(owner, accountId, source),
      registry.registerWhatsApp(other, accountId, source),
    ]);
    expect(one.contactId).not.toBe(two.contactId);
    expect(first.query.mock.calls[2][1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      accountId,
      jid,
      expect.any(String),
    ]);
    expect(second.query.mock.calls[2][1]).toEqual([
      other.tenantId,
      other.riverUserId,
      accountId,
      jid,
      expect.any(String),
    ]);
    expect(first.client.release).toHaveBeenCalledTimes(1);
    expect(second.client.release).toHaveBeenCalledTimes(1);
  });

  test('the same JID on distinct accounts is never automatically merged', async () => {
    use([[account], [], [link]]);
    const first = await registry.registerWhatsApp(owner, accountId, source);
    const otherAccount = 'other-account';
    use([[account], [], [{ ...link, account_id: otherAccount, contact_id: randomUUID() }]]);
    const second = await registry.registerWhatsApp(owner, otherAccount, {
      ...source,
      accountId: otherAccount,
    });
    expect(first.contactId).not.toBe(second.contactId);
    expect(second.accountId).toBe(otherAccount);
  });

  test('pages past 100 records using timestamp and UUID ties without copying private data', async () => {
    const rows = historyRows(103);
    const first = use([[account], [link], rows.slice(0, 51), historySources(rows.slice(0, 51))]);
    const one = await registry.listWhatsAppInteractions(owner, accountId, jid);
    expect(one.items).toHaveLength(50);
    expect(one.nextCursor).toEqual(expect.any(String));
    expect(first.query.mock.calls[3][0]).toContain('LIMIT 51 FOR SHARE');
    expect(first.query.mock.calls[3][0]).toContain(
      'ORDER BY source_timestamp DESC,interaction_id DESC',
    );
    expect(first.query.mock.calls[3][1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      accountId,
      contactId,
      null,
      null,
    ]);
    expect(first.query.mock.calls[4][1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      accountId,
      jid,
      rows.slice(0, 51).map((row) => row.message_id),
    ]);
    const second = use([
      [account],
      [link],
      rows.slice(50, 101),
      historySources(rows.slice(50, 101)),
    ]);
    const two = await registry.listWhatsAppInteractions(owner, accountId, jid, one.nextCursor!);
    expect(second.query.mock.calls[3][1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      accountId,
      contactId,
      at,
      rows[49].interaction_id,
    ]);
    use([[account], [link], rows.slice(100), historySources(rows.slice(100))]);
    const three = await registry.listWhatsAppInteractions(owner, accountId, jid, two.nextCursor!);
    expect(three.items).toHaveLength(3);
    expect(three.nextCursor).toBeNull();
    expect([...one.items, ...two.items, ...three.items].map((row) => row.messageId)).toEqual(
      rows.map((row) => row.message_id),
    );
    expect(Object.keys(one.items[0]).sort()).toEqual([
      'accountId',
      'chatId',
      'contactId',
      'interactionId',
      'messageId',
      'scope',
      'source',
      'timestamp',
    ]);
    expect(first.query.mock.calls[4][0]).not.toMatch(
      /payload\s*,|payload->>'(?:text|phone|names|body)'/,
    );
  });

  test('returns a final exact-size or empty page only after account and link verification', async () => {
    const rows = historyRows(50);
    use([[account], [link], rows, historySources(rows)]);
    expect((await registry.listWhatsAppInteractions(owner, accountId, jid)).nextCursor).toBeNull();
    const { query } = use([[account], [link], []]);
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(query.mock.calls).toHaveLength(5);
    use([[account], []]);
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).rejects.toThrow(
      'CONTACTS_SOURCE_LINK_NOT_FOUND',
    );
  });

  test('rejects cursors scoped to another tenant, owner, account or contact before connecting', async () => {
    const rows = historyRows(51);
    use([[account], [link], rows, historySources(rows)]);
    const page = await registry.listWhatsAppInteractions(owner, accountId, jid);
    connect.mockClear();
    for (const [selectedOwner, selectedAccount, selectedJid] of [
      [{ ...owner, tenantId: 'foreign' }, accountId, jid],
      [{ ...owner, riverUserId: 'foreign' }, accountId, jid],
      [owner, 'foreign-account', jid],
      [owner, accountId, '999@lid'],
    ] as const) {
      await expect(
        registry.listWhatsAppInteractions(
          selectedOwner,
          selectedAccount,
          selectedJid,
          page.nextCursor!,
        ),
      ).rejects.toThrow('CONTACTS_CURSOR_INVALID');
    }
    expect(connect).not.toHaveBeenCalled();
  });

  test.each([
    '',
    'not-json',
    'a=',
    'nul\0',
    'a'.repeat(8193),
    Buffer.from('{}').toString('base64url'),
    Buffer.from(JSON.stringify({ v: 2, scope: 'f'.repeat(64), at, id: interactionId })).toString(
      'base64url',
    ),
  ])('rejects corrupt cursor %j before connecting', async (cursor) => {
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid, cursor)).rejects.toThrow(
      'CONTACTS_CURSOR_INVALID',
    );
    expect(connect).not.toHaveBeenCalled();
  });

  test('history cannot read foreign or unclaimed accounts or invalid JIDs', async () => {
    use([[]]);
    await expect(
      registry.listWhatsAppInteractions({ ...owner, riverUserId: 'foreign' }, accountId, jid),
    ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    use([[{ canonical_source_ref: null }]]);
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).rejects.toThrow(
      'CONTACTS_SOURCE_ACCOUNT_UNVERIFIED',
    );
    connect.mockClear();
    await expect(registry.listWhatsAppInteractions(owner, accountId, '123@g.us')).rejects.toThrow(
      'CONTACTS_INVALID_JID',
    );
    expect(connect).not.toHaveBeenCalled();
  });

  test.each([
    { contact_id: randomUUID() },
    { account_id: 'foreign' },
    { chat_id: '999@lid' },
    { interaction_id: 'invalid' },
    { message_id: '' },
    { at: 'invalid' },
  ])('fails the entire page on malformed returned interaction %j', async (change) => {
    const rows = historyRows(1);
    const { query } = use([[account], [link], [{ ...rows[0], ...change }], historySources(rows)]);
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).rejects.toThrow(
      'CONTACTS_INTERACTION_SOURCE_INVALID',
    );
    expect(query.mock.calls[query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
  });

  test.each([
    { removed: true },
    { removed: null },
    { source_message_id: null },
    { source_message_id: 'other-message' },
    { source_chat_id: '999@lid' },
    { chat_id: '999@lid' },
    { source_at: null },
    { source_at: 'invalid' },
    { source_at: '2026-10-07T01:02:03.123457Z' },
    { at: '2026-10-07T01:02:03.123457Z' },
  ])('fails history on removed or inconsistent captured source %j', async (change) => {
    const rows = historyRows(1);
    const { query } = use([[account], [link], rows, [{ ...historySources(rows)[0], ...change }]]);
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).rejects.toThrow(
      'CONTACTS_INTERACTION_SOURCE_INVALID',
    );
    expect(query.mock.calls[query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
  });

  test('validates the lookahead record instead of skipping its removed source', async () => {
    const rows = historyRows(51);
    const captured = historySources(rows);
    captured[50].removed = true;
    use([[account], [link], rows, captured]);
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).rejects.toThrow(
      'CONTACTS_INTERACTION_SOURCE_INVALID',
    );
  });

  test('rejects a numeric payload ID instead of coercing it to the registered message ID', async () => {
    const rows = historyRows(1).map((row) => ({ ...row, message_id: '123' }));
    const captured = historySources(rows).map((row) => ({ ...row, source_message_id: 123 }));
    const { query } = use([[account], [link], rows, captured]);
    await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).rejects.toThrow(
      'CONTACTS_INTERACTION_SOURCE_INVALID',
    );
    expect(query.mock.calls[4][0]).toContain("payload->'id' AS source_message_id");
  });

  test.each(['missing', 'duplicate', 'unordered'])(
    'fails closed on %s returned references',
    async (kind) => {
      const rows = historyRows(2);
      const captured = historySources(rows);
      if (kind === 'missing') captured.pop();
      if (kind === 'duplicate') captured[1] = captured[0];
      if (kind === 'unordered') rows.reverse();
      use([[account], [link], rows, captured]);
      await expect(registry.listWhatsAppInteractions(owner, accountId, jid)).rejects.toThrow(
        'CONTACTS_INTERACTION_SOURCE_INVALID',
      );
    },
  );

  test('compares offset payload timestamps without losing microseconds', async () => {
    const rows = historyRows(1);
    const captured = historySources(rows);
    captured[0].source_at = '2026-10-07T09:02:03.123456+08:00';
    use([[account], [link], rows, captured]);
    expect((await registry.listWhatsAppInteractions(owner, accountId, jid)).items).toHaveLength(1);
  });

  test('late history authorization failure rolls back and releases without exposing a page', async () => {
    const rows = historyRows(1);
    const { query, client } = use([[account], [link], rows, historySources(rows)]);
    const authorize = jest.fn(async () => {
      if (authorize.mock.calls.length === 2) throw new FoundationError('SESSION_INVALID');
    });
    await expect(
      registry.listWhatsAppInteractions(owner, accountId, jid, undefined, authorize),
    ).rejects.toThrow('SESSION_INVALID');
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
    expect(query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false);
    expect(client.release).toHaveBeenCalledWith(false);
  });
});

const describePostgres = process.env.LEAF_CONTACTS_PG_TEST === '1' ? describe : describe.skip;

describePostgres('Contacts foundation in explicitly isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    connectionTimeoutMillis: 1500,
    max: 4,
  });
  const registry = new ContactsRegistry(pool);
  const store = new WhatsAppStore(pool);
  let verified = false;
  let binding: WhatsAppBinding;
  let selected: WhatsAppContact;

  beforeAll(async () => {
    const result = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (
      result.rows.length !== 1 ||
      result.rows[0].database !== 'leaf_foundation_test' ||
      result.rows[0].role !== 'leaf_test'
    )
      throw new Error('CONTACTS_TEST_REQUIRES_ISOLATED_DATABASE');
    verified = true;
    await store.bootstrap();
    await registry.bootstrap();
  });

  beforeEach(async () => {
    if (!verified) throw new Error('CONTACTS_TEST_DATABASE_NOT_VERIFIED');
    const key = randomUUID();
    binding = {
      tenantId: `contacts-registry-test-${key}`,
      riverUserId: 'synthetic-contacts-owner',
      accountId: randomUUID(),
      label: 'Synthetic Contacts test account',
      storePath: `C:\\synthetic-contacts-test\\${key}`,
      timeZone: 'Asia/Singapore',
    };
    selected = { ...source, accountId: binding.accountId };
    await store.ensureAccount(binding, 'off');
    await store.claimSource(binding, binding.accountId, `${binding.storePath}\\wacli.db`);
  });

  afterEach(async () => {
    if (verified && binding) {
      await pool.query(
        'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2',
        [binding.tenantId, binding.riverUserId],
      );
      const remaining = await pool.query<{ count: string }>(
        `SELECT (SELECT count(*) FROM leaf_contacts.contacts WHERE tenant_id=$1)::text AS count`,
        [binding.tenantId],
      );
      if (remaining.rows.length !== 1 || remaining.rows[0].count !== '0')
        throw new Error('CONTACTS_TEST_CONTACT_CLEANUP_FAILED');
      const interactions = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM leaf_contacts.interactions WHERE tenant_id=$1',
        [binding.tenantId],
      );
      if (interactions.rows.length !== 1 || interactions.rows[0].count !== '0')
        throw new Error('CONTACTS_TEST_INTERACTION_CLEANUP_FAILED');
    }
  });
  afterAll(async () => {
    await pool.end();
  });

  async function captureMessage() {
    await store.capture(binding, binding.accountId, {
      sourceCursor: 0,
      removals: [],
      messages: [
        {
          id: 'message-one',
          chatId: jid,
          timestamp: '2026-10-07T01:02:03.123Z',
          fromMe: false,
          text: 'Synthetic private message content',
        },
      ],
    });
  }

  test('concurrent exact registrations dedupe to one UUID and bootstrap is additive', async () => {
    await registry.bootstrap();
    const registered = await Promise.all(
      Array.from({ length: 4 }, () =>
        registry.registerWhatsApp(binding, binding.accountId, selected),
      ),
    );
    expect(new Set(registered.map((entry) => entry.contactId)).size).toBe(1);
    const rows = await pool.query('SELECT * FROM leaf_contacts.contacts WHERE tenant_id=$1', [
      binding.tenantId,
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(Object.keys(rows.rows[0]).sort()).toEqual([
      'account_id',
      'contact_id',
      'river_user_id',
      'source_jid',
      'tenant_id',
    ]);
    await expect(registry.readWhatsApp(binding, binding.accountId, jid)).resolves.toEqual(
      registered[0],
    );
  });

  test('cross-tenant/cross-user ownership is denied and distinct accounts are not merged', async () => {
    const original = await registry.registerWhatsApp(binding, binding.accountId, selected);
    for (const other of [
      { ...binding, tenantId: `${binding.tenantId}-other` },
      { ...binding, riverUserId: 'other-owner' },
    ]) {
      await expect(registry.registerWhatsApp(other, binding.accountId, selected)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      await expect(registry.readWhatsApp(other, binding.accountId, jid)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
    }
    const second = {
      ...binding,
      accountId: randomUUID(),
      storePath: `${binding.storePath}-second`,
    };
    await store.ensureAccount(second, 'off');
    await store.claimSource(second, second.accountId, `${second.storePath}\\wacli.db`);
    const other = await registry.registerWhatsApp(second, second.accountId, {
      ...selected,
      accountId: second.accountId,
    });
    expect(original.contactId).not.toBe(other.contactId);
    await expect(registry.readWhatsApp(binding, binding.accountId, '999@lid')).rejects.toThrow(
      'CONTACTS_SOURCE_LINK_NOT_FOUND',
    );
  });

  test('canonical source claim is mandatory even when the account exists', async () => {
    await pool.query(
      'UPDATE leaf_whatsapp.accounts SET canonical_source_ref=NULL WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
      [binding.tenantId, binding.riverUserId, binding.accountId],
    );
    await expect(registry.registerWhatsApp(binding, binding.accountId, selected)).rejects.toThrow(
      'CONTACTS_SOURCE_ACCOUNT_UNVERIFIED',
    );
    const count = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_contacts.contacts WHERE tenant_id=$1',
      [binding.tenantId],
    );
    expect(count.rows[0].count).toBe('0');
  });

  test('a revoked session rolls back registration after SQL writes', async () => {
    let checks = 0;
    await expect(
      registry.registerWhatsApp(binding, binding.accountId, selected, async (client) => {
        expect(client).toHaveProperty('query');
        if (++checks === 2) throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toThrow('SESSION_INVALID');
    const count = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_contacts.contacts WHERE tenant_id=$1',
      [binding.tenantId],
    );
    expect(count.rows[0].count).toBe('0');
  });

  test('interaction UUIDs dedupe concurrently and preserve only exact captured source metadata', async () => {
    const registered = await registry.registerWhatsApp(binding, binding.accountId, selected);
    await captureMessage();
    const entries = await Promise.all(
      Array.from({ length: 4 }, () =>
        registry.addWhatsAppInteraction(
          binding,
          binding.accountId,
          registered.contactId,
          jid,
          'message-one',
        ),
      ),
    );
    expect(new Set(entries.map((entry) => entry.interactionId)).size).toBe(1);
    expect(entries[0].timestamp).toBe('2026-10-07T01:02:03.123000Z');
    const rows = await pool.query('SELECT * FROM leaf_contacts.interactions WHERE tenant_id=$1', [
      binding.tenantId,
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(Object.keys(rows.rows[0]).sort()).toEqual([
      'account_id',
      'chat_id',
      'contact_id',
      'interaction_id',
      'message_id',
      'river_user_id',
      'source_timestamp',
      'tenant_id',
    ]);
    expect(JSON.stringify(rows.rows)).not.toContain('Synthetic private message content');
  });

  test('missing/removed messages and unrelated direct chats cannot create interactions', async () => {
    const registered = await registry.registerWhatsApp(binding, binding.accountId, selected);
    await expect(
      registry.addWhatsAppInteraction(
        binding,
        binding.accountId,
        registered.contactId,
        jid,
        'message-one',
      ),
    ).rejects.toThrow('CONTACTS_MESSAGE_SOURCE_MISSING');
    await expect(
      registry.addWhatsAppInteraction(
        binding,
        binding.accountId,
        registered.contactId,
        '999@lid',
        'message-one',
      ),
    ).rejects.toThrow('CONTACTS_INTERACTION_CHAT_MISMATCH');
    await captureMessage();
    await registry.addWhatsAppInteraction(
      binding,
      binding.accountId,
      registered.contactId,
      jid,
      'message-one',
    );
    await store.capture(binding, binding.accountId, {
      messages: [],
      removals: [{ chatId: jid, messageId: 'message-one' }],
      sourceCursor: 1,
    });
    await expect(
      registry.addWhatsAppInteraction(
        binding,
        binding.accountId,
        registered.contactId,
        jid,
        'message-one',
      ),
    ).rejects.toThrow('CONTACTS_MESSAGE_SOURCE_MISSING');
    await expect(registry.readWhatsApp(binding, binding.accountId, jid)).resolves.toEqual(
      registered,
    );
  });

  test('session fencing rolls back an interaction while preserving its contact', async () => {
    const registered = await registry.registerWhatsApp(binding, binding.accountId, selected);
    await captureMessage();
    let checks = 0;
    await expect(
      registry.addWhatsAppInteraction(
        binding,
        binding.accountId,
        registered.contactId,
        jid,
        'message-one',
        async () => {
          if (++checks === 2) throw new FoundationError('SESSION_INVALID');
        },
      ),
    ).rejects.toThrow('SESSION_INVALID');
    const count = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_contacts.interactions WHERE tenant_id=$1',
      [binding.tenantId],
    );
    expect(count.rows[0].count).toBe('0');
    await expect(registry.readWhatsApp(binding, binding.accountId, jid)).resolves.toEqual(
      registered,
    );
  });
});
