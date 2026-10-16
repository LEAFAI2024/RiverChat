'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const CONTAINER = 'leaf-login-g1a-pg-20260929';
const DATABASE = 'leaf_app_g1b2_v2_20260929';
const ROLE = 'leaf_test';
const TABLES = ['accounts', 'connections', 'manual_sends', 'uploads'];
const PRIVATE = path.join(__dirname, 'private');
const MANIFEST = path.join(PRIVATE, 'relocation.json');
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fail = (code) => {
  throw Error(code);
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function inspectPath(target, type, fileSystem, allowMissingLeaf = false) {
  const resolved = path.resolve(target);
  const { root } = path.parse(resolved);
  const parts = resolved.slice(root.length).split(path.sep).filter(Boolean);
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let stat;
    try {
      stat = fileSystem.lstatSync(current);
    } catch (error) {
      if (allowMissingLeaf && index === parts.length - 1 && error.code === 'ENOENT') return false;
      fail('MIGRATION_PRIVATE_PATH_UNVERIFIED');
    }
    if (stat.isSymbolicLink()) fail('MIGRATION_PRIVATE_REPARSE_DENIED');
    const isLeaf = index === parts.length - 1;
    if (!isLeaf && !stat.isDirectory()) fail('MIGRATION_PRIVATE_PATH_UNVERIFIED');
    if (!isLeaf) continue;
    if (type === 'directory' && !stat.isDirectory()) fail('MIGRATION_PRIVATE_PATH_UNVERIFIED');
    if (type === 'file' && (!stat.isFile() || stat.nlink !== 1))
      fail(
        stat.isFile() ? 'MIGRATION_PRIVATE_FILE_LINK_DENIED' : 'MIGRATION_PRIVATE_PATH_UNVERIFIED',
      );
  }
  return true;
}

function verifyOwnerOnlyWindowsAcl(runtimeRoot, privateRoot, targetPath, targetExists) {
  if (process.platform !== 'win32') fail('MIGRATION_WINDOWS_REQUIRED');
  const script = String.raw`
$ErrorActionPreference='Stop'
try {
  $p=[Console]::In.ReadToEnd() | ConvertFrom-Json
  $root=[IO.Path]::GetFullPath($p.runtimeRoot)
  $private=[IO.Path]::GetFullPath($p.privateRoot)
  $target=[IO.Path]::GetFullPath($p.targetPath)
  $expected=[IO.Path]::GetFullPath([IO.Path]::Combine($root,'private'))
  if(-not [string]::Equals($private,$expected,[StringComparison]::OrdinalIgnoreCase)) { exit 41 }
  $privatePrefix=$private.TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar,[IO.Path]::AltDirectorySeparatorChar)) + [IO.Path]::DirectorySeparatorChar
  if(-not $target.StartsWith($privatePrefix,[StringComparison]::OrdinalIgnoreCase)) { exit 41 }
  function Assert-NoReparse([string]$Path) {
    $current=Get-Item -LiteralPath $Path -Force
    while($null -ne $current) {
      if($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'PRIVATE_REPARSE_DENIED' }
      $current=if($current -is [IO.FileInfo]) { $current.Directory } else { $current.Parent }
    }
  }
  function Assert-OwnerOnly([string]$Path,[bool]$Directory) {
    $item=Get-Item -LiteralPath $Path -Force
    if($Directory -and $item -isnot [IO.DirectoryInfo]) { throw 'PRIVATE_DIRECTORY_REQUIRED' }
    if(-not $Directory -and $item -isnot [IO.FileInfo]) { throw 'PRIVATE_FILE_REQUIRED' }
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $sections=[Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
    $acl=[IO.FileSystemAclExtensions]::GetAccessControl($item,$sections)
    if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value) { throw 'PRIVATE_OWNER_INVALID' }
    if($Directory -and -not $acl.AreAccessRulesProtected) { throw 'PRIVATE_ACL_INHERITED' }
    $allowed=$false
    foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
      if($rule.IdentityReference.Value -cne $sid.Value -or
        $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
        ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl -or
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) {
        throw 'PRIVATE_ACL_NOT_OWNER_ONLY'
      }
      if($Directory -and
        (($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -eq 0 -or
        ($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ContainerInherit) -eq 0)) {
        throw 'PRIVATE_DIRECTORY_INHERITANCE_INVALID'
      }
      $allowed=$true
    }
    if(-not $allowed) { throw 'PRIVATE_ACL_NOT_OWNER_ONLY' }
  }
  Assert-NoReparse $root
  Assert-NoReparse $private
  if($p.targetExists) { Assert-NoReparse $target }
  Assert-OwnerOnly $private $true
  if($p.targetExists) { Assert-OwnerOnly $target $false }
  exit 0
} catch {
  if($_.Exception.Message -eq 'PRIVATE_REPARSE_DENIED') { exit 42 }
  exit 43
}
`;
  try {
    execFileSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      {
        input: JSON.stringify({ runtimeRoot, privateRoot, targetPath, targetExists }),
        stdio: 'pipe',
        windowsHide: true,
        timeout: 15000,
      },
    );
  } catch (error) {
    const codes = {
      41: 'MIGRATION_PRIVATE_PATH_OUTSIDE_ROOT',
      42: 'MIGRATION_PRIVATE_REPARSE_DENIED',
      43: 'MIGRATION_PRIVATE_ACL_UNVERIFIED',
    };
    fail(
      Object.hasOwn(codes, error.status) ? codes[error.status] : 'MIGRATION_PRIVATE_ACL_UNVERIFIED',
    );
  }
}

