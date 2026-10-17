'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { execFileSync } = require('node:child_process');

const CONTAINER_STATES = new Set([
  'created',
  'restarting',
  'running',
  'paused',
  'exited',
  'dead',
  'removing',
]);

function pathExists(filename) {
  try {
    fs.lstatSync(filename);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function windowsReparsePoints(paths) {
  if (process.platform !== 'win32' || paths.length === 0) return new Set();
  const payload = Buffer.from(JSON.stringify(paths), 'utf8').toString('base64');
  const command =
    `$paths=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')));` +
    '$bad=@();foreach($p in $paths){$i=Get-Item -LiteralPath $p -Force -ErrorAction Stop;' +
    'if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0){$bad+= $p}};' +
    'ConvertTo-Json -InputObject ([ordered]@{paths=@($bad)}) -Compress';
  try {
    const output = execFileSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
      { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 15000 },
    );
    const result = JSON.parse(output);
    if (!result || !Array.isArray(result.paths)) throw Error('invalid reparse response');
    return new Set(result.paths.map((item) => path.resolve(item).toLowerCase()));
  } catch {
    throw Error('RELOCATION_REPARSE_CHECK_FAILED');
  }
}

function assertNoRedirectedAncestors(filename, inspectReparse = windowsReparsePoints) {
  const absolute = path.resolve(filename);
  const { root } = path.parse(absolute);
  let current = root;
  const parts = absolute.slice(root.length).split(path.sep).filter(Boolean);
  const existing = [];
  for (const part of ['', ...parts]) {
    if (part) current = path.join(current, part);
    if (!pathExists(current)) continue;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw Error('RELOCATION_REPARSE_PATH_DENIED');
    existing.push(current);
  }
  const redirected = inspectReparse(existing);
  if (existing.some((item) => redirected.has(path.resolve(item).toLowerCase())))
    throw Error('RELOCATION_REPARSE_PATH_DENIED');
}

function assertDestinationAbsent(destination, inspectReparse = windowsReparsePoints) {
  assertNoRedirectedAncestors(destination, inspectReparse);
  if (pathExists(destination)) throw Error('RELOCATION_DESTINATION_EXISTS');
  const parent = path.dirname(path.resolve(destination));
  if (pathExists(parent) && !fs.lstatSync(parent).isDirectory())
    throw Error('RELOCATION_PARENT_INVALID');
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function checkedSourceRoots(rows, inspectReparse = windowsReparsePoints) {
  if (!Array.isArray(rows) || rows.length === 0) throw Error('RELOCATION_SOURCE_ROOTS_REQUIRED');
  const roots = [];
  for (const value of rows) {
    if (typeof value !== 'string' || !value || value.trim() !== value || !path.isAbsolute(value))
      throw Error('RELOCATION_SOURCE_ROOT_INVALID');
    const root = path.resolve(value);
    if (path.parse(root).root === root) throw Error('RELOCATION_SOURCE_ROOT_TOO_BROAD');
    assertNoRedirectedAncestors(root, inspectReparse);
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('RELOCATION_SOURCE_ROOT_INVALID');
    if (roots.some((existing) => path.relative(existing, root) === ''))
      throw Error('RELOCATION_SOURCE_ROOT_DUPLICATE');
    roots.push(root);
  }
  return roots;
}

function assertSourceWithinRoots(
  source,
  roots,
  errorCode = 'RELOCATION_SOURCE_OUTSIDE_APPROVED_ROOT',
  inspectReparse = windowsReparsePoints,
) {
  if (typeof source !== 'string' || !source || !path.isAbsolute(source))
    throw Error('RELOCATION_SOURCE_PATH_INVALID');
  const absolute = path.resolve(source);
  if (!roots.some((root) => isWithin(root, absolute))) throw Error(errorCode);
  assertNoRedirectedAncestors(absolute, inspectReparse);
  return absolute;
}

function checkedAccounts(rows, roots, inspectReparse = windowsReparsePoints) {
  if (!Array.isArray(rows) || !rows.length) throw Error('RELOCATION_ACCOUNTS_REQUIRED');
  if (!Array.isArray(roots) || roots.length === 0) throw Error('RELOCATION_SOURCE_ROOTS_REQUIRED');
  const ids = new Set();
  const sources = new Set();
  return rows.map((row) => {
    for (const name of ['account_id', 'river_user_id', 'tenant_id', 'source_store_path']) {
      if (typeof row[name] !== 'string' || !row[name] || row[name].trim() !== row[name])
        throw Error('RELOCATION_ACCOUNT_INVALID');
    }
    const source = assertSourceWithinRoots(
      row.source_store_path,
      roots,
      'RELOCATION_SOURCE_OUTSIDE_APPROVED_ROOT',
      inspectReparse,
    );
    const sourceKey = source.toLowerCase();
    if (
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.account_id) ||
      ids.has(row.account_id) ||
      sources.has(sourceKey)
    )
      throw Error('RELOCATION_ACCOUNT_CONFLICT');
    ids.add(row.account_id);
    sources.add(sourceKey);
    const target = `/app/data/whatsapp/${row.account_id}`;
    return {
      ...row,
      source_store_path: source,
      target_store_path: target,
      target_canonical_source_ref: `${target}/wacli.db`,
    };
  });
}

function mappedMediaPath(source, target, value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !value || !path.isAbsolute(value))
    throw Error('RELOCATION_MEDIA_PATH_INVALID');
  const relative = path.relative(source, value);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw Error('RELOCATION_MEDIA_OUTSIDE_SOURCE');
  return `${target}/${relative.split(path.sep).join('/')}`;
}

