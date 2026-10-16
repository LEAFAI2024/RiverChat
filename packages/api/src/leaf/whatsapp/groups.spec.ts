import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { readWhatsAppGroupSource } from './groups';

describe('WhatsApp group metadata from a real read-only SQLite snapshot', () => {
  let directory: string;
  let path: string;
  let database: DatabaseSync;
  const jid = '120363001001@g.us';
  const otherGroup = '120363002002@g.us';
  const member = '60111111111@s.whatsapp.net';
  const lid = '90111111111@lid';
  const updated = 1791252000;
  const read = () => readWhatsAppGroupSource(path, jid);

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-group-'));
    path = join(directory, 'wacli.db');
    database = new DatabaseSync(path);
    database.exec(`
      CREATE TABLE groups (jid TEXT PRIMARY KEY,name TEXT,owner_jid TEXT,created_ts INTEGER,
        is_parent INTEGER,linked_parent_jid TEXT,left_at INTEGER,updated_at INTEGER);
      CREATE TABLE group_participants (group_jid TEXT,user_jid TEXT,role TEXT,updated_at INTEGER,
        PRIMARY KEY (group_jid,user_jid));
      CREATE TABLE contacts (jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,full_name TEXT,
        first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER);`);
    database
      .prepare('INSERT INTO groups(jid,name,owner_jid,updated_at) VALUES(?,?,?,?)')
      .run(jid, 'Synthetic group', member, updated);
  });
  afterEach(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function participant(id: string, role: string, timestamp = updated, group = jid) {
    database
      .prepare('INSERT INTO group_participants VALUES(?,?,?,?)')
      .run(group, id, role, timestamp);
  }

  test('uses exact contact joins and group roles, retaining the source strings and oldest freshness bound', () => {
    participant(member, 'member', updated - 60);
    participant(lid, 'admin', updated + 60);
    participant('60122222222@s.whatsapp.net', 'superadmin');
    participant(member, 'superadmin', updated + 120, otherGroup);
    participant('60199999999@s.whatsapp.net', 'admin', updated, otherGroup);
    database
      .prepare('INSERT INTO contacts(jid,full_name,push_name,updated_at) VALUES(?,?,?,?)')
      .run(member, '  Synthetic exact full name  ', 'Synthetic push name', updated);
    database
      .prepare('INSERT INTO contacts(jid,full_name,push_name,updated_at) VALUES(?,?,?,?)')
      .run(lid, '   ', 'Synthetic LID contact', updated);
    database
      .prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)')
      .run('60199999999@s.whatsapp.net', 'Other group only', updated);
    const result = read();
    expect(result).toEqual({
      id: jid,
      name: 'Synthetic group',
      ownerId: member,
      updatedAt: new Date(updated * 1000).toISOString(),
      participantsUpdatedAt: new Date((updated - 60) * 1000).toISOString(),
      participants: [
        { id: member, role: 'member', name: '  Synthetic exact full name  ' },
        { id: '60122222222@s.whatsapp.net', role: 'superadmin' },
        { id: lid, role: 'admin', name: 'Synthetic LID contact' },
      ],
      source: 'local_wacli_store',
    });
    expect(result).not.toHaveProperty('memberCount');
    expect(result).not.toHaveProperty('complete');
    expect(result).not.toHaveProperty('isAdmin');
    expect(JSON.stringify(result)).not.toContain('Other group only');
    expect(JSON.stringify(result)).not.toContain(directory);
    expect(
      database
        .prepare('SELECT role FROM group_participants WHERE group_jid=? AND user_jid=?')
        .get(jid, member)?.role,
    ).toBe('member');
  });

  test('omits absent or blank names, owner and participant freshness without inventing authority', () => {
    database.prepare('UPDATE groups SET name=?,owner_jid=? WHERE jid=?').run('  ', '', jid);
    expect(read()).toEqual({
      id: jid,
      updatedAt: new Date(updated * 1000).toISOString(),
      participants: [],
      source: 'local_wacli_store',
    });
    participant(member, 'member');
    database
      .prepare(
        'INSERT INTO contacts(jid,phone,full_name,push_name,first_name,business_name,system_name) VALUES(?,?,?,?,?,?,?)',
      )
      .run(member, '60111111111', ' ', null, '', '\t', null);
    expect(read().participants).toEqual([{ id: member, role: 'member', name: '60111111111' }]);
    database.prepare('UPDATE contacts SET phone=NULL WHERE jid=?').run(member);
    expect(read().participants).toEqual([{ id: member, role: 'member' }]);
  });

  test.each(['full_name', 'push_name', 'business_name', 'system_name', 'first_name'])(
    'accepts a nonblank exact %s contact source',
    (field) => {
      participant(member, 'member');
      database
        .prepare(`INSERT INTO contacts(jid,${field}) VALUES(?,?)`)
        .run(member, 'Synthetic source name');
      expect(read().participants).toEqual([
        { id: member, role: 'member', name: 'Synthetic source name' },
      ]);
    },
  );

  test('does not fuzzy-match another domain or a contact phone field', () => {
    participant(lid, 'member');
    database
      .prepare('INSERT INTO contacts(jid,phone,full_name) VALUES(?,?,?)')
      .run('90111111111@s.whatsapp.net', '90111111111', 'Unrelated same local part');
    expect(read().participants).toEqual([{ id: lid, role: 'member' }]);
  });

  test('uses current alias then system name before full name without changing group metadata', () => {
    participant(member, 'member');
    database
      .prepare('INSERT INTO contacts(jid,system_name,full_name) VALUES(?,?,?)')
      .run(member, 'Current system name', 'Historical full name');
    expect(read().participants[0].name).toBe('Current system name');
    database.exec(
      'CREATE TABLE contact_aliases(jid TEXT PRIMARY KEY,alias TEXT,updated_at INTEGER)',
    );
    database
      .prepare('INSERT INTO contact_aliases VALUES(?,?,?)')
      .run(member, 'Current alias', updated);
    expect(read().participants[0].name).toBe('Current alias');
    expect(read().name).toBe('Synthetic group');
    database.prepare('UPDATE contact_aliases SET alias=?').run('Renamed alias');
    expect(read().participants[0].name).toBe('Renamed alias');
  });

  test('has no artificial total participant cap', () => {
    const insert = database.prepare('INSERT INTO group_participants VALUES(?,?,?,?)');
    database.exec('BEGIN');
    for (let index = 0; index < 1201; index++)
      insert.run(jid, `${60000000000 + index}@s.whatsapp.net`, 'member', updated);
    database.exec('COMMIT');
    expect(read().participants).toHaveLength(1201);
  });

  test.each(['groups', 'group_participants', 'contacts'])(
    'fails closed for a missing %s table',
    (table) => {
      database.exec(`DROP TABLE ${table}`);
      expect(read).toThrow('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    },
  );
  test.each([
    ['groups', 'updated_at'],
    ['groups', 'owner_jid'],
    ['group_participants', 'role'],
    ['group_participants', 'updated_at'],
    ['contacts', 'push_name'],
    ['contacts', 'system_name'],
  ])('fails closed for missing %s.%s', (table, column) => {
    database.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    expect(read).toThrow('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  });
  test.each(['owner', '', 'unknown', 'Admin'])(
    'rejects unsupported participant role %j',
    (role) => {
      participant(member, role);
      expect(read).toThrow('WHATSAPP_GROUP_SOURCE_INVALID');
    },
  );
  test.each([null, -1, 1.5, 'bad', Number.MAX_SAFE_INTEGER])(
    'rejects invalid group timestamp %j',
    (timestamp) => {
      database.prepare('UPDATE groups SET updated_at=? WHERE jid=?').run(timestamp, jid);
      expect(read).toThrow('WHATSAPP_GROUP_SOURCE_INVALID');
    },
  );
  test('rejects invalid participant timestamps instead of fabricating freshness', () => {
    participant(member, 'member');
    database.prepare('UPDATE group_participants SET updated_at=NULL WHERE group_jid=?').run(jid);
    expect(read).toThrow('WHATSAPP_GROUP_SOURCE_INVALID');
  });
  test('does not create a missing source and releases a read lock after a failure', () => {
    expect(() => readWhatsAppGroupSource(join(directory, 'absent.db'), jid)).toThrow(
      'WHATSAPP_SOURCE_UNAVAILABLE',
    );
    participant(member, 'unknown');
    expect(read).toThrow('WHATSAPP_GROUP_SOURCE_INVALID');
    database.exec("BEGIN EXCLUSIVE; UPDATE group_participants SET role='member'; COMMIT");
    expect(read().participants[0].role).toBe('member');
  });
  test('returns explicit not-found for an absent exact group', () => {
    expect(() => readWhatsAppGroupSource(path, otherGroup)).toThrow('WHATSAPP_GROUP_NOT_FOUND');
  });
  test.each([
    '60111111111@s.whatsapp.net',
    '1@lid',
    'status@broadcast',
    'fake@g.us',
    '1@g.us.extra',
    ' 1@g.us',
    '1@g.us\n',
    "1' OR 1=1 --@g.us",
  ])('rejects non-group or malformed JID %j before opening the database', (id) => {
    expect(() => readWhatsAppGroupSource(join(directory, 'absent.db'), id)).toThrow(
      'WHATSAPP_GROUP_ID_INVALID',
    );
  });
  test('supports an exact legacy numeric group JID', () => {
    database.prepare('UPDATE groups SET jid=? WHERE jid=?').run('60111111111-1234567890@g.us', jid);
    expect(readWhatsAppGroupSource(path, '60111111111-1234567890@g.us').id).toBe(
      '60111111111-1234567890@g.us',
    );
  });
});