function assertPrivateRuntimeStorage(
  runtimeRoot,
  privateRoot,
  targetPath,
  targetExists,
  { fileSystem = fs, verifyAcl = verifyOwnerOnlyWindowsAcl } = {},
) {
  const runtime = path.resolve(runtimeRoot);
  const privateDirectory = path.resolve(privateRoot);
  const target = path.resolve(targetPath);
  if (privateDirectory !== path.resolve(runtime, 'private') || !isWithin(runtime, privateDirectory))
    fail('MIGRATION_PRIVATE_PATH_OUTSIDE_ROOT');
  if (path.dirname(target) !== privateDirectory || !isWithin(privateDirectory, target))
    fail('MIGRATION_PRIVATE_PATH_OUTSIDE_ROOT');
  inspectPath(runtime, 'directory', fileSystem);
  inspectPath(privateDirectory, 'directory', fileSystem);
  const exists = inspectPath(target, 'file', fileSystem, !targetExists);
  if (targetExists && !exists) fail('MIGRATION_PRIVATE_PATH_UNVERIFIED');
  if (!targetExists && exists) fail('MIGRATION_JOURNAL_EXISTS');
  verifyAcl(runtime, privateDirectory, target, exists);
  return exists;
}

function assertJournalDescriptorMatches(handle, journalPath) {
  const opened = fs.fstatSync(handle);
  const named = fs.lstatSync(journalPath);
  if (
    !opened.isFile() ||
    opened.nlink !== 1 ||
    !named.isFile() ||
    named.nlink !== 1 ||
    !opened.ino ||
    opened.dev !== named.dev ||
    opened.ino !== named.ino
  )
    fail('MIGRATION_JOURNAL_IDENTITY_UNVERIFIED');
}

function text(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  )
    fail('MIGRATION_REQUIRED_VALUE_INVALID');
  return value;
}