function digest(file) {
  const hash = createHash('sha256');
  const handle = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let count;
    while ((count = fs.readSync(handle, buffer, 0, buffer.length, null)))
      hash.update(buffer.subarray(0, count));
  } finally {
    fs.closeSync(handle);
  }
  return hash.digest('hex');
}

function inventoryTree(
  root,
  { allowHardLinks = false, identities = false, inspectReparse = windowsReparsePoints } = {},
) {
  assertNoRedirectedAncestors(root, inspectReparse);
  const rootStat = fs.lstatSync(root, identities ? { bigint: true } : undefined);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw Error('RELOCATION_SOURCE_DIRECTORY_INVALID');
  const entries = [];
  const queue = [root];
  while (queue.length) {
    const current = queue.pop();
    const stat = fs.lstatSync(current, identities ? { bigint: true } : undefined);
    if (stat.isSymbolicLink()) throw Error('RELOCATION_REPARSE_PATH_DENIED');
    const relative = path.relative(root, current);
    if (stat.isSocket()) {
      if (path.basename(current) === '.send.sock') continue;
      throw Error('RELOCATION_FILE_TYPE_INVALID');
    }
    if (path.basename(current) === '.send.sock')
      throw Error('RELOCATION_RECEIVER_SOCKET_NAME_NOT_SOCKET');
    if (stat.isDirectory()) {
      if (relative) {
        const entry = { relative, type: 'directory' };
        if (identities) {
          entry.device = stat.dev.toString();
          entry.inode = stat.ino.toString();
        }
        entries.push(entry);
      }
      for (const name of fs.readdirSync(current)) queue.push(path.join(current, name));
      continue;
    }
    if (!stat.isFile() || (!allowHardLinks && stat.nlink !== (identities ? 1n : 1)))
      throw Error('RELOCATION_FILE_TYPE_INVALID');
    const entry = { relative, type: 'file', bytes: Number(stat.size), sha256: digest(current) };
    if (identities) {
      entry.device = stat.dev.toString();
      entry.inode = stat.ino.toString();
    }
    entries.push(entry);
  }
  return entries.sort((a, b) => a.relative.localeCompare(b.relative));
}

