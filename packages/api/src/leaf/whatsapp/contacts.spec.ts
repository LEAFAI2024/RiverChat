import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import type { WhatsAppBinding } from './types';
import {
  readWhatsAppContactsSource,
  readWhatsAppContactSource,
  readWhatsAppContactNames,
  readWhatsAppContactIds,
  resolveWhatsAppContactName,
  withWhatsAppContactsSnapshot,
} from './contacts';

describe('WhatsApp contacts from real read-only SQLite', () => {
  let directory: string;
  let path: string;
  let database: DatabaseSync;
  let binding: WhatsAppBinding;
  const jid = '60111111111@s.whatsapp.net';
  const lid = '90111111111@lid';
  const deviceLid = '90111111111:2@lid';
  const updated = 1791252000;
  const read = (query?: string, cursor?: string) =>
    readWhatsAppContactsSource(path, binding, query, cursor);

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-contacts-'));
    path = join(directory, 'wacli.db');
    database = new DatabaseSync(path);
    database.exec(`
      CREATE TABLE contacts (jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,full_name TEXT,
        first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER);
      CREATE TABLE contact_aliases (jid TEXT PRIMARY KEY,alias TEXT NOT NULL,notes TEXT,updated_at INTEGER NOT NULL);`);
    binding = {
      tenantId: 'contacts-test',
      riverUserId: 'synthetic-owner',
      accountId: 'synthetic-account',
      label: 'Fixture',
      storePath: directory,
      timeZone: 'Asia/Singapore',
    };
  });
  afterEach(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  function insert(id = jid, name: string | null = 'Synthetic name', phone: string | null = null) {
    database
      .prepare('INSERT INTO contacts(jid,full_name,phone,updated_at) VALUES(?,?,?,?)')
      .run(id, name, phone, updated);
  }

  test('keeps raw names and chooses alias then system/full/push/business/first', () => {
    insert();
    database
      .prepare('UPDATE contacts SET system_name=?,push_name=?,business_name=?,first_name=?')
      .run('  System  ', 'Push', 'Business', 'First');
    database
      .prepare('INSERT INTO contact_aliases VALUES(?,?,?,?)')
      .run(jid, '  Local alias  ', 'Private notes', updated + 60);
    const contact = read().items[0];
    expect(contact).toEqual({
      id: jid,
      accountId: binding.accountId,
      source: 'whatsapp',
      scope: 'personal',
      names: {
        alias: '  Local alias  ',
        system_name: '  System  ',
        full_name: 'Synthetic name',
        push_name: 'Push',
        business_name: 'Business',
        first_name: 'First',
      },
      displayName: '  Local alias  ',
      nameSource: 'alias',
      updatedAt: new Date((updated + 60) * 1000).toISOString(),
    });
    expect(JSON.stringify(contact)).not.toContain('Private notes');
    expect(JSON.stringify(contact)).not.toContain(directory);
    const names = { ...contact.names };
    for (const source of [
      'alias',
      'system_name',
      'full_name',
      'push_name',
      'business_name',
      'first_name',
    ] as const) {
      expect(resolveWhatsAppContactName(names).nameSource).toBe(source);
      names[source] = '  ';
    }
    expect(resolveWhatsAppContactName(names)).toEqual({});
  });

  test('retains exact identities and never manufactures an LID phone or merges matching names', () => {
    insert(jid, 'Same name', '+60 111-111-111');
    insert(lid, 'Same name', '90111111111');
    insert('120363001001@g.us', 'Group metadata');
    const contacts = read().items;
    expect(contacts.map((item) => item.id)).toEqual([jid, lid]);
    expect(contacts[0].phone).toBe('+60 111-111-111');
    expect(contacts[1]).not.toHaveProperty('phone');
  });

  test('authorizes only exact personal JIDs present in this SQLite account contact table', () => {
    const contact = '60222222222@s.whatsapp.net';
    const unknown = '60333333333@s.whatsapp.net';
    insert(contact);
    expect(readWhatsAppContactIds(path, [contact, unknown, '120363@g.us', contact])).toEqual(
      new Set([contact]),
    );

    const otherDirectory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-contacts-other-'));
    const otherDatabase = new DatabaseSync(join(otherDirectory, 'wacli.db'));
    try {
      otherDatabase.exec('CREATE TABLE contacts (jid TEXT PRIMARY KEY)');
      expect(readWhatsAppContactIds(join(otherDirectory, 'wacli.db'), [contact])).toEqual(
        new Set(),
      );
    } finally {
      otherDatabase.close();
      rmSync(otherDirectory, { recursive: true, force: true });
    }
  });

  test('excludes device LID addresses from direct contacts without inventing phone identities', () => {
    insert(deviceLid, 'Device LID name', '90111111111');
    expect(read().items).toEqual([]);
    expect(readWhatsAppContactNames(database, [deviceLid])).toEqual(new Map());
    expect(() => readWhatsAppContactSource(path, binding.accountId, deviceLid)).toThrow(
      'WHATSAPP_CONTACT_ID_INVALID',
    );
    insert(lid, 'Canonical LID name');
    expect(read().items.map((item) => item.id)).toEqual([lid]);
    expect(read().items[0].displayName).toBe('Canonical LID name');
  });

  test.each(['123@lid', ' 6011@s.whatsapp.net ', '12-34@g.us', '123@C.US'])(
    'skips technical name %j while preserving raw provenance and JSON roundtrip',
    (technical) => {
      insert(jid, 'Human full name');
      database
        .prepare('INSERT INTO contact_aliases VALUES(?,?,NULL,?)')
        .run(jid, technical, updated);
      database.prepare('UPDATE contacts SET system_name=?').run('Human system name');
      const contact = JSON.parse(JSON.stringify(read().items[0]));
      expect(contact.names.alias).toBe(technical);
      expect(contact.displayName).toBe('Human system name');
      expect(contact.nameSource).toBe('system_name');
      database.prepare('UPDATE contacts SET system_name=?').run(technical);
      expect(read().items[0].nameSource).toBe('full_name');
      database.prepare('UPDATE contacts SET full_name=?').run(technical);
      expect(read().items[0]).not.toHaveProperty('displayName');
      expect(read().items[0]).not.toHaveProperty('nameSource');
      expect(readWhatsAppContactNames(database, [jid]).get(jid)).toEqual({});
    },
  );

  test('async snapshot closes on callback failure without misclassifying a PostgreSQL failure', async () => {
    const failure = new Error('Synthetic external database failure');
    await expect(
      withWhatsAppContactsSnapshot(path, async (source) => {
        readWhatsAppContactNames(source, []);
        throw failure;
      }),
    ).rejects.toBe(failure);
    database.exec('BEGIN EXCLUSIVE; COMMIT');
  });

  test('traverses every page beyond 1000 contacts including unnamed contacts', () => {
    const statement = database.prepare('INSERT INTO contacts(jid,updated_at) VALUES(?,?)');
    database.exec('BEGIN');
    for (let index = 0; index < 1201; index++)
      statement.run(`${60000000000 + index}@s.whatsapp.net`, updated);
    database.exec('COMMIT');
    let cursor: string | undefined;
    const ids: string[] = [];
    let pages = 0;
    do {
      const page = read(undefined, cursor);
      expect(page.items.length).toBeLessThanOrEqual(100);
      expect(Number.isFinite(Date.parse(page.sourceReadAt))).toBe(true);
      expect(page.items.every((item) => item.displayName === undefined)).toBe(true);
      ids.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor !== undefined);
    expect(ids).toHaveLength(1201);
    expect(new Set(ids).size).toBe(1201);
    expect(pages).toBe(13);
  });

  test.each([
    'alias',
    'system_name',
    'full_name',
    'push_name',
    'business_name',
    'first_name',
  ] as const)('searches %s even when hidden by another name', (field) => {
    insert();
    if (field === 'alias')
      database
        .prepare('INSERT INTO contact_aliases VALUES(?,?,NULL,?)')
        .run(jid, 'ÉLODIE 中文 50%_done', updated);
    else database.prepare(`UPDATE contacts SET ${field}=?`).run('ÉLODIE 中文 50%_done');
    expect(read('élodie').items.map((item) => item.id)).toEqual([jid]);
    expect(read('中文').items.map((item) => item.id)).toEqual([jid]);
    expect(read('50%_done').items.map((item) => item.id)).toEqual([jid]);
    expect(read("' OR 1=1 --").items).toEqual([]);
  });

  test('searches explicit phones and hides unidentifiable LIDs without treating their digits as phones', () => {
    insert(jid, null, '+60 (111) 111-111');
    insert('60123456789@s.whatsapp.net', null, null);
    insert(lid, null, null);
    expect(read('+60111111111').items.map((item) => item.id)).toEqual([jid]);
    expect(read('+60 1234-56789').items.map((item) => item.id)).toEqual([
      '60123456789@s.whatsapp.net',
    ]);
    expect(read('123 456 789').items.map((item) => item.id)).toEqual([
      '60123456789@s.whatsapp.net',
    ]);
    expect(read(lid).items).toEqual([]);
    expect(read('+90 111 111 111').items).toEqual([]);
    expect(read('90111111111').items).toEqual([]);
    database
      .prepare('UPDATE contacts SET full_name=?,phone=? WHERE jid=?')
      .run(lid, '90111111111', lid);
    expect(read('90111111111').items).toEqual([]);
    expect(read('+90 111 111 111').items).toEqual([]);
    expect(read(lid).items).toEqual([]);
    database
      .prepare('UPDATE contacts SET system_name=? WHERE jid=?')
      .run('Person 90111111111', lid);
    expect(read('90111111111').items.map((item) => item.id)).toEqual([lid]);
    expect(read().items.map((item) => item.id)).toEqual([jid, '60123456789@s.whatsapp.net', lid]);
  });

  test('binds the opaque cursor to account, owner, tenant, source and query', () => {
    const statement = database.prepare(
      'INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)',
    );
    for (let index = 0; index < 101; index++)
      statement.run(`${60000000000 + index}@s.whatsapp.net`, 'Needle', updated);
    const cursor = read('Needle').nextCursor!;
    expect(read('Needle', cursor).items).toHaveLength(1);
    expect(() => read('Other', cursor)).toThrow('WHATSAPP_CURSOR_INVALID');
    for (const field of ['accountId', 'riverUserId', 'tenantId'] as const) {
      expect(() =>
        readWhatsAppContactsSource(path, { ...binding, [field]: 'other' }, 'Needle', cursor),
      ).toThrow('WHATSAPP_CURSOR_INVALID');
    }
    for (const value of [
      '',
      '!',
      `${cursor}=`,
      Buffer.from('{}').toString('base64url'),
      'a'.repeat(4097),
    ])
      expect(() => read('Needle', value)).toThrow('WHATSAPP_CURSOR_INVALID');
  });

  test('supports sources without aliases but rejects incomplete alias schema', () => {
    insert();
    database.exec('DROP TABLE contact_aliases');
    expect(read().items[0].nameSource).toBe('full_name');
    database.exec('CREATE TABLE contact_aliases(jid TEXT,alias TEXT)');
    expect(read).toThrow('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  });
  test.each(['jid', 'phone', 'system_name', 'updated_at'])(
    'rejects missing contacts.%s rather than returning an empty success',
    (column) => {
      if (column === 'jid') database.exec('DROP TABLE contacts');
      else database.exec(`ALTER TABLE contacts DROP COLUMN ${column}`);
      expect(read).toThrow('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    },
  );
  test.each([null, -1, 1.5, 'invalid', Number.MAX_SAFE_INTEGER])(
    'rejects invalid freshness %j',
    (timestamp) => {
      insert();
      database.prepare('UPDATE contacts SET updated_at=?').run(timestamp);
      expect(read).toThrow('WHATSAPP_CONTACT_SOURCE_INVALID');
    },
  );
  test('rejects invalid contact names, alias timestamps and direct identities', () => {
    insert();
    database.prepare('UPDATE contacts SET full_name=?').run('bad\0name');
    expect(read).toThrow('WHATSAPP_CONTACT_SOURCE_INVALID');
    database.prepare('UPDATE contacts SET full_name=NULL').run();
    database.prepare('INSERT INTO contact_aliases VALUES(?,?,NULL,?)').run(jid, 'Alias', -1);
    expect(read).toThrow('WHATSAPP_CONTACT_SOURCE_INVALID');
    database.exec('DELETE FROM contact_aliases');
    database.prepare('UPDATE contacts SET jid=?').run('malformed@s.whatsapp.net');
    expect(read).toThrow('WHATSAPP_CONTACT_SOURCE_INVALID');
  });
  test('rejects embedded NUL phones and duplicate alias joins at the SQL boundary', () => {
    insert();
    database.prepare('UPDATE contacts SET phone=?').run('6011\0truncated');
    expect(read).toThrow('WHATSAPP_CONTACT_SOURCE_INVALID');
    database.prepare('UPDATE contacts SET phone=NULL').run();
    database.exec(
      'DROP TABLE contact_aliases; CREATE TABLE contact_aliases(jid TEXT,alias TEXT,updated_at INTEGER)',
    );
    const alias = database.prepare('INSERT INTO contact_aliases VALUES(?,?,?)');
    alias.run(jid, 'First alias', updated);
    alias.run(jid, 'Second alias', updated);
    expect(read).toThrow('WHATSAPP_CONTACT_SOURCE_INVALID');
    expect(() => readWhatsAppContactNames(database, [jid])).toThrow(
      'WHATSAPP_CONTACT_SOURCE_INVALID',
    );
  });
  test('exact lookup distinguishes an absent contact from a nameless verified one', () => {
    insert(jid, null);
    expect(readWhatsAppContactSource(path, binding.accountId, jid)).not.toHaveProperty(
      'displayName',
    );
    expect(() => readWhatsAppContactSource(path, binding.accountId, lid)).toThrow(
      'WHATSAPP_CONTACT_NOT_FOUND',
    );
    expect(() => readWhatsAppContactSource(path, binding.accountId, '1@g.us')).toThrow(
      'WHATSAPP_CONTACT_ID_INVALID',
    );
  });
  test('batch names use one SQLite connection and exact JIDs; missing contacts remain absent', () => {
    insert();
    const names = readWhatsAppContactNames(database, [jid, jid, lid, '1@g.us']);
    expect(names.size).toBe(1);
    expect(names.get(jid)?.displayName).toBe('Synthetic name');
    expect(names.has(lid)).toBe(false);
  });
  test('batch display retains sourced PN phone separately without promoting opaque LID phone', () => {
    insert(jid, null, '+60 199-888-777');
    insert(lid, lid, '90111111111');
    const names = readWhatsAppContactNames(database, [jid, lid]);
    expect(names.get(jid)).toEqual({ phone: '+60 199-888-777' });
    expect(names.get(lid)).toEqual({});
    expect(read().items.find((item) => item.id === jid)).not.toHaveProperty('displayName');
    database.prepare('UPDATE contacts SET phone=? WHERE jid=?').run('6019\0truncated', jid);
    expect(() => readWhatsAppContactNames(database, [jid])).toThrow(
      'WHATSAPP_CONTACT_SOURCE_INVALID',
    );
  });
  test('reports source absence and writer contention, then releases the failed read lock', () => {
    expect(() => readWhatsAppContactsSource(join(directory, 'absent.db'), binding)).toThrow(
      'WHATSAPP_SOURCE_UNAVAILABLE',
    );
    database.exec('BEGIN EXCLUSIVE');
    try {
      expect(read).toThrow('WHATSAPP_SOURCE_READ_FAILED');
    } finally {
      database.exec('ROLLBACK');
    }
    insert();
    expect(read().items).toHaveLength(1);
  });
});