function literal(value) {
  if (typeof value !== 'string' || value.includes('\0')) fail('MIGRATION_SQL_VALUE_INVALID');
  return "'" + value.replace(/'/g, "''") + "'";
}

function block(name, body) {
  const delimiter = `$${name}_${sha(body)}$`;
  if (body.includes(delimiter)) fail('MIGRATION_SQL_DELIMITER_CONFLICT');
  return `DO ${delimiter} ${body} ${delimiter};\n`;
}

function windowsPath(value) {
  text(value);
  if (
    !/^[A-Za-z]:[\\/]/.test(value) ||
    /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(value) ||
    value.endsWith('/') ||
    value.endsWith('\\') ||
    value.slice(2).includes(':')
  )
    fail('MIGRATION_SOURCE_PATH_INVALID');
  return value;
}

function validateManifest(plan) {
  if (
    !plan ||
    plan.format_version !== 1 ||
    plan.relocation_verified !== true ||
    plan.database_updated !== false ||
    plan.external_session_verified !== false ||
    !Array.isArray(plan.accounts) ||
    plan.accounts.length < 1 ||
    plan.accounts.length > 100
  )
    fail('MIGRATION_MANIFEST_INVALID');
  text(plan.tenant_id);
  windowsPath(plan.source_upload_root);
  if (plan.target_upload_root !== '/app/data/whatsapp-uploads')
    fail('MIGRATION_UPLOAD_TARGET_INVALID');
  const ids = new Set(),
    sources = new Set(),
    canonical = new Set();
  for (const a of plan.accounts) {
    if (!a || !UUID.test(a.account_id) || a.tenant_id !== plan.tenant_id)
      fail('MIGRATION_ACCOUNT_INVALID');
    text(a.river_user_id);
    windowsPath(a.source_store_path);
    windowsPath(a.source_canonical_source_ref);
    if (
      a.source_canonical_source_ref !==
      path.win32.join(a.source_store_path, 'wacli.db').toLowerCase()
    )
      fail('MIGRATION_CANONICAL_SOURCE_INVALID');
    if (
      a.target_store_path !== `/app/data/whatsapp/${a.account_id}` ||
      a.target_canonical_source_ref !== `${a.target_store_path}/wacli.db`
    )
      fail('MIGRATION_ACCOUNT_TARGET_INVALID');
    const source = path.win32.normalize(a.source_store_path).toLowerCase();
    if (
      ids.has(a.account_id) ||
      sources.has(source) ||
      canonical.has(a.source_canonical_source_ref)
    )
      fail('MIGRATION_ACCOUNT_CONFLICT');
    ids.add(a.account_id);
    sources.add(source);
    canonical.add(a.source_canonical_source_ref);
  }
  return plan;
}

function readManifest(hash) {
  if (!HASH.test(hash)) fail('MIGRATION_MANIFEST_HASH_REQUIRED');
  assertPrivateRuntimeStorage(__dirname, PRIVATE, MANIFEST, true);
  for (const p of [PRIVATE, MANIFEST]) {
    if (fs.lstatSync(p).isSymbolicLink()) fail('MIGRATION_PRIVATE_SYMLINK_DENIED');
  }
  const stat = fs.lstatSync(MANIFEST);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024)
    fail('MIGRATION_MANIFEST_FILE_INVALID');
  const bytes = fs.readFileSync(MANIFEST);
  if (sha(bytes) !== hash) fail('MIGRATION_MANIFEST_HASH_MISMATCH');
  let plan;
  try {
    plan = JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('MIGRATION_MANIFEST_JSON_INVALID');
  }
  return validateManifest(plan);
}

function parseArgs(args) {
  if (args.length !== 3 && args.length !== 4) fail('MIGRATION_ARGUMENTS_INVALID');
  const mode = args[0];
  if (
    !['--check', '--apply'].includes(mode) ||
    args[1] !== '--manifest-sha256' ||
    !HASH.test(args[2])
  )
    fail('MIGRATION_ARGUMENTS_INVALID');
  if (mode === '--apply' ? args[3] !== '--maintenance-approved' : args.length !== 3)
    fail('MIGRATION_MAINTENANCE_APPROVAL_REQUIRED');
  return { apply: mode === '--apply', hash: args[2] };
}

function assertWritersAbsent(plan) {
  if (process.platform !== 'win32') fail('MIGRATION_WINDOWS_REQUIRED');
  // Fixed PowerShell source; configuration travels through stdin, never shell interpolation.
  const script = String.raw`
$ErrorActionPreference='Stop'
try {
  $inputPlan=[Console]::In.ReadToEnd() | ConvertFrom-Json
  $ports=@(Get-NetTCPConnection -State Listen -ErrorAction Stop)
  if(@($ports | Where-Object LocalPort -eq 33080).Count){exit 31}
  $processes=@(Get-CimInstance Win32_Process -ErrorAction Stop)
  foreach($p in $processes){
    if($p.Name -ine 'wacli.exe'){continue}
    if([string]::IsNullOrWhiteSpace($p.CommandLine)){exit 32}
    foreach($a in $inputPlan.accounts){
      $command=$p.CommandLine.Replace('/','\')
      $source=$a.source_store_path.Replace('/','\')
      if($command.IndexOf($source,[StringComparison]::OrdinalIgnoreCase)-ge 0){exit 33}
    }
    # A CLI with an implicit store cannot be proven unrelated to the source.
    if($p.CommandLine -notmatch '(?i)--store(?:\s|=)'){exit 32}
  }
  exit 0
} catch {exit 34}
`;
  try {
    execFileSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      {
        input: JSON.stringify({ accounts: plan.accounts }),
        stdio: 'pipe',
        windowsHide: true,
        timeout: 15000,
      },
    );
  } catch (error) {
    const codes = {
      31: 'MIGRATION_API_WRITER_PRESENT',
      32: 'MIGRATION_WRITER_IDENTITY_UNVERIFIED',
      33: 'MIGRATION_SOURCE_WRITER_PRESENT',
      34: 'MIGRATION_WRITER_INSPECTION_FAILED',
    };
    fail(
      Object.hasOwn(codes, error.status)
        ? codes[error.status]
        : 'MIGRATION_WRITER_INSPECTION_FAILED',
    );
  }
}