function directoryIdentity(directory) {
  const stat = fs.lstatSync(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('RELOCATION_DIRECTORY_INVALID');
  return { device: stat.dev.toString(), inode: stat.ino.toString() };
}

function regularTree(root, { inspectReparse = windowsReparsePoints } = {}) {
  return inventoryTree(root, { inspectReparse })
    .filter((entry) => entry.type === 'file')
    .map(({ relative, bytes, sha256 }) => ({ relative, bytes, sha256 }));
}

function copyVerified(source, destination, { inspectReparse = windowsReparsePoints } = {}) {
  const before = inventoryTree(source, { inspectReparse });
  assertDestinationAbsent(destination, inspectReparse);
  fs.mkdirSync(destination);
  try {
    fs.cpSync(source, destination, {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (current) => {
        const stat = fs.lstatSync(current);
        if (path.basename(current) === '.send.sock' && !stat.isSocket())
          throw Error('RELOCATION_RECEIVER_SOCKET_NAME_NOT_SOCKET');
        return !(stat.isSocket() && path.basename(current) === '.send.sock');
      },
    });
    const copied = inventoryTree(destination, { inspectReparse });
    if (
      JSON.stringify(before) !== JSON.stringify(copied) ||
      JSON.stringify(before) !== JSON.stringify(inventoryTree(source, { inspectReparse }))
    )
      throw Error('RELOCATION_COPY_OR_SOURCE_DRIFT');
    return copied
      .filter((entry) => entry.type === 'file')
      .map(({ relative, bytes, sha256 }) => ({
        relative,
        bytes,
        sha256,
      }));
  } catch (error) {
    try {
      removeOwnedDirectory(destination, inspectReparse);
    } catch {
      throw Error('RELOCATION_COPY_ROLLBACK_FAILED');
    }
    throw error;
  }
}

function removeOwnedDirectory(directory, inspectReparse = windowsReparsePoints) {
  if (!pathExists(directory)) return;
  assertNoRedirectedAncestors(directory, inspectReparse);
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('RELOCATION_CLEANUP_PATH_INVALID');
  fs.rmSync(directory, { recursive: true, force: false });
}

function relocateSQLite(
  directory,
  account,
  externalRoots = [],
  externalBackup,
  { inspectReparse = windowsReparsePoints } = {},
) {
  let media = 0;
  for (const name of ['session.db', 'wacli.db']) {
    const filename = path.join(directory, name);
    if (!fs.existsSync(filename)) throw Error('RELOCATION_SQLITE_MISSING');
    const db = new DatabaseSync(filename);
    try {
      if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
        throw Error('RELOCATION_SQLITE_INTEGRITY_FAILED');
      if (name === 'session.db') continue;
      db.exec('BEGIN IMMEDIATE');
      const rows = db
        .prepare(
          "SELECT rowid,local_path,file_length,file_sha256 FROM messages WHERE local_path IS NOT NULL AND local_path <> ''",
        )
        .all();
      const update = db.prepare('UPDATE messages SET local_path=? WHERE rowid=? AND local_path=?');
      for (const row of rows) {
        let target, file;
        try {
          target = mappedMediaPath(
            account.source_store_path,
            account.target_store_path,
            row.local_path,
          );
          file = path.join(directory, path.relative(account.source_store_path, row.local_path));
        } catch (error) {
          if (
            error.message !== 'RELOCATION_MEDIA_OUTSIDE_SOURCE' ||
            !externalBackup ||
            !externalRoots.some((root) => isWithin(root, path.resolve(row.local_path)))
          )
            throw error;
          const source = row.local_path;
          assertNoRedirectedAncestors(source, inspectReparse);
          const sourceStat = fs.lstatSync(source);
          if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.nlink !== 1)
            throw Error('RELOCATION_EXTERNAL_MEDIA_INVALID');
          const hash = digest(source);
          const extension = path.extname(source);
          if (!/^\.[a-zA-Z0-9]{1,10}$/.test(extension))
            throw Error('RELOCATION_EXTERNAL_EXTENSION_INVALID');
          const filename = hash + extension;
          fs.mkdirSync(path.join(directory, 'external-media'), { recursive: true });
          fs.mkdirSync(externalBackup, { recursive: true });
          file = path.join(directory, 'external-media', filename);
          for (const destination of [path.join(externalBackup, filename), file]) {
            if (!pathExists(destination))
              fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
            if (digest(destination) !== hash) throw Error('RELOCATION_EXTERNAL_COPY_FAILED');
          }
          if (digest(source) !== hash) throw Error('RELOCATION_EXTERNAL_SOURCE_DRIFT');
          target = `${account.target_store_path}/external-media/${filename}`;
        }
        if (!pathExists(file)) throw Error('RELOCATION_MEDIA_MISSING');
        if (row.file_length !== null && fs.statSync(file).size !== row.file_length)
          throw Error('RELOCATION_MEDIA_LENGTH_MISMATCH');
        if (
          row.file_sha256 !== null &&
          (!(row.file_sha256 instanceof Uint8Array) ||
            Buffer.from(row.file_sha256).toString('hex') !== digest(file))
        )
          throw Error('RELOCATION_MEDIA_HASH_MISMATCH');
        if (update.run(target, row.rowid, row.local_path).changes !== 1)
          throw Error('RELOCATION_MEDIA_UPDATE_FAILED');
        media++;
      }
      db.exec('COMMIT');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
        throw Error('RELOCATION_SQLITE_INTEGRITY_FAILED');
    } finally {
      db.close();
    }
  }
  return media;
}

