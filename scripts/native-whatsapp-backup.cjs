'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const COMPANY_TABLE_SET_VERSION = 6;
const CORE_TABLES_BY_VERSION = Object.freeze({
  0: Object.freeze([]),
  1: Object.freeze(['leaf_whatsapp.approved_replies']),
  2: Object.freeze(['leaf_whatsapp.approved_replies', 'leaf_whatsapp.action_outbox']),
  3: Object.freeze(['leaf_whatsapp.action_outbox']),
});

function validateCoreSnapshot(snapshot) {
  const version = snapshot.core_table_set_version;
  const tables = snapshot.core_tables;
  if (
    !Number.isInteger(version) ||
    !Object.hasOwn(CORE_TABLES_BY_VERSION, version) ||
    !tables ||
    typeof tables !== 'object' ||
    Array.isArray(tables)
  )
    fail('CORE_TABLE_SET_INVALID');
  const expected = [...CORE_TABLES_BY_VERSION[version]].sort();
  if (JSON.stringify(Object.keys(tables).sort()) !== JSON.stringify(expected))
    fail('CORE_TABLE_SET_INVALID');
  for (const table of expected) {
    const row = tables[table];
    if (
      !row ||
      Object.keys(row).sort().join(',') !== 'row_count,row_fingerprint' ||
      !Number.isSafeInteger(row.row_count) ||
      row.row_count < 0 ||
      row.row_count > 100000 ||
      !/^[a-f0-9]{32}$/.test(row.row_fingerprint)
    )
      fail('CORE_TABLE_SNAPSHOT_INVALID');
  }
  return snapshot;
}
const COMPANY_TABLES_V1 = Object.freeze([
  'leaf_whatsapp_company.lines',
  'leaf_whatsapp_company.identity_generations',
  'leaf_whatsapp_company.identity_generation_events',
  'leaf_whatsapp_company.source_state',
  'leaf_whatsapp_company.chats',
  'leaf_whatsapp_company.messages',
  'leaf_whatsapp_company.contacts',
  'leaf_whatsapp_company.chat_preferences',
  'leaf_whatsapp_company.staff_profiles',
  'leaf_whatsapp_company.offboarded_platform_users',
  'leaf_whatsapp_company.staff_profile_events',
  'leaf_whatsapp_company.admin_audit_events',
  'leaf_whatsapp_company.line_assignment_events',
  'leaf_whatsapp_company.analysis_work_items',
  'leaf_whatsapp_company.analysis_checkpoints',
  'leaf_whatsapp_company.legacy_migration_ledger',
  'leaf_whatsapp_company.legacy_migration_quarantine',
]);
const COMPANY_TABLES_V2 = Object.freeze([
  ...COMPANY_TABLES_V1,
  'leaf_whatsapp_company.source_scan_state',
]);
const COMPANY_TABLES_V3 = Object.freeze([
  ...COMPANY_TABLES_V2,
  'leaf_whatsapp_company.line_policies',
  'leaf_whatsapp_company.project_lines',
  'leaf_whatsapp_company.line_grants',
  'leaf_whatsapp_company.project_line_events',
  'leaf_whatsapp_company.line_enrollment_attempts',
  'leaf_whatsapp_company.line_enrollments',
  'leaf_whatsapp_company.summary_state',
  'leaf_whatsapp_company.daily_summaries',
  'leaf_whatsapp_company.user_chat_preferences',
]);
const COMPANY_TABLES_V4 = Object.freeze([
  ...COMPANY_TABLES_V3.filter((table) => table !== 'leaf_whatsapp_company.line_grants'),
  'leaf_whatsapp_company.companies',
  'leaf_whatsapp_company.company_numbers',
  'leaf_whatsapp_company.project_companies',
  'leaf_whatsapp_company.registry_events',
  'leaf_whatsapp_company.number_user_assignments',
  'leaf_whatsapp_company.number_user_assignment_events',
]);
const COMPANY_TABLES_V5 = Object.freeze([
  ...COMPANY_TABLES_V4,
  'leaf_whatsapp_company.line_grants',
]);
const COMPANY_TABLES = Object.freeze([
  ...COMPANY_TABLES_V4,
  'leaf_whatsapp_company.line_display_name_events',
]);
const COMPANY_TABLES_V7 = Object.freeze([...COMPANY_TABLES, 'leaf_whatsapp_company.line_grants']);
const COMPANY_TABLES_BY_VERSION = Object.freeze({
  1: COMPANY_TABLES_V1,
  2: COMPANY_TABLES_V2,
  3: COMPANY_TABLES_V3,
  4: COMPANY_TABLES_V4,
  5: COMPANY_TABLES_V5,
  6: COMPANY_TABLES,
  7: COMPANY_TABLES_V7,
});
function fail(code) {
  throw Error(`NATIVE_BACKUP_${code}`);
}
function hash(file) {
  const sha = createHash('sha256'),
    fd = fs.openSync(file, 'r'),
    buffer = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null))) sha.update(buffer.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return sha.digest('hex');
}
function safeRoot(root) {
  if (!path.isAbsolute(root) || path.resolve(root) !== root) fail('ROOT_INVALID');
  for (let p = root; ; p = path.dirname(p)) {
    const s = fs.lstatSync(p);
    if (!s.isDirectory() || s.isSymbolicLink()) fail('ROOT_UNSAFE');
    if (p === path.dirname(p)) break;
  }
}
function tree(root, limits, allowSourceHardlinks = false) {
  safeRoot(root);
  const rows = [],
    queue = [''];
  let bytes = 0;
  while (queue.length) {
    const relative = queue.pop(),
      file = path.join(root, relative),
      stat = fs.lstatSync(file);
    if (
      stat.isSymbolicLink() ||
      (!stat.isDirectory() && !stat.isFile()) ||
      (stat.isFile() && stat.nlink !== 1 && !(allowSourceHardlinks && stat.nlink === 2))
    )
      fail('TREE_UNSAFE');
    if (rows.length >= limits.max_entries) fail('ENTRY_LIMIT');
    if (stat.isDirectory()) {
      rows.push({ path: relative.split(path.sep).join('/'), type: 'directory' });
      for (const name of fs.readdirSync(file)) queue.push(path.join(relative, name));
    } else {
      bytes += stat.size;
      if (bytes > limits.max_bytes) fail('BYTE_LIMIT');
      rows.push({
        path: relative.split(path.sep).join('/'),
        type: 'file',
        bytes: stat.size,
        sha256: hash(file),
      });
    }
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}
function equal(a, b, code) {
  if (JSON.stringify(a) !== JSON.stringify(b)) fail(code);
}
function validateSnapshot(s) {
  // Historical format-4 snapshots have neither field and claim no core extension coverage.
  if (Object.hasOwn(s ?? {}, 'core_table_set_version') || Object.hasOwn(s ?? {}, 'core_tables'))
    validateCoreSnapshot(s);
  if (
    !s ||
    s.database !== 'leaf_app_g1b2_v2_20260929' ||
    s.role !== 'leaf_test' ||
    !/^\d+$/.test(s.system_identifier) ||
    s.advisory_locks !== 0 ||
    s.other_sessions !== 0 ||
    !Number.isFinite(Date.parse(s.captured_at))
  )
    fail('DB_FENCE_INVALID');
  if (
    ![0, 1, 2, 3, 4, 5, 7, COMPANY_TABLE_SET_VERSION].includes(s.company_table_set_version) ||
    !s.company_tables ||
    typeof s.company_tables !== 'object' ||
    Array.isArray(s.company_tables)
  )
    fail('COMPANY_TABLE_SET_INVALID');
  const companyTables = Object.keys(s.company_tables);
  if (s.company_table_set_version === 0) {
    if (companyTables.length !== 0) fail('COMPANY_TABLE_SET_INVALID');
  } else {
    const expectedTables = COMPANY_TABLES_BY_VERSION[s.company_table_set_version];
    if (
      companyTables.length !== expectedTables.length ||
      expectedTables.some((table) => !Object.hasOwn(s.company_tables, table))
    )
      fail('COMPANY_TABLE_SET_INVALID');
    for (const table of expectedTables) {
      const snapshot = s.company_tables[table];
      if (
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot) ||
        Object.keys(snapshot).length !== 2 ||
        !Number.isSafeInteger(snapshot.row_count) ||
        snapshot.row_count < 0 ||
        snapshot.row_count > 100000 ||
        typeof snapshot.row_fingerprint !== 'string' ||
        !/^[a-f0-9]{32}$/.test(snapshot.row_fingerprint)
      )
        fail('COMPANY_TABLE_SNAPSHOT_INVALID');
    }
  }
  for (const table of ['accounts', 'connections', 'manual_sends', 'uploads'])
    if (!Array.isArray(s[table]) || s[table].length > 10000) fail('SNAPSHOT_INVALID');
  if (!s.accounts.length || s.connections.length !== s.accounts.length) fail('ACCOUNT_SET_INVALID');
  const accounts = new Map();
  for (const a of s.accounts) {
    if (
      !UUID.test(a.account_id) ||
      typeof a.tenant_id !== 'string' ||
      !a.tenant_id ||
      typeof a.river_user_id !== 'string' ||
      !a.river_user_id ||
      accounts.has(a.account_id) ||
      a.source_account_ref !== `/app/data/whatsapp/${a.account_id}` ||
      a.canonical_source_ref !== `${a.source_account_ref}/wacli.db`
    )
      fail('ACCOUNT_IDENTITY_INVALID');
    accounts.set(a.account_id, a);
  }
  const connections = new Set();
  for (const table of ['connections', 'manual_sends', 'uploads'])
    for (const row of s[table]) {
      const a = accounts.get(row.account_id);
      if (
        !a ||
        row.tenant_id !== a.tenant_id ||
        row.river_user_id !== a.river_user_id ||
        (table === 'connections' ? row.store_path : row.source_account_ref) !== a.source_account_ref
      )
        fail('ROW_IDENTITY_INVALID');
      if (table === 'connections') {
        if (
          connections.has(row.account_id) ||
          typeof row.desired_running !== 'boolean' ||
          typeof row.authenticated !== 'boolean' ||
          row.lease_token === undefined ||
          row.lease_until === undefined ||
          (row.lease_token === null) !== (row.lease_until === null) ||
          (row.lease_until !== null &&
            (!Number.isFinite(Date.parse(row.lease_until)) ||
              Date.parse(row.lease_until) >= Date.now()))
        )
          fail('LEASE_OR_INTENT_INVALID');
        connections.add(row.account_id);
      }
      if (
        table === 'uploads' &&
        (row.staging_root !== '/app/data/whatsapp-uploads' || !UUID.test(row.upload_id))
      )
        fail('UPLOAD_IDENTITY_INVALID');
    }
  return s;
}
function assertCombinedLimits(stores, uploads, limits) {
  let entries = 0,
    bytes = 0;
  for (const row of stores) {
    entries++;
    if (row.type === 'file') bytes += row.bytes;
  }
  for (const row of uploads) {
    entries++;
    if (row.type === 'file') bytes += row.bytes;
  }
  if (entries > limits.max_entries || bytes > limits.max_bytes) fail('COMBINED_LIMIT');
}
function pathExists(filename) {
  try {
    fs.lstatSync(filename);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
function assertTargetsAbsent(targets) {
  const uniqueTargets = new Set();
  for (const target of targets) {
    const resolved = path.resolve(target);
    if (uniqueTargets.has(resolved)) fail('DESTINATION_INVALID');
    uniqueTargets.add(resolved);
    if (pathExists(target)) fail('DESTINATION_EXISTS');
  }
}
function copyTreesAtomically(destination, rootNames, prepare) {
  const parent = path.dirname(destination);
  safeRoot(parent);
  assertTargetsAbsent([destination]);
  const staging = fs.mkdtempSync(path.join(parent, '.native-whatsapp-transaction-'));
  const roots = rootNames.map((name) => path.join(staging, name));
  try {
    const expected = prepare(staging, roots);
    if (!Array.isArray(expected) || expected.length !== rootNames.length)
      fail('TRANSACTION_INVALID');
    equal(fs.readdirSync(staging).sort(), [...rootNames].sort(), 'TRANSACTION_INVALID');
    assertTargetsAbsent([destination]);
    fs.renameSync(staging, destination);
    return expected;
  } catch (error) {
    try {
      if (pathExists(staging)) fs.rmSync(staging, { recursive: true, force: false });
    } catch {
      fail('TRANSACTION_CLEANUP_FAILED');
    }
    throw error;
  }
}
function sameDirectoryIdentity(filename, expected) {
  try {
    const current = fs.lstatSync(filename);
    return (
      current.isDirectory() &&
      !current.isSymbolicLink() &&
      current.dev === expected.dev &&
      current.ino === expected.ino
    );
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
function rollbackPublishedTrees(published, limits) {
  let rollbackFailed = false;
  for (let i = published.length - 1; i >= 0; i--) {
    const item = published[i];
    try {
      // Remove only the exact moved directory while its identity and full contents still match.
      if (!sameDirectoryIdentity(item.target, item.identity)) {
        rollbackFailed = true;
        continue;
      }
      equal(tree(item.target, limits), item.expected, 'ROLLBACK_TARGET_CHANGED');
      fs.rmSync(item.target, { recursive: true, force: false });
    } catch {
      rollbackFailed = true;
    }
  }
  return rollbackFailed;
}
function copyTreesTransaction(destination, rootNames, limits, prepare) {
  const targets = rootNames.map((name) => path.join(destination, name));
  assertTargetsAbsent(targets);
  // Stage both trees under one unique sibling root so a failed second copy publishes neither.
  const transactionRoot = fs.mkdtempSync(path.join(destination, '.native-whatsapp-transaction-'));
  const stagedRoots = rootNames.map((name) => path.join(transactionRoot, name));
  const published = [];
  try {
    const expected = prepare(transactionRoot, stagedRoots);
    if (!Array.isArray(expected) || expected.length !== targets.length) fail('TRANSACTION_INVALID');
    assertTargetsAbsent(targets);
    for (let i = 0; i < targets.length; i++) {
      if (pathExists(targets[i])) fail('DESTINATION_EXISTS');
      const identity = fs.lstatSync(stagedRoots[i]);
      if (!identity.isDirectory() || identity.isSymbolicLink()) fail('STAGING_INVALID');
      fs.renameSync(stagedRoots[i], targets[i]);
      published.push({ target: targets[i], identity, expected: expected[i] });
    }
    fs.rmdirSync(transactionRoot);
    return expected;
  } catch (error) {
    const rollbackFailed = rollbackPublishedTrees(published, limits);
    let transactionCleanupFailed = false;
    try {
      fs.rmSync(transactionRoot, { recursive: true, force: false });
    } catch {
      transactionCleanupFailed = true;
    }
    if (rollbackFailed || transactionCleanupFailed) fail('ROLLBACK_FAILED');
    throw error;
  }
}
function copyTree(source, destination, limits, allowSourceHardlinks = false, expected) {
  const before = tree(source, limits, allowSourceHardlinks);
  if (expected) equal(before, expected, 'SOURCE_CHANGED');
  if (fs.existsSync(destination)) fail('DESTINATION_EXISTS');
  safeRoot(path.dirname(destination));
  fs.cpSync(source, destination, {
    recursive: true,
    errorOnExist: true,
    force: false,
    dereference: false,
  });
  equal(tree(destination, limits), before, 'COPY_MISMATCH');
  equal(tree(source, limits, allowSourceHardlinks), before, 'SOURCE_CHANGED');
  return before;
}
function mapped(root, linux) {
  if (
    typeof linux !== 'string' ||
    !linux.startsWith('/app/data/') ||
    path.posix.normalize(linux) !== linux ||
    linux.includes('\\') ||
    linux.includes('\0')
  )
    fail('REFERENCE_OUTSIDE_ROOT');
  return path.join(root, ...linux.slice('/app/data/'.length).split('/'));
}
function checkContent(root, snapshot) {
  validateSnapshot(snapshot);
  safeRoot(root);
  const expected = snapshot.accounts.map((a) => a.account_id).sort();
  equal(fs.readdirSync(path.join(root, 'whatsapp')).sort(), expected, 'UNREGISTERED_STORE');
  let databases = 0,
    media = 0,
    uploads = 0;
  for (const account of snapshot.accounts) {
    for (const name of ['session.db', 'wacli.db']) {
      const filename = mapped(root, `${account.source_account_ref}/${name}`);
      const db = new DatabaseSync(filename, { readOnly: true });
      try {
        const checks = db.prepare('PRAGMA integrity_check').all();
        if (checks.length !== 1 || checks[0].integrity_check !== 'ok') fail('SQLITE_INTEGRITY');
        if (db.prepare('PRAGMA foreign_key_check').all().length) fail('SQLITE_FOREIGN_KEYS');
        if (name === 'session.db') {
          if (
            !db
              .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1",
              )
              .get()
          )
            fail('SESSION_SCHEMA');
        } else {
          for (const row of db
            .prepare(
              "SELECT local_path,file_length,file_sha256 FROM messages WHERE local_path IS NOT NULL AND local_path <> ''",
            )
            .iterate()) {
            if (!row.local_path.startsWith(account.source_account_ref + '/'))
              fail('MEDIA_OUTSIDE_ACCOUNT');
            const file = mapped(root, row.local_path),
              stat = fs.lstatSync(file);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('MEDIA_UNSAFE');
            if (row.file_length !== null && stat.size !== row.file_length) fail('MEDIA_LENGTH');
            if (
              row.file_sha256 !== null &&
              (!(row.file_sha256 instanceof Uint8Array) ||
                Buffer.from(row.file_sha256).toString('hex') !== hash(file))
            )
              fail('MEDIA_HASH');
            media++;
          }
        }
        databases++;
      } finally {
        db.close();
      }
    }
  }
  for (const row of snapshot.uploads) {
    const filename = path.join(root, 'whatsapp-uploads', row.upload_id, 'payload');
    // Expired/removed uploads may have been deleted by the legitimate cleaner.
    // Missing bytes for unexpired upload rows are never accepted.
    if (!fs.existsSync(filename)) {
      if (
        !Number.isFinite(Date.parse(row.expires_at)) ||
        Date.parse(row.expires_at) > Date.parse(snapshot.captured_at)
      )
        fail('UPLOAD_MISSING');
      continue;
    }
    const s = fs.lstatSync(filename);
    if (
      !s.isFile() ||
      s.isSymbolicLink() ||
      !HASH.test(row.sha256) ||
      s.size !== Number(row.byte_length) ||
      hash(filename) !== row.sha256
    )
      fail('UPLOAD_HASH');
    uploads++;
  }
  return { databases, media, uploads };
}
function run(input) {
  if (!input || !['inspect', 'inspect-source', 'copy', 'restore'].includes(input.mode))
    fail('MODE_INVALID');
  if (
    !Number.isSafeInteger(input.max_entries) ||
    input.max_entries < 1 ||
    input.max_entries > 100000 ||
    !Number.isSafeInteger(input.max_bytes) ||
    input.max_bytes < 1 ||
    input.max_bytes > 1073741824
  )
    fail('LIMITS_INVALID');
  validateSnapshot(input.snapshot);
  if (input.mode === 'inspect' || input.mode === 'inspect-source') {
    const sourceHardlinks = input.mode === 'inspect-source';
    const stores = tree(path.join(input.source, 'whatsapp'), input, sourceHardlinks),
      uploads = tree(path.join(input.source, 'whatsapp-uploads'), input, sourceHardlinks);
    equal(
      fs.readdirSync(path.join(input.source, 'whatsapp')).sort(),
      input.snapshot.accounts.map((a) => a.account_id).sort(),
      'UNREGISTERED_STORE',
    );
    for (const a of input.snapshot.accounts)
      for (const name of ['session.db', 'wacli.db'])
        if (!stores.some((r) => r.type === 'file' && r.path === `${a.account_id}/${name}`))
          fail('SESSION_OR_STORE_MISSING');
    for (const row of input.snapshot.uploads)
      if (
        !uploads.some((r) => r.type === 'file' && r.path === `${row.upload_id}/payload`) &&
        (!Number.isFinite(Date.parse(row.expires_at)) ||
          Date.parse(row.expires_at) > Date.parse(input.snapshot.captured_at))
      )
        fail('UPLOAD_MISSING');
    assertCombinedLimits(stores, uploads, input);
    return { success: true, stores, uploads };
  }
  if (input.mode === 'copy') {
    safeRoot(input.source);
    if (
      !path.isAbsolute(input.destination) ||
      path.resolve(input.destination) !== input.destination
    )
      fail('ROOT_INVALID');
    safeRoot(path.dirname(input.destination));
    const storeSource = path.join(input.source, 'whatsapp'),
      uploadSource = path.join(input.source, 'whatsapp-uploads');
    const stores = tree(storeSource, input, true),
      uploads = tree(uploadSource, input, true);
    assertCombinedLimits(stores, uploads, input);
    copyTreesAtomically(input.destination, ['whatsapp', 'whatsapp-uploads'], (_, stagedRoots) => {
      copyTree(storeSource, stagedRoots[0], input, true, stores);
      copyTree(uploadSource, stagedRoots[1], input, true, uploads);
      equal(tree(storeSource, input, true), stores, 'SOURCE_CHANGED');
      equal(tree(uploadSource, input, true), uploads, 'SOURCE_CHANGED');
      return [stores, uploads];
    });
    return { success: true, stores, uploads };
  }
  safeRoot(input.source);
  safeRoot(input.destination);
  const storeSource = path.join(input.source, 'whatsapp'),
    uploadSource = path.join(input.source, 'whatsapp-uploads');
  const stores = tree(storeSource, input),
    uploads = tree(uploadSource, input);
  equal(stores, input.stores, 'ARCHIVE_HASH');
  equal(uploads, input.uploads, 'ARCHIVE_HASH');
  assertCombinedLimits(stores, uploads, input);
  let result;
  copyTreesTransaction(
    input.destination,
    ['whatsapp', 'whatsapp-uploads'],
    input,
    (transactionRoot, stagedRoots) => {
      copyTree(storeSource, stagedRoots[0], input, false, stores);
      copyTree(uploadSource, stagedRoots[1], input, false, uploads);
      for (let i = 0; i < stagedRoots.length; i++)
        for (const row of tree(stagedRoots[i], input))
          fs.chmodSync(
            path.join(stagedRoots[i], row.path),
            row.type === 'directory' ? 0o700 : 0o600,
          );
      result = checkContent(transactionRoot, input.snapshot);
      // SQLite may recreate shm in the isolated writable copy. Original archive remains exact.
      equal(tree(storeSource, input), input.stores, 'ARCHIVE_CHANGED');
      equal(tree(uploadSource, input), input.uploads, 'ARCHIVE_CHANGED');
      return [stores, uploads];
    },
  );
  return { success: true, ...result, session_network_verified: false };
}
module.exports = {
  hash,
  tree,
  copyTree,
  validateSnapshot,
  checkContent,
  run,
  COMPANY_TABLE_SET_VERSION,
  COMPANY_TABLES,
  COMPANY_TABLES_V1,
  COMPANY_TABLES_V2,
  COMPANY_TABLES_V3,
  COMPANY_TABLES_V4,
  COMPANY_TABLES_V5,
  COMPANY_TABLES_V7,
  CORE_TABLES_BY_VERSION,
  validateCoreSnapshot,
};
if (require.main === module) {
  try {
    console.log(JSON.stringify(run(JSON.parse(fs.readFileSync(0, 'utf8')))));
  } catch (error) {
    console.log(
      JSON.stringify({
        success: false,
        error_code: /^NATIVE_BACKUP_[A-Z_]+$/.test(error.message)
          ? error.message
          : 'NATIVE_BACKUP_WORKER_FAILED',
        manual_review_required: true,
      }),
    );
    process.exitCode = 1;
  }
}