function mapping(plan) {
  return `WITH expected(tenant_id,river_user_id,account_id,source_path,source_canonical,target_path,target_canonical) AS (VALUES\n${plan.accounts
    .map(
      (a) =>
        '(' +
        [
          a.tenant_id,
          a.river_user_id,
          a.account_id,
          a.source_store_path,
          a.source_canonical_source_ref,
          a.target_store_path,
          a.target_canonical_source_ref,
        ]
          .map(literal)
          .join(',') +
        ')',
    )
    .join(',\n')})`;
}

function aggregate(table) {
  return `(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]'::jsonb) FROM leaf_whatsapp.${table} r)`;
}

function snapshotSQL() {
  return `SELECT jsonb_build_object(${TABLES.map((t) => `${literal(t)},${aggregate(t)}`).join(',')})::text;\n`;
}

function beginSQL(plan, apply) {
  const expected = mapping(plan);
  const checks = ['accounts', 'connections'].map((t) => {
    const paths =
      t === 'accounts'
        ? 'r.source_account_ref IS DISTINCT FROM e.source_path OR r.canonical_source_ref IS DISTINCT FROM e.source_canonical'
        : 'r.store_path IS DISTINCT FROM e.source_path';
    return `IF (SELECT count(*) FROM leaf_whatsapp.${t}) <> ${plan.accounts.length} OR EXISTS (
      ${expected} SELECT 1 FROM leaf_whatsapp.${t} r FULL JOIN expected e
      ON r.account_id::text=e.account_id AND r.tenant_id=e.tenant_id AND r.river_user_id=e.river_user_id
      WHERE r.account_id IS NULL OR e.account_id IS NULL OR ${paths})
      THEN RAISE EXCEPTION 'MIGRATION_${t.toUpperCase()}_IDENTITY_MISMATCH'; END IF;`;
  });
  for (const t of ['manual_sends', 'uploads']) {
    checks.push(`IF EXISTS (${expected} SELECT 1 FROM leaf_whatsapp.${t} r LEFT JOIN expected e
      ON r.account_id::text=e.account_id AND r.tenant_id=e.tenant_id AND r.river_user_id=e.river_user_id
      WHERE e.account_id IS NULL OR r.source_account_ref IS DISTINCT FROM e.source_path${
        t === 'uploads'
          ? ` OR r.staging_root IS DISTINCT FROM ${literal(plan.source_upload_root)}`
          : ''
      })
      THEN RAISE EXCEPTION 'MIGRATION_${t.toUpperCase()}_IDENTITY_MISMATCH'; END IF;`);
  }
  return `\\set ON_ERROR_STOP on
SET standard_conforming_strings=on;
BEGIN ISOLATION LEVEL SERIALIZABLE ${apply ? 'READ WRITE' : 'READ ONLY'};
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
LOCK TABLE ${TABLES.map((t) => `leaf_whatsapp.${t}`).join(',')} IN ${apply ? 'ACCESS EXCLUSIVE' : 'ACCESS SHARE'} MODE;
${block(
  'migration',
  `BEGIN
IF current_database() <> ${literal(DATABASE)} OR current_user <> ${literal(ROLE)} THEN
  RAISE EXCEPTION 'MIGRATION_DATABASE_IDENTITY_MISMATCH'; END IF;
${checks.join('\n')}
IF EXISTS (SELECT 1 FROM leaf_whatsapp.connections WHERE
  (lease_token IS NULL) <> (lease_until IS NULL) OR lease_until >= clock_timestamp()) THEN
  RAISE EXCEPTION 'MIGRATION_LEASE_NOT_EXPIRED'; END IF;
IF EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND granted
  AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid()) THEN
  RAISE EXCEPTION 'MIGRATION_ADVISORY_WRITER_PRESENT'; END IF;
END`,
)}
${snapshotSQL()}`;
}