function winPath(value) {
  if (typeof value !== 'string' || !value) return null;
  const normalized = value.replace(/^\\\\\?\\/, '');
  if (/^[a-z]:[\\/]/i.test(normalized)) return path.win32.resolve(normalized);
  const dockerDesktop = normalized.match(/^\/run\/desktop\/mnt\/host\/([a-z])(?:\/(.*))?$/i);
  if (dockerDesktop)
    return path.win32.resolve(
      `${dockerDesktop[1]}:\\${(dockerDesktop[2] || '').replaceAll('/', '\\')}`,
    );
  return null;
}

function pathsOverlap(first, second) {
  return isWithin(first, second) || isWithin(second, first);
}

function dockerMountCanWrite(mount, roots) {
  if (!mount || typeof mount !== 'object' || typeof mount.Destination !== 'string')
    throw Error('RELOCATION_CONTAINER_MOUNT_UNVERIFIED');
  if (mount.RW !== true && mount.RW !== false) throw Error('RELOCATION_CONTAINER_MOUNT_UNVERIFIED');
  if (!mount.RW) return false;
  const destination = path.posix.normalize(mount.Destination);
  if (pathsOverlap('/app/data', destination)) return true;
  if (mount.Type !== 'bind') return false;
  const host = winPath(mount.Source);
  if (!host) throw Error('RELOCATION_CONTAINER_MOUNT_SOURCE_UNVERIFIED');
  return roots.some((root) => pathsOverlap(path.win32.resolve(root), host));
}

function assertDockerWritersStopped(roots, execute = execFileSync) {
  let idsText;
  try {
    idsText = execute('docker', ['ps', '--all', '--quiet', '--no-trunc'], {
      encoding: 'utf8',
      stdio: 'pipe',
      windowsHide: true,
      timeout: 15000,
    });
  } catch {
    throw Error('RELOCATION_CONTAINER_INVENTORY_FAILED');
  }
  if (typeof idsText !== 'string') throw Error('RELOCATION_CONTAINER_INVENTORY_FAILED');
  const ids = idsText
    .split(/\r?\n/)
    .map((id) => id.trim())
    .filter(Boolean);
  if (ids.some((id) => !/^[a-f0-9]{64}$/i.test(id)) || new Set(ids).size !== ids.length)
    throw Error('RELOCATION_CONTAINER_INVENTORY_INVALID');
  if (!ids.length) return;
  let inspected;
  try {
    const json = execute('docker', ['inspect', '--type', 'container', ...ids], {
      encoding: 'utf8',
      stdio: 'pipe',
      windowsHide: true,
      timeout: 15000,
    });
    inspected = JSON.parse(json);
  } catch {
    throw Error('RELOCATION_CONTAINER_INSPECTION_FAILED');
  }
  if (!Array.isArray(inspected) || inspected.length !== ids.length)
    throw Error('RELOCATION_CONTAINER_INVENTORY_INCOMPLETE');
  const seen = new Set();
  for (const container of inspected) {
    const id = container?.Id?.toLowerCase();
    const state = container?.State?.Status;
    if (!ids.includes(id) || seen.has(id) || !CONTAINER_STATES.has(state))
      throw Error('RELOCATION_CONTAINER_STATE_UNVERIFIED');
    seen.add(id);
    if (['exited', 'dead'].includes(state)) continue;
    if (!Array.isArray(container.Mounts)) throw Error('RELOCATION_CONTAINER_MOUNTS_UNVERIFIED');
    if (container.Mounts.some((mount) => dockerMountCanWrite(mount, roots)))
      throw Error('RELOCATION_CONTAINER_WRITER_PRESENT');
  }
}

function assertWritersStopped(repo, accounts, plan, targets, execute = execFileSync) {
  const roots = [
    path.join(repo, 'api', 'server'),
    path.join(repo, 'packages', 'api'),
    ...accounts.map((account) => account.source_store_path),
    plan.source_upload_root,
    ...plan.external_media_roots,
    ...targets,
    path.join(repo, 'data', 'runtime'),
    path.join(repo, 'infrastructure', 'runtime', 'private'),
  ];
  const command =
    `$roots=ConvertFrom-Json '${JSON.stringify(roots).replace(/'/g, "''")}';` +
    `foreach($p in (Get-CimInstance Win32_Process -ErrorAction Stop)){if($p.ProcessId -eq ${process.pid}){continue};if($p.Name -in @('node.exe','wacli.exe')){` +
    'if([string]::IsNullOrWhiteSpace($p.CommandLine)){exit 2};foreach($r in $roots){' +
    'if($p.CommandLine.IndexOf($r,[StringComparison]::OrdinalIgnoreCase)-ge 0){exit 3}}}};exit 0';
  try {
    execute(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
      { stdio: 'pipe', windowsHide: true, timeout: 15000 },
    );
  } catch (error) {
    if (error.status === 2) throw Error('RELOCATION_WRITER_IDENTITY_UNVERIFIED');
    if (error.status === 3) throw Error('RELOCATION_SOURCE_WRITER_PRESENT');
    throw Error('RELOCATION_WRITER_CHECK_FAILED');
  }
  assertDockerWritersStopped(roots, execute);
}

