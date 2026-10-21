import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';

const root = '/app/data/whatsapp';
const limit = 10000;
const knownTables = ['messages', 'message_payload_purges', 'contacts', 'contact_aliases'];

function mediaReferences(database: DatabaseSync, directory: string): object {
  const columns = new Set(
    database
      .prepare('PRAGMA table_info(messages)')
      .all()
      .map((row) => row.name),
  );
  if (!columns.has('local_path') || !columns.has('file_length')) return { status: 'schema_gap' };
  let references = 0;
  let missingFiles = 0;
  let outsideStore = 0;
  let lengthMismatches = 0;
  let unverifiedLengths = 0;
  const paths = new Set<string>();
  for (const row of database
    .prepare(
      "SELECT local_path,file_length FROM messages WHERE local_path IS NOT NULL AND local_path<>''",
    )
    .iterate()) {
    references += 1;
    if (references > limit) throw new Error('INSPECTION_LIMIT_EXCEEDED');
    if (
      typeof row.local_path !== 'string' ||
      !row.local_path.startsWith(`${directory}/media/`) ||
      row.local_path.split('/').some((part) => part === '..' || part === '.')
    ) {
      outsideStore += 1;
      continue;
    }
    paths.add(row.local_path);
    try {
      const metadata = lstatSync(row.local_path);
      if (!metadata.isFile() || metadata.isSymbolicLink())
        throw new Error('INSPECTION_MEDIA_FILE_INVALID');
      if (
        typeof row.file_length !== 'number' ||
        !Number.isSafeInteger(row.file_length) ||
        row.file_length < 0
      )
        unverifiedLengths += 1;
      else if (metadata.size !== row.file_length) lengthMismatches += 1;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')
        missingFiles += 1;
      else throw error;
    }
  }
  return {
    status: 'observed',
    references,
    distinctReferencedFiles: paths.size,
    missingFiles,
    outsideStore,
    lengthMismatches,
    unverifiedLengths,
    checksumsVerified: false,
  };
}

function providerStatus(directory: string): object {
  const expected = process.argv[2];
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))
    return { status: 'blocked', errorCode: 'PROVIDER_PIN_REQUIRED' };
  const executable = '/opt/wacli/wacli';
  if (createHash('sha256').update(readFileSync(executable)).digest('hex') !== expected)
    return { status: 'blocked', errorCode: 'PROVIDER_PIN_MISMATCH' };
  const result = spawnSync(
    executable,
    ['--store', directory, '--read-only', '--json', 'auth', 'status'],
    {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 65536,
      env: {},
    },
  );
  if (result.error || result.status !== 0)
    return { status: 'blocked', errorCode: 'PROVIDER_STATUS_UNAVAILABLE' };
  const envelope: {
    success?: boolean;
    data?: { authenticated?: boolean; linked_jid?: string };
    error?: object | null;
  } = JSON.parse(result.stdout);
  if (
    envelope.success !== true ||
    envelope.error !== null ||
    typeof envelope.data?.authenticated !== 'boolean'
  )
    return { status: 'blocked', errorCode: 'PROVIDER_ENVELOPE_INVALID' };
  return {
    status: 'observed',
    authenticated: envelope.data.authenticated,
    linkedIdentityPresent:
      typeof envelope.data.linked_jid === 'string' && envelope.data.linked_jid.length > 0,
    identityVerified: false,
  };
}

function errorCode(error: object): string {
  if (error instanceof Error && /^(INSPECTION_[A-Z_]+)$/.test(error.message)) return error.message;
  if ('code' in error && typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code))
    return error.code;
  return 'INSPECTION_FAILED';
}

function assertReadOnlyMount(): void {
  if (process.platform !== 'linux') throw new Error('INSPECTION_LINUX_REQUIRED');
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const fields = line.split(' - ')[0].split(' ');
      return { path: fields[4], options: fields[5].split(',') };
    })
    .filter((mount) => root === mount.path || root.startsWith(`${mount.path}/`))
    .sort((a, b) => b.path.length - a.path.length);
  if (!mounts.length || !mounts[0].options.includes('ro'))
    throw new Error('INSPECTION_READ_ONLY_MOUNT_REQUIRED');
}

