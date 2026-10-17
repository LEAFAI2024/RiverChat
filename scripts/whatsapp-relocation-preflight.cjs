'use strict';

/**
 * Inventory only; never authorizes relocation. Supply private configuration through the
 * environment (Node --env-file is supported), then --target-platform=win32 or linux.
 * SQLite is deliberately NOT opened: even a read-only WAL connection can touch shm files.
 * All printed paths/owners/errors are reduced to fixed classifications and counts.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');

const LIMIT = 10000;
const SQLITE_COLUMNS = Object.freeze({
  messages: [
    'rowid',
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
});
const REQUIRED_COLUMNS = Object.freeze({
  connections: [
    'tenant_id',
    'river_user_id',
    'account_id',
    'store_path',
    'registered',
    'authenticated',
    'desired_running',
    'phase',
    'lease_token',
    'lease_until',
  ],
  accounts: [
    'tenant_id',
    'river_user_id',
    'account_id',
    'source_account_ref',
    'canonical_source_ref',
  ],
  uploads: [
    'tenant_id',
    'river_user_id',
    'account_id',
    'upload_id',
    'source_account_ref',
    'staging_root',
    'state',
    'expires_at',
  ],
});
const SQL = Object.freeze({
  begin: 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
  readonly: "SELECT current_setting('transaction_read_only') AS read_only",
  columns: `SELECT table_name,column_name FROM information_schema.columns
    WHERE table_schema='leaf_whatsapp' AND table_name=ANY($1::text[])`,
  accounts: `SELECT tenant_id,river_user_id,account_id,source_account_ref,canonical_source_ref
    FROM leaf_whatsapp.accounts LIMIT ${LIMIT + 1}`,
  connections: `SELECT tenant_id,river_user_id,account_id,store_path,registered,authenticated,
    desired_running,phase,(lease_token IS NOT NULL) AS lease_present,
    (lease_until IS NOT NULL) AS lease_until_present,
    (lease_until IS NOT NULL AND lease_until > transaction_timestamp()) AS lease_active
    FROM leaf_whatsapp.connections LIMIT ${LIMIT + 1}`,
  uploads: `SELECT tenant_id,river_user_id,account_id,upload_id,source_account_ref,staging_root,state,
    (expires_at > transaction_timestamp()) AS unexpired
    FROM leaf_whatsapp.uploads LIMIT ${LIMIT + 1}`,
  locks: `WITH keys AS (SELECT DISTINCT hashtextextended(k,0) AS h FROM unnest($1::text[]) AS k)
    SELECT count(*)::integer AS count FROM pg_locks l JOIN keys k
    ON l.classid::bigint=((k.h >> 32) & 4294967295)
    AND l.objid::bigint=(k.h & 4294967295)
    WHERE l.locktype='advisory' AND l.objsubid=1 AND l.granted
    AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database())`,
  end: 'ROLLBACK',
});
const CONFIG_KEYS = [
  'LEAF_DATABASE_URL',
  'LEAF_WHATSAPP_EXECUTABLE_PATH',
  'LEAF_WHATSAPP_EXECUTABLE_SHA256',
  'LEAF_WHATSAPP_STORE_ROOT',
  'LEAF_WHATSAPP_UPLOAD_ROOT',
];

class PreflightError extends Error {
  constructor(code, cause) {
    super(code, cause === undefined ? undefined : { cause });
    this.code = code;
  }
}
function requireValue(value, code = 'MISSING_REQUIRED_FIELD') {
  if (typeof value !== 'string' || !value.length || value !== value.trim() || value.includes('\0'))
    throw new PreflightError(code);
  return value;
}
function classifyPath(value) {
  requireValue(value, 'INVALID_PATH');
  if (/^[a-z]:[\\/]/i.test(value)) return 'windows-drive';
  if (/^\\\\[^\\]+\\[^\\]+/.test(value)) return 'windows-unc';
  if (value.startsWith('/')) return 'posix';
  throw new PreflightError('NON_ABSOLUTE_PATH');
}
function pathPlatform(value) {
  return classifyPath(value) === 'posix' ? 'linux' : 'win32';
}
function samePath(a, b, platform) {
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function validateConfig(env, target) {
  if (!['win32', 'linux'].includes(target)) throw new PreflightError('TARGET_PLATFORM_REQUIRED');
  for (const key of CONFIG_KEYS) requireValue(env[key], 'MISSING_CONFIGURATION');
  if (!/^[a-f\d]{64}$/i.test(env.LEAF_WHATSAPP_EXECUTABLE_SHA256))
    throw new PreflightError('INVALID_EXECUTABLE_PIN');
  let url;
  try {
    url = new URL(env.LEAF_DATABASE_URL);
  } catch {
    throw new PreflightError('INVALID_PG_URL');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname === '/')
    throw new PreflightError('INVALID_PG_URL');
  for (const key of CONFIG_KEYS.slice(1).filter((key) => !key.endsWith('SHA256')))
    classifyPath(env[key]);
}
function parseBindings(input) {
  if (input === undefined) return [];
  let rows;
  try {
    rows = JSON.parse(input);
  } catch {
    throw new PreflightError('INVALID_BINDINGS');
  }
  if (!Array.isArray(rows) || rows.length > LIMIT) throw new PreflightError('INVALID_BINDINGS');
  const ids = new Set();
  const paths = new Set();
  const fields = ['tenantId', 'riverUserId', 'accountId', 'label', 'storePath', 'timeZone'];
  for (const row of rows) {
    if (!row || Object.keys(row).length !== fields.length)
      throw new PreflightError('INVALID_BINDINGS');
    for (const field of fields) requireValue(row[field]);
    if (['tenantId', 'riverUserId', 'label'].some((field) => row[field].length > 256))
      throw new PreflightError('INVALID_BINDINGS');
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(row.accountId))
      throw new PreflightError('INVALID_BINDINGS');
    try {
      new Intl.DateTimeFormat('en', { timeZone: row.timeZone });
    } catch {
      throw new PreflightError('INVALID_BINDINGS');
    }
    const platform = pathPlatform(row.storePath);
    const normalized = (platform === 'win32' ? path.win32 : path.posix).resolve(row.storePath);
    const key = platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (ids.has(row.accountId) || paths.has(key)) throw new PreflightError('BINDING_CONFLICT');
    ids.add(row.accountId);
    paths.add(key);
  }
  return rows;
}
function validateColumns(rows) {
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const names = new Set(
      rows.filter((row) => row.table_name === table).map((row) => row.column_name),
    );
    if (columns.some((column) => !names.has(column)))
      throw new PreflightError('PG_SCHEMA_INCOMPLETE');
  }
}
function scope(row) {
  return JSON.stringify(
    ['tenant_id', 'river_user_id', 'account_id'].map((key) => requireValue(row[key])),
  );
}
function bool(value) {
  if (typeof value !== 'boolean') throw new PreflightError('INVALID_REQUIRED_FIELD');
  return value;
}
function bounded(rows) {
  if (!Array.isArray(rows) || rows.length > LIMIT)
    throw new PreflightError('INVENTORY_LIMIT_EXCEEDED');
  return rows;
}
function summarizeReferences(data, bindings, target) {
  const accounts = new Map();
  const connectionScopes = new Set();
  const paths = new Set();
  const blockers = new Set();
  const counts = {
    accounts: data.accounts.length,
    connections: data.connections.length,
    uploads: data.uploads.length,
    operatorBindings: bindings.length,
    receiverPhases: 0,
    desiredRunning: 0,
    leaseReferences: 0,
    activeLeases: 0,
    unexpiredUploads: 0,
    uploadStates: { receiving: 0, ready: 0, bound: 0, deleting: 0 },
    pathClasses: { 'windows-drive': 0, 'windows-unc': 0, posix: 0 },
    unsupportedTranslations: 0,
  };
  function recordPath(value) {
    const kind = classifyPath(value);
    counts.pathClasses[kind]++;
    if (pathPlatform(value) !== target) {
      counts.unsupportedTranslations++;
      blockers.add('UNSUPPORTED_PATH_TRANSLATION');
    }
    return value;
  }
  for (const row of bounded(data.accounts)) {
    const key = scope(row);
    if (accounts.has(key)) throw new PreflightError('DUPLICATE_ACCOUNT');
    accounts.set(key, row);
    paths.add(recordPath(row.source_account_ref));
    if (row.canonical_source_ref === null) blockers.add('CANONICAL_SOURCE_UNCLAIMED');
    else recordPath(row.canonical_source_ref);
  }
  for (const row of bounded(data.connections)) {
    const key = scope(row);
    if (connectionScopes.has(key)) throw new PreflightError('DUPLICATE_CONNECTION');
    connectionScopes.add(key);
    paths.add(recordPath(row.store_path));
    bool(row.registered);
    bool(row.authenticated);
    if (
      !['idle', 'pairing', 'connected', 'reconnecting', 'stopped', 'expired', 'failed'].includes(
        row.phase,
      )
    )
      throw new PreflightError('INVALID_CONNECTION_PHASE');
    if (['pairing', 'connected', 'reconnecting'].includes(row.phase)) counts.receiverPhases++;
    if (bool(row.desired_running)) counts.desiredRunning++;
    if (bool(row.lease_present)) counts.leaseReferences++;
    if (bool(row.lease_active)) counts.activeLeases++;
    if (
      bool(row.lease_until_present) !== row.lease_present ||
      (row.lease_active && !row.lease_present)
    )
      blockers.add('INCONSISTENT_LEASE');
    const account = accounts.get(key);
    if (!account) blockers.add('CONNECTION_ACCOUNT_MISSING');
    else if (account.source_account_ref !== row.store_path)
      blockers.add('SOURCE_IDENTITY_MISMATCH');
  }
  for (const binding of bindings) {
    paths.add(recordPath(binding.storePath));
    const key = scope({
      tenant_id: binding.tenantId,
      river_user_id: binding.riverUserId,
      account_id: binding.accountId,
    });
    const account = accounts.get(key);
    if (!account || account.source_account_ref !== binding.storePath)
      blockers.add('BINDING_ACCOUNT_MISMATCH');
  }
  for (const row of bounded(data.uploads)) {
    const key = scope(row);
    requireValue(row.upload_id);
    recordPath(row.source_account_ref);
    recordPath(row.staging_root);
    if (!Object.hasOwn(counts.uploadStates, row.state))
      throw new PreflightError('INVALID_UPLOAD_STATE');
    counts.uploadStates[row.state]++;
    if (bool(row.unexpired)) counts.unexpiredUploads++;
    const account = accounts.get(key);
    if (!account || account.source_account_ref !== row.source_account_ref)
      blockers.add('UPLOAD_ACCOUNT_MISMATCH');
  }
  if (
    counts.receiverPhases ||
    counts.desiredRunning ||
    counts.leaseReferences ||
    counts.activeLeases
  )
    blockers.add('RECEIVER_OR_LEASE_REFERENCES');
  if (counts.uploads) blockers.add('UPLOAD_PATH_REFERENCES_REQUIRE_MIGRATION');
  return { accounts, paths, blockers, counts };
}

/** Metadata only: no directories, journals, sockets or database connections are created. */
async function inspectPath(value, directory, issues) {
  if (pathPlatform(value) !== process.platform) {
    issues.add('HOST_PATH_UNSUPPORTED');
    return null;
  }
  const info = await fs.lstat(value);
  const canonical = await fs.realpath(value);
  if (
    info.isSymbolicLink() ||
    (directory ? !info.isDirectory() : !info.isFile()) ||
    !samePath(canonical, path.resolve(value), process.platform) ||
    (!directory && info.nlink !== 1)
  ) {
    issues.add('FILESYSTEM_PATH_UNSAFE');
    return null;
  }
  if (process.platform === 'win32') issues.add('WINDOWS_ACL_OWNERSHIP_UNVERIFIED');
  else if (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)
    issues.add('FILESYSTEM_OWNERSHIP_OR_MODE_UNSAFE');
  return canonical;
}
async function sqliteHeader(value) {
  const handle = await fs.open(value, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await fs.lstat(value);
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      before.isSymbolicLink() ||
      before.dev !== opened.dev ||
      before.ino !== opened.ino
    )
      throw new PreflightError('FILESYSTEM_PATH_UNSAFE');
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, 16, 0);
    if (bytesRead !== 16 || !header.equals(Buffer.from('SQLite format 3\0')))
      throw new PreflightError('SQLITE_HEADER_INVALID');
  } finally {
    await handle.close();
  }
}
async function inspectFilesystem(env, inventory, data, target) {
  const issues = inventory.blockers;
  const counts = {
    inspectedStores: 0,
    sqliteHeaders: 0,
    receiverSockets: 0,
    walFiles: 0,
    shmFiles: 0,
    lockFiles: 0,
    sessionStores: 0,
    uploadDirectories: 0,
    uploadPayloads: 0,
    storeRootEntries: 0,
    unreferencedStoreRootEntries: 0,
    uploadRootEntries: 0,
    unreferencedUploadRootEntries: 0,
    configuredPathClasses: { 'windows-drive': 0, 'windows-unc': 0, posix: 0 },
  };
  for (const key of [
    'LEAF_WHATSAPP_EXECUTABLE_PATH',
    'LEAF_WHATSAPP_STORE_ROOT',
    'LEAF_WHATSAPP_UPLOAD_ROOT',
  ]) {
    counts.configuredPathClasses[classifyPath(env[key])]++;
    if (pathPlatform(env[key]) !== target) {
      inventory.counts.unsupportedTranslations++;
      issues.add('UNSUPPORTED_PATH_TRANSLATION');
    }
  }
  const executable = await inspectPath(env.LEAF_WHATSAPP_EXECUTABLE_PATH, false, issues);
  if (executable) {
    const digest = createHash('sha256')
      .update(await fs.readFile(executable))
      .digest('hex');
    if (digest !== env.LEAF_WHATSAPP_EXECUTABLE_SHA256.toLowerCase())
      issues.add('EXECUTABLE_PIN_MISMATCH');
  }
  const storeRoot = await inspectPath(env.LEAF_WHATSAPP_STORE_ROOT, true, issues);
  const uploadRoot = await inspectPath(env.LEAF_WHATSAPP_UPLOAD_ROOT, true, issues);
  for (const [root, rootKey, missingKey, referenced] of [
    [
      storeRoot,
      'storeRootEntries',
      'unreferencedStoreRootEntries',
      new Set(data.connections.filter((row) => row.registered).map((row) => row.account_id)),
    ],
    [
      uploadRoot,
      'uploadRootEntries',
      'unreferencedUploadRootEntries',
      new Set(
        data.uploads
          .filter(
            (row) =>
              uploadRoot !== null && samePath(row.staging_root, uploadRoot, process.platform),
          )
          .map((row) => row.upload_id),
      ),
    ],
  ]) {
    if (!root) continue;
    const entries = await fs.readdir(root);
    if (entries.length > LIMIT) throw new PreflightError('INVENTORY_LIMIT_EXCEEDED');
    counts[rootKey] = entries.length;
    counts[missingKey] = entries.filter((entry) => !referenced.has(entry)).length;
    if (counts[missingKey]) issues.add('UNREFERENCED_ROOT_ENTRIES_REQUIRE_REVIEW');
  }
  const canonicals = new Map();
  for (const value of inventory.paths) {
    const store = await inspectPath(value, true, issues);
    if (!store) continue;
    counts.inspectedStores++;
    const source = await inspectPath(path.join(store, 'wacli.db'), false, issues);
    if (source) {
      await sqliteHeader(source);
      counts.sqliteHeaders++;
      canonicals.set(value, source);
    }
    const names = await fs.readdir(store);
    if (names.length > LIMIT) throw new PreflightError('INVENTORY_LIMIT_EXCEEDED');
    counts.receiverSockets += Number(names.includes('.send.sock'));
    counts.walFiles += Number(names.includes('wacli.db-wal'));
    counts.shmFiles += Number(names.includes('wacli.db-shm'));
    counts.lockFiles += names.filter((name) => /(?:^LOCK$|\.lock$)/i.test(name)).length;
    if (names.includes('session.db')) {
      counts.sessionStores++;
      const session = await inspectPath(path.join(store, 'session.db'), false, issues);
      if (session) await sqliteHeader(session);
    } else issues.add('SESSION_STORE_UNVERIFIED');
  }
  for (const row of data.accounts) {
    const actual = canonicals.get(row.source_account_ref);
    if (
      actual &&
      row.canonical_source_ref !== null &&
      !samePath(actual, row.canonical_source_ref, process.platform)
    )
      issues.add('CANONICAL_SOURCE_MISMATCH');
  }
  for (const row of data.connections) {
    if (
      row.registered &&
      !samePath(
        row.store_path,
        path.join(env.LEAF_WHATSAPP_STORE_ROOT, row.account_id),
        process.platform,
      )
    )
      issues.add('REGISTERED_STORE_ROOT_MISMATCH');
  }
  for (const row of data.uploads) {
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(row.upload_id))
      throw new PreflightError('INVALID_UPLOAD_ID');
    if (!uploadRoot || !samePath(row.staging_root, uploadRoot, process.platform)) {
      issues.add('UPLOAD_ROOT_MISMATCH');
      continue;
    }
    const directory = await inspectPath(path.join(uploadRoot, row.upload_id), true, issues);
    if (directory) {
      counts.uploadDirectories++;
      if (['ready', 'bound'].includes(row.state)) {
        if (await inspectPath(path.join(directory, 'payload'), false, issues))
          counts.uploadPayloads++;
      }
    }
  }
  if (counts.receiverSockets || counts.walFiles || counts.shmFiles || counts.lockFiles)
    issues.add('STORE_ACTIVITY_ARTIFACTS_REQUIRE_REVIEW');
  return { counts, canonicals };
}
function receiverKeys(paths) {
  return [
    ...new Set(
      paths.map((value) =>
        JSON.stringify([
          'leaf_whatsapp.receiver',
          pathPlatform(value) === 'win32' ? value.toLowerCase() : value,
        ]),
      ),
    ),
  ];
}
function report(inventory, filesystem, lockCount, target) {
  if (!Number.isSafeInteger(lockCount) || lockCount < 0)
    throw new PreflightError('INVALID_LOCK_COUNT');
  if (lockCount) inventory.blockers.add('RECEIVER_ADVISORY_LOCK_HELD');
  inventory.blockers.add('EXTERNAL_RECEIVER_QUIESCENCE_UNVERIFIED');
  inventory.blockers.add('SQLITE_SCHEMA_AND_MEDIA_PATHS_UNVERIFIED');
  return {
    success: false,
    inventory_complete: true,
    write_allowed: false,
    relocation_allowed: false,
    manual_review_required: true,
    target_platform: target,
    counts: {
      ...inventory.counts,
      filesystem: filesystem.counts,
      receiverAdvisoryLocks: lockCount,
    },
    blockers: [...inventory.blockers].sort(),
    unverified_sqlite_columns: SQLITE_COLUMNS,
    filesystem_ownership_basis: 'Invoking UID on POSIX; Windows ACL requires separate proof',
    evidence_scope:
      'PG read-only snapshot and filesystem metadata; no SQLite content or OS process proof',
  };
}
async function finishPostgresClient(client, operation, isConnectionFailed) {
  let result;
  let operationError;
  let operationFailed = false;
  try {
    result = await operation();
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  let closeError;
  let closeFailed = false;
  try {
    await client.end();
  } catch (error) {
    closeFailed = true;
    closeError = error;
  }

  const failures = [];
  if (operationFailed) failures.push(operationError);
  if (closeFailed) failures.push(closeError);
  if (isConnectionFailed()) {
    let cause;
    if (failures.length === 1) cause = failures[0];
    if (failures.length > 1) cause = new AggregateError(failures);
    throw new PreflightError('PG_CONNECTION_FAILED', cause);
  }
  if (failures.length > 1)
    throw new AggregateError(failures, 'PostgreSQL inspection and client shutdown both failed');
  if (operationFailed) throw operationError;
  if (closeFailed) throw closeError;
  return result;
}
async function run(env, target) {
  validateConfig(env, target);
  const bindings = parseBindings(env.LEAF_WHATSAPP_BINDINGS);
  const requireApi = createRequire(path.join(__dirname, '../packages/api/package.json'));
  const { Client } = requireApi('pg');
  const client = new Client({
    connectionString: env.LEAF_DATABASE_URL,
    application_name: 'whatsapp-relocation-preflight',
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000',
  });
  let connectionFailed = false;
  client.on('error', () => {
    connectionFailed = true;
  });
  return finishPostgresClient(
    client,
    async () => {
      await client.connect();
      await client.query(SQL.begin);
      const readonly = await client.query(SQL.readonly);
      if (readonly.rows.length !== 1 || readonly.rows[0].read_only !== 'on')
        throw new PreflightError('PG_NOT_READ_ONLY');
      validateColumns((await client.query(SQL.columns, [Object.keys(REQUIRED_COLUMNS)])).rows);
      const data = {};
      for (const table of Object.keys(REQUIRED_COLUMNS))
        data[table] = bounded((await client.query(SQL[table])).rows);
      const inventory = summarizeReferences(data, bindings, target);
      const filesystem = await inspectFilesystem(env, inventory, data, target);
      const storeCanonicals = [...filesystem.canonicals.values()].map((value) =>
        path.dirname(value),
      );
      const keys = receiverKeys([...inventory.paths, ...storeCanonicals]);
      const locks = await client.query(SQL.locks, [keys]);
      if (locks.rows.length !== 1) throw new PreflightError('LOCK_INVENTORY_INCOMPLETE');
      await client.query(SQL.end);
      return report(inventory, filesystem, locks.rows[0].count, target);
    },
    () => connectionFailed,
  );
}
async function main(argv, env) {
  try {
    if (argv.length !== 1 || !/^--target-platform=(win32|linux)$/.test(argv[0]))
      throw new PreflightError('TARGET_PLATFORM_REQUIRED');
    return await run(env, argv[0].split('=')[1]);
  } catch (error) {
    return {
      success: false,
      inventory_complete: false,
      write_allowed: false,
      relocation_allowed: false,
      manual_review_required: true,
      error_code: error instanceof PreflightError ? error.code : 'INSPECTION_FAILED',
    };
  }
}
if (require.main === module) {
  main(process.argv.slice(2), process.env).then((result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.success ? 0 : 1;
  });
}
module.exports = {
  REQUIRED_COLUMNS,
  SQLITE_COLUMNS,
  SQL,
  classifyPath,
  validateConfig,
  parseBindings,
  validateColumns,
  summarizeReferences,
  receiverKeys,
  report,
  finishPostgresClient,
  main,
};