function persistJournal(handle, journal) {
  const text = JSON.stringify(journal, null, 2);
  fs.ftruncateSync(handle, 0);
  fs.writeSync(handle, text, 0, 'utf8');
  fs.fsyncSync(handle);
}

function createJournaledDirectory(
  directory,
  journal,
  handle,
  collection = 'created_transaction_directories',
  inspectReparse = windowsReparsePoints,
) {
  assertDestinationAbsent(directory, inspectReparse);
  journal.pending_directory = directory;
  persistJournal(handle, journal);
  fs.mkdirSync(directory);
  journal[collection].push(directory);
  journal.pending_directory = null;
  persistJournal(handle, journal);
}

function createDirectories(
  directory,
  journal,
  handle,
  collection = 'created_transaction_directories',
  inspectReparse = windowsReparsePoints,
) {
  const missing = [];
  let current = path.resolve(directory);
  while (!pathExists(current)) {
    missing.push(current);
    const parent = path.dirname(current);
    if (parent === current) throw Error('RELOCATION_PARENT_MISSING');
    current = parent;
  }
  assertNoRedirectedAncestors(current, inspectReparse);
  if (!fs.lstatSync(current).isDirectory()) throw Error('RELOCATION_PARENT_INVALID');
  for (const item of missing.reverse())
    createJournaledDirectory(item, journal, handle, collection, inspectReparse);
}

function sameFileIdentity(first, second) {
  const a = fs.statSync(first, { bigint: true });
  const b = fs.statSync(second, { bigint: true });
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino !== 0n && a.ino === b.ino;
}

function moveDirectoryExclusive(source, destination) {
  const payload = Buffer.from(JSON.stringify({ source, destination }), 'utf8').toString('base64');
  const command =
    `$p=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')));` +
    '[IO.Directory]::Move($p.source,$p.destination)';
  try {
    execFileSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
      { stdio: 'pipe', windowsHide: true, timeout: 15000 },
    );
  } catch {
    throw Error('RELOCATION_PUBLISH_FAILED');
  }
}

function publishTree(
  source,
  destination,
  journal,
  handle,
  moveDirectory = moveDirectoryExclusive,
  inspectReparse = windowsReparsePoints,
) {
  const entries = inventoryTree(source, { identities: true, inspectReparse });
  const rootIdentity = directoryIdentity(source);
  assertDestinationAbsent(destination, inspectReparse);
  journal.pending_publish = { source, destination, root_identity: rootIdentity, entries };
  persistJournal(handle, journal);
  moveDirectory(source, destination);
  const published = inventoryTree(destination, { identities: true, inspectReparse });
  if (
    JSON.stringify(entries) !== JSON.stringify(published) ||
    JSON.stringify(rootIdentity) !== JSON.stringify(directoryIdentity(destination))
  )
    throw Error('RELOCATION_PUBLISH_VERIFICATION_FAILED');
  journal.created_publishes.push({ destination, root_identity: rootIdentity, entries });
  journal.pending_publish = null;
  persistJournal(handle, journal);
}