function mediaMetadata(directory: string): { files: number; bytes: string } {
  let files = 0;
  let bytes = 0n;
  const pending = [directory];
  let entries = 0;
  while (pending.length) {
    const current = pending.pop();
    if (!current) throw new Error('INSPECTION_DIRECTORY_INVALID');
    const metadata = lstatSync(current);
    if (metadata.isSymbolicLink()) throw new Error('INSPECTION_SYMLINK_REJECTED');
    if (metadata.isFile()) {
      files += 1;
      bytes += BigInt(metadata.size);
      continue;
    }
    if (!metadata.isDirectory()) throw new Error('INSPECTION_SPECIAL_FILE_REJECTED');
    const names = readdirSync(current);
    entries += names.length;
    if (entries > limit) throw new Error('INSPECTION_LIMIT_EXCEEDED');
    pending.push(...names.map((name) => join(current, name)));
  }
  return { files, bytes: bytes.toString() };
}

function inspectStore(name: string): object {
  const directory = join(root, name);
  const reference = createHash('sha256').update(name).digest('hex');
  let database: DatabaseSync | undefined;
  let metadata: object = {};
  try {
    if (
      lstatSync(directory).isSymbolicLink() ||
      !lstatSync(directory).isDirectory() ||
      realpathSync(directory) !== directory
    ) {
      throw new Error('INSPECTION_STORE_DIRECTORY_REQUIRED');
    }
    const names = readdirSync(directory);
    if (names.length > limit) throw new Error('INSPECTION_LIMIT_EXCEEDED');
    metadata = {
      media: names.includes('media')
        ? { status: 'observed', ...mediaMetadata(join(directory, 'media')) }
        : { status: 'missing', files: null, bytes: null },
      sessionPresent: names.includes('session.db'),
      walPresent: names.includes('wacli.db-wal'),
      shmPresent: names.includes('wacli.db-shm'),
      lockFiles: names.filter((entry) => /(?:^LOCK$|\.lock$)/i.test(entry)).length,
      provider: providerStatus(directory),
    };
    const filename = join(directory, 'wacli.db');
    if (!lstatSync(filename).isFile() || lstatSync(filename).isSymbolicLink())
      throw new Error('INSPECTION_REGULAR_FILE_REQUIRED');
    database = new DatabaseSync(filename, { readOnly: true, allowExtension: false, timeout: 250 });
    database.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    const tables = knownTables.map((table) => {
      const catalog = database!.prepare('SELECT type FROM sqlite_schema WHERE name=?').get(table);
      if (!catalog) return { table, status: 'missing', count: null, columns: null };
      if (catalog.type !== 'table') throw new Error('INSPECTION_TABLE_REQUIRED');
      const columns = database!
        .prepare(`PRAGMA table_info("${table}")`)
        .all()
        .map((row) => row.name);
      const statement = database!.prepare(`SELECT count(*) AS count FROM "${table}"`);
      statement.setReadBigInts(true);
      const count = statement.get()?.count;
      if (typeof count !== 'bigint' || count < 0n) throw new Error('INSPECTION_COUNT_INVALID');
      return { table, status: 'counted', count: count.toString(), columns };
    });
    const references = mediaReferences(database, directory);
    database.exec('ROLLBACK');
    database.close();
    database = undefined;
    return {
      reference,
      status: 'observed',
      tables,
      mediaReferences: references,
      ...metadata,
    };
  } catch (error) {
    return {
      reference,
      status: 'blocked',
      ...metadata,
      sqliteErrorNumber:
        typeof error === 'object' &&
        error !== null &&
        'errcode' in error &&
        typeof error.errcode === 'number'
          ? error.errcode
          : null,
      errorCode:
        typeof error === 'object' && error !== null ? errorCode(error) : 'INSPECTION_FAILED',
    };
  } finally {
    database?.close();
  }
}

try {
  assertReadOnlyMount();
  if (realpathSync(root) !== root || lstatSync(root).isSymbolicLink())
    throw new Error('INSPECTION_ROOT_INVALID');
  const names = readdirSync(root).sort();
  if (names.length > limit) throw new Error('INSPECTION_LIMIT_EXCEEDED');
  process.stdout.write(
    `${JSON.stringify({
      observedAt: new Date().toISOString(),
      stores: names.map(inspectStore),
      inventoryComplete: false,
      migrationWriteAuthorized: false,
      snapshotCoherent: false,
      identityVerified: false,
      limits: [
        'unfenced_observation',
        'attachment_files_unverified',
        'media_references_unverified',
        'source_identity_unverified',
      ],
    })}\n`,
  );
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({
      success: false,
      write_allowed: false,
      errorCode:
        typeof error === 'object' && error !== null ? errorCode(error) : 'INSPECTION_FAILED',
    })}\n`,
  );
  process.exitCode = 1;
}