function validateSnapshot(snapshot, plan) {
  if (
    !snapshot ||
    TABLES.some((t) => !Array.isArray(snapshot[t])) ||
    Object.keys(snapshot).length !== TABLES.length
  )
    fail('MIGRATION_SNAPSHOT_INVALID');
  for (const t of ['accounts', 'connections']) {
    if (snapshot[t].length !== plan.accounts.length) fail('MIGRATION_SNAPSHOT_COUNT_MISMATCH');
    const seen = new Set();
    for (const row of snapshot[t]) {
      const a = plan.accounts.find((a) => a.account_id === row.account_id);
      if (
        !a ||
        seen.has(row.account_id) ||
        row.tenant_id !== a.tenant_id ||
        row.river_user_id !== a.river_user_id ||
        (t === 'accounts'
          ? row.source_account_ref !== a.source_store_path ||
            row.canonical_source_ref !== a.source_canonical_source_ref
          : row.store_path !== a.source_store_path)
      )
        fail('MIGRATION_SNAPSHOT_IDENTITY_MISMATCH');
      seen.add(row.account_id);
      if (t === 'connections') {
        for (const key of ['desired_running', 'authenticated', 'registered']) {
          if (typeof row[key] !== 'boolean') fail('MIGRATION_SNAPSHOT_CONNECTION_INVALID');
        }
        for (const key of ['lease_token', 'lease_until', 'qr_code', 'qr_expires_at', 'phase']) {
          if (!Object.hasOwn(row, key)) fail('MIGRATION_SNAPSHOT_CONNECTION_INVALID');
        }
        if ((row.lease_token === null) !== (row.lease_until === null))
          fail('MIGRATION_LEASE_NOT_EXPIRED');
      }
    }
  }
  for (const t of ['manual_sends', 'uploads'])
    for (const r of snapshot[t]) {
      const a = plan.accounts.find((a) => a.account_id === r.account_id);
      if (
        !a ||
        r.tenant_id !== a.tenant_id ||
        r.river_user_id !== a.river_user_id ||
        r.source_account_ref !== a.source_store_path ||
        (t === 'uploads' && r.staging_root !== plan.source_upload_root)
      )
        fail('MIGRATION_SNAPSHOT_REFERENCE_MISMATCH');
    }
  return snapshot;
}

function migratedSnapshot(before, plan) {
  return Object.fromEntries(
    TABLES.map((t) => [
      t,
      before[t].map((row) => {
        const a = plan.accounts.find((a) => a.account_id === row.account_id);
        if (t === 'accounts')
          return {
            ...row,
            source_account_ref: a.target_store_path,
            canonical_source_ref: a.target_canonical_source_ref,
          };
        if (t === 'connections')
          return {
            ...row,
            store_path: a.target_store_path,
            lease_token: null,
            lease_until: null,
            qr_code: null,
            qr_expires_at: null,
            phase: row.desired_running ? 'stopped' : row.phase,
          };
        return {
          ...row,
          source_account_ref: a.target_store_path,
          ...(t === 'uploads' ? { staging_root: plan.target_upload_root } : {}),
        };
      }),
    ]),
  );
}

function guardSQL(snapshot) {
  return block(
    'guard',
    `BEGIN\n${TABLES.map(
      (t) => `IF ${aggregate(t)} <> (
    SELECT COALESCE(jsonb_agg(v ORDER BY v::text),'[]'::jsonb) FROM jsonb_array_elements(${literal(JSON.stringify(snapshot[t]))}::jsonb) v)
    THEN RAISE EXCEPTION 'MIGRATION_${t.toUpperCase()}_ROW_DRIFT'; END IF;`,
    ).join('\n')}\nEND`,
  );
}

function updateWhere(table) {
  if (table === 'connections') return 'r.account_id=v.account_id';
  if (table === 'uploads')
    return 'r.tenant_id=v.tenant_id AND r.river_user_id=v.river_user_id AND r.account_id=v.account_id AND r.upload_id=v.upload_id';
  if (table === 'manual_sends')
    return 'r.tenant_id=v.tenant_id AND r.river_user_id=v.river_user_id AND r.account_id=v.account_id AND r.client_request_id=v.client_request_id';
  return 'r.tenant_id=v.tenant_id AND r.river_user_id=v.river_user_id AND r.account_id=v.account_id';
}