function rollbackJournal(journal, handle, inspectReparse = windowsReparsePoints) {
  const errors = [];
  const files = [...journal.created_files];
  if (journal.pending_file) files.push(journal.pending_file);
  for (const entry of files.reverse()) {
    try {
      if (!pathExists(entry.destination)) continue;
      assertNoRedirectedAncestors(entry.destination, inspectReparse);
      const targetStat = fs.statSync(entry.destination, { bigint: true });
      const sourceExists = pathExists(entry.source);
      const sourceMatches = sourceExists && sameFileIdentity(entry.source, entry.destination);
      const recordedIdentityMatches =
        entry.device !== undefined &&
        targetStat.dev.toString() === entry.device &&
        targetStat.ino.toString() === entry.inode;
      if (
        (!sourceMatches && !recordedIdentityMatches) ||
        digest(entry.destination) !== entry.sha256
      )
        throw Error('RELOCATION_ROLLBACK_FILE_OWNERSHIP_UNVERIFIED');
      fs.unlinkSync(entry.destination);
    } catch (error) {
      errors.push(error.message);
    }
  }
  const publishes = [...journal.created_publishes];
  if (journal.pending_publish) publishes.push(journal.pending_publish);
  for (const publish of publishes.reverse()) {
    try {
      if (!pathExists(publish.destination)) continue;
      assertNoRedirectedAncestors(publish.destination, inspectReparse);
      const actual = inventoryTree(publish.destination, { identities: true, inspectReparse });
      if (
        JSON.stringify(actual) !== JSON.stringify(publish.entries) ||
        JSON.stringify(directoryIdentity(publish.destination)) !==
          JSON.stringify(publish.root_identity)
      )
        throw Error('RELOCATION_ROLLBACK_PUBLISH_OWNERSHIP_UNVERIFIED');
      removeOwnedDirectory(publish.destination, inspectReparse);
    } catch (error) {
      errors.push(error.message);
    }
  }
  for (const directory of [...journal.created_directories].reverse()) {
    try {
      if (!pathExists(directory)) continue;
      assertNoRedirectedAncestors(directory, inspectReparse);
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || fs.readdirSync(directory).length !== 0)
        throw Error('RELOCATION_ROLLBACK_DIRECTORY_NOT_EMPTY');
      fs.rmdirSync(directory);
    } catch (error) {
      errors.push(error.message);
    }
  }
  journal.pending_file = null;
  journal.pending_directory = null;
  journal.pending_publish = null;
  journal.rollback_errors = errors;
  journal.status = errors.length ? 'rollback_failed' : 'rolled_back';
  persistJournal(handle, journal);
  if (errors.length) throw Error('RELOCATION_ROLLBACK_FAILED');
}

function validatePlan(plan, { inspectReparse = windowsReparsePoints } = {}) {
  if (!plan || typeof plan !== 'object' || plan.format_version !== 1)
    throw Error('RELOCATION_PLAN_INVALID');
  const roots = checkedSourceRoots(plan.approved_source_roots, inspectReparse);
  const accounts = checkedAccounts(plan.accounts, roots, inspectReparse);
  if (!plan.tenant_id || accounts.some((account) => account.tenant_id !== plan.tenant_id))
    throw Error('RELOCATION_SCOPE_INVALID');
  const sourceUploadRoot = assertSourceWithinRoots(
    plan.source_upload_root,
    roots,
    'RELOCATION_UPLOAD_SOURCE_OUTSIDE_APPROVED_ROOT',
    inspectReparse,
  );
  const externalRoots = plan.external_media_roots;
  if (!Array.isArray(externalRoots)) throw Error('RELOCATION_EXTERNAL_ROOTS_REQUIRED');
  const checkedExternalRoots = externalRoots.map((root) =>
    assertSourceWithinRoots(
      root,
      roots,
      'RELOCATION_EXTERNAL_SOURCE_OUTSIDE_APPROVED_ROOT',
      inspectReparse,
    ),
  );
  for (const root of checkedExternalRoots) {
    if (!fs.lstatSync(root).isDirectory()) throw Error('RELOCATION_EXTERNAL_ROOT_INVALID');
  }
  return { roots, accounts, sourceUploadRoot, externalRoots: checkedExternalRoots };
}

