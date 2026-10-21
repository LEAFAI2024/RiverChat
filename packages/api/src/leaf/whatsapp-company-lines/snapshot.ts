import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  constants,
  copyFileSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';

export interface WhatsAppOfflineSnapshotInput {
  readonly filename: string;
  readonly expectedSha256: string;
  readonly snapshotReference: string;
}

export interface WhatsAppOfflineTableInventory {
  readonly table: string;
  readonly status: 'counted' | 'missing' | 'schema_mismatch';
  readonly count: string | null;
  readonly missingColumns: readonly string[];
}

export interface WhatsAppOfflineSnapshotInventory {
  readonly snapshotReference: string;
  readonly sha256: string;
  readonly tables: readonly WhatsAppOfflineTableInventory[];
  readonly inventoryComplete: false;
  readonly migrationWriteAuthorized: false;
  readonly unverifiedScopes: readonly ['provider_media', 'attachment_files', 'source_identity'];
}

const tables = {
  messages: [
    'chat_jid',
    'msg_id',
    'chat_name',
    'sender_jid',
    'ts',
    'from_me',
    'text',
    'display_text',
    'media_type',
    'media_caption',
    'filename',
    'mime_type',
    'deleted_at',
    'local_path',
    'file_sha256',
    'file_length',
  ],
  message_payload_purges: ['chat_jid', 'msg_id'],
  contacts: [
    'jid',
    'system_name',
    'full_name',
    'push_name',
    'business_name',
    'first_name',
    'phone',
    'updated_at',
  ],
} as const;

function assertSnapshot(filename: string, expectedSha256: string): void {
  const metadata = lstatSync(filename);
  if (!metadata.isFile() || metadata.isSymbolicLink())
    throw new Error('SNAPSHOT_REGULAR_FILE_REQUIRED');
  if (['-wal', '-shm', '-journal'].some((suffix) => existsSync(`${filename}${suffix}`))) {
    throw new Error('SNAPSHOT_SIDECAR_PRESENT');
  }
  const descriptor = openSync(filename, 'r');
  try {
    const header = Buffer.alloc(100);
    if (
      readSync(descriptor, header, 0, header.length, 0) !== header.length ||
      header.subarray(0, 16).toString('binary') !== 'SQLite format 3\0'
    ) {
      throw new Error('SNAPSHOT_SQLITE_HEADER_INVALID');
    }
    if (header[18] !== 1 || header[19] !== 1)
      throw new Error('SNAPSHOT_CHECKPOINTED_COPY_REQUIRED');
    const digest = createHash('sha256');
    const buffer = Buffer.alloc(1024 * 1024);
    let position = 0;
    for (;;) {
      const count = readSync(descriptor, buffer, 0, buffer.length, position);
      if (count === 0) break;
      digest.update(buffer.subarray(0, count));
      position += count;
    }
    if (digest.digest('hex') !== expectedSha256) throw new Error('SNAPSHOT_SHA256_MISMATCH');
  } finally {
    closeSync(descriptor);
  }
}

/** Count a sealed offline artifact in a disposable copy; never open a provider store. */
export function inventoryWhatsAppOfflineSnapshot(
  input: WhatsAppOfflineSnapshotInput,
): WhatsAppOfflineSnapshotInventory {
  if (
    !input ||
    typeof input.filename !== 'string' ||
    !isAbsolute(input.filename) ||
    typeof input.expectedSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.expectedSha256) ||
    typeof input.snapshotReference !== 'string' ||
    input.snapshotReference.trim() !== input.snapshotReference ||
    input.snapshotReference.length === 0 ||
    input.snapshotReference.length > 512 ||
    Array.from(input.snapshotReference).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('SNAPSHOT_INPUT_INVALID');

  assertSnapshot(input.filename, input.expectedSha256);
  const temporaryRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(join(temporaryRoot, 'leaf-wa-inventory-'));
  const copy = join(directory, 'source.db');
  let database: DatabaseSync | undefined;
  try {
    copyFileSync(input.filename, copy, constants.COPYFILE_EXCL);
    assertSnapshot(copy, input.expectedSha256);
    assertSnapshot(input.filename, input.expectedSha256);
    database = new DatabaseSync(copy, { readOnly: true, allowExtension: false });
    database.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    const integrity = database.prepare('PRAGMA quick_check').all();
    if (integrity.length !== 1 || integrity[0].quick_check !== 'ok') {
      throw new Error('SNAPSHOT_INTEGRITY_CHECK_FAILED');
    }
    const inventory: WhatsAppOfflineTableInventory[] = [];
    for (const [table, requiredColumns] of Object.entries(tables)) {
      const entry = database.prepare('SELECT type FROM sqlite_schema WHERE name=?').get(table);
      if (!entry) {
        inventory.push({
          table,
          status: 'missing',
          count: null,
          missingColumns: [...requiredColumns],
        });
        continue;
      }
      if (entry.type !== 'table') throw new Error('SNAPSHOT_TABLE_REQUIRED');
      const columns = new Set(
        database
          .prepare(`PRAGMA table_info("${table}")`)
          .all()
          .map((row) => row.name),
      );
      const missingColumns = requiredColumns.filter((column) => !columns.has(column));
      if (missingColumns.length > 0) {
        inventory.push({ table, status: 'schema_mismatch', count: null, missingColumns });
        continue;
      }
      if (table === 'messages') database.prepare('SELECT rowid FROM messages LIMIT 0').all();
      const statement = database.prepare(`SELECT count(*) AS count FROM "${table}"`);
      statement.setReadBigInts(true);
      const count = statement.get()?.count;
      if (typeof count !== 'bigint' || count < 0n) throw new Error('SNAPSHOT_COUNT_INVALID');
      inventory.push({ table, status: 'counted', count: count.toString(), missingColumns: [] });
    }
    database.exec('ROLLBACK');
    database.close();
    database = undefined;
    assertSnapshot(copy, input.expectedSha256);
    assertSnapshot(input.filename, input.expectedSha256);
    return {
      snapshotReference: input.snapshotReference,
      sha256: input.expectedSha256,
      tables: inventory,
      inventoryComplete: false,
      migrationWriteAuthorized: false,
      unverifiedScopes: ['provider_media', 'attachment_files', 'source_identity'],
    };
  } finally {
    try {
      database?.close();
    } finally {
      cleanupSnapshotDirectory(directory, temporaryRoot);
    }
  }
}

function cleanupSnapshotDirectory(directory: string, temporaryRoot: string): void {
  if (
    dirname(resolve(directory)) !== temporaryRoot ||
    !basename(directory).startsWith('leaf-wa-inventory-')
  )
    throw new Error('SNAPSHOT_CLEANUP_PATH_INVALID');
  rmSync(directory, { recursive: true });
}