function updateSQL(from, to) {
  const fields = {
    accounts: ['source_account_ref', 'canonical_source_ref'],
    connections: ['store_path', 'lease_token', 'lease_until', 'qr_code', 'qr_expires_at', 'phase'],
    manual_sends: ['source_account_ref'],
    uploads: ['source_account_ref', 'staging_root'],
  };
  return (
    guardSQL(from) +
    block(
      'update',
      `DECLARE affected bigint; BEGIN\n` +
        TABLES.map(
          (t) =>
            `UPDATE leaf_whatsapp.${t} r SET ${fields[t].map((f) => `${f}=v.${f}`).join(',')}
    FROM jsonb_populate_recordset(NULL::leaf_whatsapp.${t},${literal(JSON.stringify(to[t]))}::jsonb) v
    WHERE ${updateWhere(t)};
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected <> ${from[t].length} THEN RAISE EXCEPTION 'MIGRATION_${t.toUpperCase()}_UPDATE_COUNT'; END IF;`,
        ).join('\n') +
        '\nEND',
    ) +
    guardSQL(to)
  );
}

function writeJournal(hash, plan, before) {
  if (!HASH.test(hash)) fail('MIGRATION_MANIFEST_HASH_REQUIRED');
  const journalPath = path.join(PRIVATE, `migration-${hash}.journal.json`);
  assertPrivateRuntimeStorage(__dirname, PRIVATE, journalPath, false);
  const after = migratedSnapshot(before, plan);
  const applySQL = updateSQL(before, after);
  const rollbackSQL =
    `\\set ON_ERROR_STOP on\nSET standard_conforming_strings=on;\nBEGIN;\nSET LOCAL lock_timeout='5s';\n` +
    `LOCK TABLE ${TABLES.map((t) => `leaf_whatsapp.${t}`).join(',')} IN ACCESS EXCLUSIVE MODE;\n` +
    block(
      'identity',
      `BEGIN IF current_database() <> ${literal(DATABASE)} OR current_user <> ${literal(ROLE)} THEN
    RAISE EXCEPTION 'MIGRATION_DATABASE_IDENTITY_MISMATCH'; END IF; END`,
    ) +
    updateSQL(after, before) +
    'COMMIT;\n';
  const bytes = Buffer.from(
    JSON.stringify({
      format_version: 1,
      manifest_sha256: hash,
      source: { container: CONTAINER, database: DATABASE, role: ROLE },
      created_utc: new Date().toISOString(),
      before,
      after,
      apply_sql: applySQL,
      rollback_sql: rollbackSQL,
    }),
  );
  let handle;
  try {
    handle = fs.openSync(journalPath, 'wx', 0o600);
  } catch (error) {
    fail(error.code === 'EEXIST' ? 'MIGRATION_JOURNAL_EXISTS' : 'MIGRATION_JOURNAL_CREATE_FAILED');
  }
  try {
    assertPrivateRuntimeStorage(__dirname, PRIVATE, journalPath, true);
    assertJournalDescriptorMatches(handle, journalPath);
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
    assertJournalDescriptorMatches(handle, journalPath);
  } finally {
    fs.closeSync(handle);
  }
  fs.chmodSync(journalPath, 0o400);
  assertPrivateRuntimeStorage(__dirname, PRIVATE, journalPath, true);
  if (sha(fs.readFileSync(journalPath)) !== sha(bytes)) fail('MIGRATION_JOURNAL_VERIFY_FAILED');
  return { journalPath, journalHash: sha(bytes), applySQL };
}