function run(plan, dependencies = {}) {
  const platform = dependencies.platform || process.platform;
  const inspectReparse = dependencies.inspectReparse || windowsReparsePoints;
  if (platform !== 'win32') throw Error('RELOCATION_PLATFORM_INVALID');
  const repo = path.resolve(dependencies.repoRoot || path.resolve(__dirname, '../..'));
  const formal = path.resolve(dependencies.formalRoot || path.join(repo, 'data', 'runtime'));
  const privateRoot = path.resolve(dependencies.privateRoot || path.join(__dirname, 'private'));
  if (plan?.target_host_root !== formal || !pathExists(privateRoot))
    throw Error('RELOCATION_ROOT_INVALID');
  assertNoRedirectedAncestors(formal, inspectReparse);
  assertNoRedirectedAncestors(privateRoot, inspectReparse);
  if (!fs.lstatSync(formal).isDirectory() || !fs.lstatSync(privateRoot).isDirectory())
    throw Error('RELOCATION_TARGET_ROOT_MISSING');

  const { accounts, sourceUploadRoot, externalRoots } = validatePlan(plan, { inspectReparse });
  const sources = [
    ...accounts.map((account) => account.source_store_path),
    sourceUploadRoot,
    ...externalRoots,
  ];
  for (const source of sources) inventoryTree(source, { inspectReparse });
  const whatsappTarget = path.join(formal, 'whatsapp');
  const uploadTarget = path.join(formal, 'whatsapp-uploads');
  const output = path.join(privateRoot, 'relocation.json');
  const transactionId = (dependencies.idFactory || randomUUID)();
  if (!/^[a-f0-9-]{36}$/i.test(transactionId)) throw Error('RELOCATION_TRANSACTION_ID_INVALID');
  const stageRoot = path.join(formal, `.whatsapp-relocation-${transactionId}.stage`);
  const backupsRoot = path.join(privateRoot, 'backups');
  const backupRoot = path.join(backupsRoot, `whatsapp-relocation-${transactionId}`);
  const journalPath = path.join(privateRoot, `relocation-${transactionId}.journal.json`);
  const destinations = [whatsappTarget, uploadTarget, output, stageRoot, backupRoot, journalPath];
  for (const destination of destinations) assertDestinationAbsent(destination, inspectReparse);
  const writerCheck = dependencies.writerCheck || assertWritersStopped;
  writerCheck(repo, accounts, plan, [whatsappTarget, uploadTarget, backupRoot, stageRoot]);

  const journal = {
    format_version: 1,
    transaction_id: transactionId,
    status: 'preparing',
    created_utc: new Date().toISOString(),
    stage_root: stageRoot,
    backup_root: backupRoot,
    created_directories: [],
    created_transaction_directories: [],
    created_files: [],
    created_publishes: [],
    pending_directory: null,
    pending_file: null,
    pending_publish: null,
    rollback_errors: [],
  };
  let journalHandle;
  try {
    journalHandle = fs.openSync(journalPath, 'wx', 0o600);
    persistJournal(journalHandle, journal);
    createDirectories(backupsRoot, journal, journalHandle, undefined, inspectReparse);
    createJournaledDirectory(backupRoot, journal, journalHandle, undefined, inspectReparse);
    createJournaledDirectory(stageRoot, journal, journalHandle, undefined, inspectReparse);
    createJournaledDirectory(
      path.join(stageRoot, 'accounts'),
      journal,
      journalHandle,
      undefined,
      inspectReparse,
    );
    createJournaledDirectory(
      path.join(stageRoot, 'publish-whatsapp'),
      journal,
      journalHandle,
      undefined,
      inspectReparse,
    );
    createJournaledDirectory(
      path.join(backupRoot, 'accounts'),
      journal,
      journalHandle,
      undefined,
      inspectReparse,
    );

    let media = 0;
    for (const account of accounts) {
      const stagedAccount = path.join(stageRoot, 'accounts', account.account_id);
      const backedAccount = path.join(backupRoot, 'accounts', account.account_id);
      copyVerified(account.source_store_path, stagedAccount, { inspectReparse });
      copyVerified(account.source_store_path, backedAccount, { inspectReparse });
      media += relocateSQLite(
        stagedAccount,
        account,
        externalRoots,
        path.join(backupRoot, 'external-media', account.account_id),
        { inspectReparse },
      );
      account.target_files = regularTree(stagedAccount, { inspectReparse });
      fs.renameSync(stagedAccount, path.join(stageRoot, 'publish-whatsapp', account.account_id));
    }
    const stagedUploads = path.join(stageRoot, 'uploads');
    copyVerified(sourceUploadRoot, stagedUploads, { inspectReparse });
    copyVerified(sourceUploadRoot, path.join(backupRoot, 'uploads'), { inspectReparse });
    journal.status = 'staged_and_verified';
    persistJournal(journalHandle, journal);

    const manifest = {
      format_version: 1,
      tenant_id: plan.tenant_id,
      relocation_verified: true,
      external_session_verified: false,
      created_utc: new Date().toISOString(),
      backup_root: backupRoot,
      accounts,
      source_upload_root: sourceUploadRoot,
      target_upload_root: '/app/data/whatsapp-uploads',
      media_paths_updated: media,
      database_updated: false,
    };
    const stagedManifest = path.join(stageRoot, 'relocation.json');
    fs.writeFileSync(stagedManifest, JSON.stringify(manifest, null, 2), { flag: 'wx' });
    const manifestBytes = fs.readFileSync(stagedManifest);
    const manifestHash = createHash('sha256').update(manifestBytes).digest('hex');

    journal.status = 'publishing';
    persistJournal(journalHandle, journal);
    publishTree(
      path.join(stageRoot, 'publish-whatsapp'),
      whatsappTarget,
      journal,
      journalHandle,
      dependencies.moveDirectory,
      inspectReparse,
    );
    publishTree(
      stagedUploads,
      uploadTarget,
      journal,
      journalHandle,
      dependencies.moveDirectory,
      inspectReparse,
    );
    journal.pending_file = {
      source: stagedManifest,
      destination: output,
      bytes: manifestBytes.length,
      sha256: manifestHash,
    };
    persistJournal(journalHandle, journal);
    fs.linkSync(stagedManifest, output);
    if (!sameFileIdentity(stagedManifest, output))
      throw Error('RELOCATION_MANIFEST_PUBLISH_FAILED');
    const manifestIdentity = fs.statSync(output, { bigint: true });
    journal.created_files.push({
      ...journal.pending_file,
      device: manifestIdentity.dev.toString(),
      inode: manifestIdentity.ino.toString(),
    });
    journal.pending_file = null;
    journal.status = 'published';
    persistJournal(journalHandle, journal);

    for (const destination of [whatsappTarget, uploadTarget])
      inventoryTree(destination, { inspectReparse });
    if (digest(output) !== manifestHash) throw Error('RELOCATION_MANIFEST_VERIFICATION_FAILED');
    journal.status = 'published';
    persistJournal(journalHandle, journal);
    if (journal.created_transaction_directories.includes(stageRoot)) {
      removeOwnedDirectory(stageRoot, inspectReparse);
    }
    for (const destination of [whatsappTarget, uploadTarget])
      regularTree(destination, { inspectReparse });
    if (digest(output) !== manifestHash) throw Error('RELOCATION_MANIFEST_VERIFICATION_FAILED');
    journal.status = 'committed';
    persistJournal(journalHandle, journal);
    fs.closeSync(journalHandle);
    journalHandle = null;
    return {
      copied_accounts: accounts.length,
      media_paths_updated: media,
      manifest_sha256: manifestHash,
      external_session_verified: false,
    };
  } catch (error) {
    if (journalHandle !== undefined && journalHandle !== null) {
      try {
        rollbackJournal(journal, journalHandle, inspectReparse);
      } catch {
        try {
          journal.status = 'rollback_failed';
          persistJournal(journalHandle, journal);
        } catch {
          throw Error('RELOCATION_ROLLBACK_FAILED');
        }
        throw Error('RELOCATION_ROLLBACK_FAILED');
      }
      try {
        if (journal.created_transaction_directories.includes(stageRoot) && pathExists(stageRoot)) {
          removeOwnedDirectory(stageRoot, inspectReparse);
        }
        if (
          journal.created_transaction_directories.includes(backupRoot) &&
          pathExists(backupRoot)
        ) {
          removeOwnedDirectory(backupRoot, inspectReparse);
        }
        for (const directory of [...journal.created_transaction_directories].reverse()) {
          if (directory === stageRoot || directory === backupRoot) continue;
          if (pathExists(directory) && fs.readdirSync(directory).length === 0)
            fs.rmdirSync(directory);
        }
        journal.status = 'rolled_back';
        persistJournal(journalHandle, journal);
      } catch {
        journal.status = 'rollback_failed';
        persistJournal(journalHandle, journal);
        fs.closeSync(journalHandle);
        throw Error('RELOCATION_ROLLBACK_FAILED');
      }
      fs.closeSync(journalHandle);
      if (/^[A-Z_]+$/.test(error.message)) throw error;
      throw Error('RELOCATION_OPERATION_FAILED');
    }
    throw error;
  }
}

module.exports = {
  assertDestinationAbsent,
  assertDockerWritersStopped,
  assertNoRedirectedAncestors,
  assertSourceWithinRoots,
  checkedAccounts,
  checkedSourceRoots,
  copyVerified,
  dockerMountCanWrite,
  inventoryTree,
  mappedMediaPath,
  publishTree,
  regularTree,
  relocateSQLite,
  run,
  validatePlan,
};

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error('RELOCATION_PLAN_REQUIRED');
    console.log(JSON.stringify(run(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')))));
  } catch (error) {
    const code = /^[A-Z_]+$/.test(error.message) ? error.message : 'RELOCATION_OPERATION_FAILED';
    console.log(
      JSON.stringify({
        success: false,
        error_code: code,
        system_error_code: error.code,
        system_operation: error.syscall,
        deployment_verified: false,
      }),
    );
    process.exitCode = 1;
  }
}
