import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { inventoryWhatsAppOfflineSnapshot } from './snapshot';

describe('offline WhatsApp SQLite inventory', () => {
  let directory: string;
  let filename: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'leaf-wa-snapshot-test-'));
    filename = join(directory, 'source.db');
    const database = new DatabaseSync(filename);
    database.exec(
      "CREATE TABLE contacts (jid TEXT); INSERT INTO contacts VALUES ('private-contact')",
    );
    database.close();
  });
  afterEach(() => {
    if (
      dirname(resolve(directory)) !== realpathSync(tmpdir()) ||
      !basename(directory).startsWith('leaf-wa-snapshot-test-')
    )
      throw new Error('SNAPSHOT_TEST_CLEANUP_PATH_INVALID');
    rmSync(directory, { recursive: true });
  });
  const input = () => ({
    filename,
    expectedSha256: createHash('sha256').update(readFileSync(filename)).digest('hex'),
    snapshotReference: 'isolated-snapshot-receipt',
  });

  test('reports schema gaps without claiming zero rows, identity or migration authority', () => {
    const before = readFileSync(filename);
    const result = inventoryWhatsAppOfflineSnapshot(input());
    expect(result.inventoryComplete).toBe(false);
    expect(result.migrationWriteAuthorized).toBe(false);
    expect(result.tables.find((table) => table.table === 'messages')).toMatchObject({
      status: 'missing',
      count: null,
    });
    expect(result.tables.find((table) => table.table === 'contacts')).toMatchObject({
      status: 'schema_mismatch',
      count: null,
    });
    expect(JSON.stringify(result)).not.toContain('private-contact');
    expect(readFileSync(filename)).toEqual(before);
  });

  test('counts a matching table without reading or returning its payload', () => {
    const database = new DatabaseSync(filename);
    database.exec(
      "CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT); INSERT INTO message_payload_purges VALUES ('private-chat','private-id')",
    );
    database.close();
    const result = inventoryWhatsAppOfflineSnapshot(input());
    expect(result.tables.find((table) => table.table === 'message_payload_purges')).toEqual({
      table: 'message_payload_purges',
      status: 'counted',
      count: '1',
      missingColumns: [],
    });
    expect(JSON.stringify(result)).not.toContain('private-chat');
  });

  test('rejects missing receipt and a mismatched file hash', () => {
    expect(() => inventoryWhatsAppOfflineSnapshot({ ...input(), snapshotReference: '' })).toThrow(
      'SNAPSHOT_INPUT_INVALID',
    );
    expect(() =>
      inventoryWhatsAppOfflineSnapshot({ ...input(), expectedSha256: '0'.repeat(64) }),
    ).toThrow('SNAPSHOT_SHA256_MISMATCH');
  });

  test('rejects non-SQLite input before opening it', () => {
    writeFileSync(filename, 'not a database');
    expect(() => inventoryWhatsAppOfflineSnapshot(input())).toThrow(
      'SNAPSHOT_SQLITE_HEADER_INVALID',
    );
  });

  test('reports a verified empty table as zero rather than a missing scope', () => {
    const database = new DatabaseSync(filename);
    database.exec('CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT)');
    database.close();
    expect(inventoryWhatsAppOfflineSnapshot(input()).tables).toContainEqual({
      table: 'message_payload_purges',
      status: 'counted',
      count: '0',
      missingColumns: [],
    });
  });

  test.each(['-wal', '-shm', '-journal'])(
    'rejects a %s sidecar without changing the source',
    (suffix) => {
      writeFileSync(`${filename}${suffix}`, 'activity-artifact');
      const before = readFileSync(filename);
      expect(() => inventoryWhatsAppOfflineSnapshot(input())).toThrow('SNAPSHOT_SIDECAR_PRESENT');
      expect(readFileSync(filename)).toEqual(before);
    },
  );

  test('rejects WAL-mode artifacts even when their sidecars are absent', () => {
    const bytes = readFileSync(filename);
    bytes[18] = 2;
    bytes[19] = 2;
    writeFileSync(filename, bytes);
    expect(() => inventoryWhatsAppOfflineSnapshot(input())).toThrow(
      'SNAPSHOT_CHECKPOINTED_COPY_REQUIRED',
    );
  });

  test('rejects a view substituted for a source table', () => {
    const database = new DatabaseSync(filename);
    database.exec('CREATE VIEW messages AS SELECT jid FROM contacts');
    database.close();
    expect(() => inventoryWhatsAppOfflineSnapshot(input())).toThrow('SNAPSHOT_TABLE_REQUIRED');
  });
});