function openSession() {
  const child = spawn(
    'docker',
    [
      'exec',
      '-i',
      CONTAINER,
      'psql',
      '-X',
      '--quiet',
      '--no-align',
      '--tuples-only',
      '--set=ON_ERROR_STOP=1',
      '--username',
      ROLE,
      '--dbname',
      DATABASE,
      '--file=-',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  let buffer = '',
    errors = '',
    pending = null,
    closed = false;
  const timer = setTimeout(() => {
    reject(Error('MIGRATION_PSQL_TIMEOUT'));
    child.kill();
  }, 60000);
  function reject(error) {
    if (pending) {
      pending.reject(error);
      pending = null;
    }
  }
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    if (buffer.length > 32 * 1024 * 1024) {
      reject(Error('MIGRATION_SNAPSHOT_LIMIT'));
      child.kill();
      return;
    }
    if (pending && buffer.includes(pending.marker + '\n')) {
      const end = buffer.indexOf(pending.marker + '\n');
      const output = buffer.slice(0, end);
      buffer = buffer.slice(end + pending.marker.length + 1);
      const resolve = pending.resolve;
      pending = null;
      resolve(output);
    }
  });
  child.stderr.on('data', (chunk) => {
    errors = (errors + chunk).slice(-8192);
  });
  child.stdin.on('error', () => reject(Error('MIGRATION_PSQL_STDIN_FAILED')));
  child.on('error', () => {
    closed = true;
    clearTimeout(timer);
    reject(Error('MIGRATION_DOCKER_EXEC_FAILED'));
  });
  const completion = new Promise((resolve) =>
    child.on('close', (code) => {
      closed = true;
      clearTimeout(timer);
      const match = errors.match(/\bMIGRATION_[A-Z_]+\b/);
      reject(Error(match ? match[0] : 'MIGRATION_PSQL_FAILED'));
      resolve(code);
    }),
  );
  let sequence = 0;
  return {
    exchange(sql) {
      if (pending || closed) return Promise.reject(Error('MIGRATION_PSQL_SESSION_UNAVAILABLE'));
      const marker = `MIGRATION_MARKER_${++sequence}`;
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, marker };
        child.stdin.write(sql + `\n\\echo ${marker}\n`);
      });
    },
    async close() {
      child.stdin.end();
      const code = await completion;
      if (code !== 0) fail('MIGRATION_PSQL_FAILED');
    },
    async abort() {
      if (!closed) {
        child.stdin.destroy();
        child.kill();
      }
      await completion;
    },
  };
}

async function run(args) {
  const { apply, hash } = parseArgs(args);
  const plan = readManifest(hash);
  assertWritersAbsent(plan);
  const session = openSession();
  let commitSent = false;
  try {
    const output = await session.exchange(beginSQL(plan, apply));
    let snapshot;
    try {
      snapshot = JSON.parse(output.trim(), (_key, value) => {
        // Reject numeric loss rather than journaling a rounded PostgreSQL bigint.
        if (typeof value === 'number' && (!Number.isFinite(value) || !Number.isSafeInteger(value)))
          fail('MIGRATION_SNAPSHOT_NUMERIC_PRECISION_UNVERIFIED');
        return value;
      });
    } catch (error) {
      if (error.message === 'MIGRATION_SNAPSHOT_NUMERIC_PRECISION_UNVERIFIED') throw error;
      fail('MIGRATION_SNAPSHOT_JSON_INVALID');
    }
    validateSnapshot(snapshot, plan);
    if (!apply) {
      await session.exchange('ROLLBACK;');
      await session.close();
      return {
        success: true,
        checked: true,
        database_updated: false,
        accounts: plan.accounts.length,
      };
    }
    readManifest(hash);
    assertWritersAbsent(plan);
    const journal = writeJournal(hash, plan, snapshot);
    readManifest(hash);
    assertWritersAbsent(plan);
    if (sha(fs.readFileSync(journal.journalPath)) !== journal.journalHash)
      fail('MIGRATION_JOURNAL_DRIFT');
    await session.exchange(journal.applySQL);
    commitSent = true;
    await session.exchange('COMMIT;');
    await session.close();
    return {
      success: true,
      database_updated: true,
      accounts: plan.accounts.length,
      journal_sha256: journal.journalHash,
      external_session_verified: false,
    };
  } catch (error) {
    await session.abort();
    if (commitSent) fail('MIGRATION_COMMIT_OUTCOME_UNVERIFIED');
    throw error;
  }
}

module.exports = {
  literal,
  validateManifest,
  parseArgs,
  beginSQL,
  validateSnapshot,
  migratedSnapshot,
  updateSQL,
  guardSQL,
  snapshotSQL,
  writeJournal,
  assertPrivateRuntimeStorage,
};
if (require.main === module)
  run(process.argv.slice(2))
    .then((result) => {
      console.log(JSON.stringify(result));
    })
    .catch((error) => {
      console.log(
        JSON.stringify({
          success: false,
          error_code: /^MIGRATION_[A-Z_]+$/.test(error.message)
            ? error.message
            : 'MIGRATION_OPERATION_FAILED',
          database_updated: error.message === 'MIGRATION_COMMIT_OUTCOME_UNVERIFIED' ? null : false,
          commit_outcome_unverified: error.message === 'MIGRATION_COMMIT_OUTCOME_UNVERIFIED',
        }),
      );
      process.exitCode = 1;
    });
