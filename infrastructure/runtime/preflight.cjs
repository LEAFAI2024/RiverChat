const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { readFileSync, realpathSync } = fs;
const {
  dirname,
  isAbsolute,
  join,
  parse: parsePath,
  relative,
  resolve,
  sep,
} = require('node:path');
const { parse } = require('dotenv');

const releaseKeys = [
  'RIVERCHAT_IMAGE',
  'RIVERCHAT_ADMIN_IMAGE',
  'RIVERCHAT_DATABASE',
  'RIVERCHAT_PUBLIC_ORIGIN',
  'RIVERCHAT_ADMIN_ORIGIN',
  'LEAF_DATABASE_URL',
  'LEAF_POSTGRES_USER',
  'LEAF_POSTGRES_PASSWORD',
  'ADMIN_PANEL_SESSION_SECRET',
  'ADMIN_PANEL_SESSION_COOKIE_SECURE',
  'RIVERCHAT_MONGO_VOLUME',
  'RIVERCHAT_MONGO_CONFIG_VOLUME',
  'RIVERCHAT_POSTGRES_VOLUME',
  'RIVERCHAT_DATA_ROOT',
  'RIVERCHAT_UPLOAD_ROOT',
  'RIVERCHAT_IMAGE_ROOT',
  'RIVERCHAT_SKILL_ROOT',
  'RIVERCHAT_LOG_ROOT',
  'WACLI_LINUX_SHA256',
  'LEAF_EMAIL_SIGNIN_BRIDGE_KEY',
];
const apiKeys = [
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'CREDS_KEY',
  'CREDS_IV',
  'LEAF_SESSION_ENCRYPTION_KEY',
  'LEAF_TENANT_ID',
  'LEAF_LOGIN_API_BASE',
  'LEAF_LOGIN_APP_SECRET',
  'LEAF_ACCESS_MCP_URL',
  'LEAF_ACCESS_MCP_KEY',
  'LEAF_WORK_MCP_URL',
  'LEAF_SESSION_TTL_MS',
  'LEAF_WHATSAPP_MAX_RECEIVERS',
  'LEAF_EMAIL_CREDENTIAL_KEY',
];
const digest = /^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$/;

function is32ByteBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length === 32 && decoded.toString('base64url') === value;
}

function pathKey(value) {
  const normalized = resolve(value).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function assertFormalDirectory(path) {
  const root = resolve(__dirname, '../..');
  let current = resolve(path);
  const relativePath = relative(root, current);
  const withinRepo =
    relativePath === '' ||
    (!isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith(`..${sep}`));
  if (!withinRepo) throw new Error('STORAGE_PATH_OUTSIDE_REPOSITORY');
  while (true) {
    const info = fs.lstatSync(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('STORAGE_PATH_REPARSE_OR_NOT_DIRECTORY');
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function assertRegularFile(path) {
  const absolutePath = resolve(path);
  const root = parsePath(absolutePath).root;
  let current = root;
  let info;
  for (const component of absolutePath.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, component);
    info = fs.lstatSync(current);
    if (
      info.isSymbolicLink() ||
      (process.platform === 'win32' && pathKey(realpathSync.native(current)) !== pathKey(current))
    )
      throw new Error('RUNTIME_FILE_REPARSE_OR_NOT_REGULAR');
  }
  if (!info?.isFile()) throw new Error('RUNTIME_FILE_REPARSE_OR_NOT_REGULAR');
}

function validateConfiguration(release, api) {
  const errors = [];
  for (const [values, keys, scope] of [
    [release, releaseKeys, 'RELEASE'],
    [api, apiKeys, 'API'],
  ]) {
    for (const key of keys) {
      if (typeof values[key] !== 'string' || !values[key] || values[key].trim() !== values[key])
        errors.push(`${scope}_MISSING_OR_INVALID_${key}`);
    }
  }
  for (const key of ['RIVERCHAT_IMAGE', 'RIVERCHAT_ADMIN_IMAGE']) {
    if (!digest.test(release[key] || '')) errors.push(`IMAGE_NOT_IMMUTABLE_${key}`);
  }
  let origin;
  try {
    origin = new URL(release.RIVERCHAT_PUBLIC_ORIGIN);
    if (
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash ||
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.origin !== 'http://127.0.0.1:33090'
    )
      throw new Error();
    if (
      origin.protocol === 'http:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
    )
      throw new Error();
  } catch {
    errors.push('PUBLIC_ORIGIN_INVALID');
  }
  if (origin && release.ADMIN_PANEL_SESSION_COOKIE_SECURE !== String(origin.protocol === 'https:'))
    errors.push('ADMIN_COOKIE_ORIGIN_MISMATCH');
  try {
    const admin = new URL(release.RIVERCHAT_ADMIN_ORIGIN);
    if (
      !origin ||
      admin.protocol !== origin.protocol ||
      admin.hostname !== origin.hostname ||
      admin.username ||
      admin.password ||
      admin.pathname !== '/' ||
      admin.search ||
      admin.hash ||
      admin.origin !== 'http://127.0.0.1:3050'
    )
      throw new Error();
  } catch {
    errors.push('ADMIN_ORIGIN_INVALID');
  }
  try {
    const db = new URL(release.LEAF_DATABASE_URL);
    if (
      db.protocol !== 'postgresql:' ||
      db.hostname !== 'leaf-postgres' ||
      !['', '5432'].includes(db.port) ||
      decodeURIComponent(db.pathname.slice(1)) !== release.RIVERCHAT_DATABASE ||
      decodeURIComponent(db.username) !== release.LEAF_POSTGRES_USER ||
      decodeURIComponent(db.password) !== release.LEAF_POSTGRES_PASSWORD ||
      db.search ||
      db.hash
    )
      throw new Error();
  } catch {
    errors.push('LEAF_DATABASE_SERVICE_OR_IDENTITY_MISMATCH');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(release.RIVERCHAT_DATABASE || ''))
    errors.push('DATABASE_NAME_INVALID');
  for (const key of [
    'RIVERCHAT_DATA_ROOT',
    'RIVERCHAT_UPLOAD_ROOT',
    'RIVERCHAT_IMAGE_ROOT',
    'RIVERCHAT_SKILL_ROOT',
    'RIVERCHAT_LOG_ROOT',
  ]) {
    if (
      !isAbsolute(release[key] || '') ||
      /(?:^|[\\/])\.codex-temp(?:[\\/]|$)/i.test(release[key] || '')
    )
      errors.push(`STORAGE_NOT_FORMAL_${key}`);
  }
  for (const [key, expected] of [
    ['RIVERCHAT_DATA_ROOT', resolve(__dirname, '../../data/runtime')],
    ['RIVERCHAT_UPLOAD_ROOT', resolve(__dirname, '../../uploads')],
    ['RIVERCHAT_IMAGE_ROOT', resolve(__dirname, '../../images')],
    ['RIVERCHAT_SKILL_ROOT', resolve(__dirname, '../../skill')],
    ['RIVERCHAT_LOG_ROOT', resolve(__dirname, '../../logs')],
  ]) {
    if (pathKey(release[key] || '') !== pathKey(expected))
      errors.push(`STORAGE_ROOT_MISMATCH_${key}`);
  }
  for (const key of Object.keys(api)) {
    if (
      key.startsWith('LEAF_CANDIDATE') ||
      [
        'LEAF_SERVER_ENTRY',
        'LEAF_LAUNCH_ROOT',
        'LIBRECHAT_TEMP_CREDENTIALS_PATH',
        'NODE_OPTIONS',
        'NODE_PATH',
      ].includes(key)
    )
      errors.push('TEMPORARY_PRELOAD_CONFIGURATION_PRESENT');
  }
  const key = Buffer.from(api.LEAF_SESSION_ENCRYPTION_KEY || '', 'base64');
  if (key.length !== 32 || key.toString('base64') !== api.LEAF_SESSION_ENCRYPTION_KEY)
    errors.push('LEAF_SESSION_KEY_INVALID');
  for (const [name, length] of [
    ['CREDS_KEY', 64],
    ['CREDS_IV', 32],
  ]) {
    if (!new RegExp(`^[a-f0-9]{${length}}$`, 'i').test(api[name] || ''))
      errors.push(`CREDENTIAL_FORMAT_INVALID_${name}`);
  }
  for (const name of ['JWT_SECRET', 'JWT_REFRESH_SECRET']) {
    if (typeof api[name] !== 'string' || api[name].length < 32)
      errors.push(`CREDENTIAL_FORMAT_INVALID_${name}`);
  }
  if (!is32ByteBase64Url(api.LEAF_EMAIL_CREDENTIAL_KEY))
    errors.push('EMAIL_CREDENTIAL_KEY_INVALID');
  if (!is32ByteBase64Url(release.LEAF_EMAIL_SIGNIN_BRIDGE_KEY))
    errors.push('EMAIL_SIGNIN_BRIDGE_KEY_INVALID');
  if (
    is32ByteBase64Url(api.LEAF_EMAIL_CREDENTIAL_KEY) &&
    api.LEAF_EMAIL_CREDENTIAL_KEY === release.LEAF_EMAIL_SIGNIN_BRIDGE_KEY
  )
    errors.push('EMAIL_KEYS_MUST_BE_DISTINCT');
  for (const name of ['LEAF_SESSION_TTL_MS', 'LEAF_WHATSAPP_MAX_RECEIVERS']) {
    if (!/^[1-9]\d*$/.test(api[name] || '') || !Number.isSafeInteger(Number(api[name])))
      errors.push(`POSITIVE_INTEGER_REQUIRED_${name}`);
  }
  for (const name of ['LEAF_LOGIN_API_BASE', 'LEAF_ACCESS_MCP_URL', 'LEAF_WORK_MCP_URL']) {
    try {
      const url = new URL(api[name]);
      const accessEndpoint = name === 'LEAF_ACCESS_MCP_URL';
      const protocolAllowed = accessEndpoint
        ? ['http:', 'https:'].includes(url.protocol)
        : url.protocol === 'https:';
      if (
        !protocolAllowed ||
        url.username ||
        url.password ||
        url.hash ||
        url.search ||
        (accessEndpoint && url.pathname !== '/api/mcp')
      )
        throw new Error();
    } catch {
      errors.push(`OFFICIAL_SERVICE_URL_INVALID_${name}`);
    }
  }
  if (
    api.VOICE_ENGINE_ENABLED === 'true' ||
    ['VOICE_ENGINE_BASE_URL', 'VOICE_ENGINE_SERVICE_KEY', 'VOICE_ENGINE_TIMEOUT_MS'].some(
      (name) => api[name] !== undefined,
    )
  )
    errors.push('VOICE_LEGACY_ENV_CONFIGURATION_UNSUPPORTED');
  if (!/^[a-f0-9]{64}$/.test(release.WACLI_LINUX_SHA256 || '')) errors.push('WACLI_DIGEST_INVALID');
  return [...new Set(errors)];
}

function runPreflight(directory) {
  let release;
  let api;
  try {
    for (const name of ['release.env', 'api.env', 'librechat.yaml', 'wacli']) {
      assertRegularFile(join(directory, name));
    }
    release = parse(readFileSync(join(directory, 'release.env')));
    api = parse(readFileSync(join(directory, 'api.env')));
  } catch {
    return ['PRIVATE_CONFIGURATION_UNAVAILABLE'];
  }
  const errors = validateConfiguration(release, api);
  if (errors.length) return errors;
  for (const name of [
    'RIVERCHAT_DATA_ROOT',
    'RIVERCHAT_UPLOAD_ROOT',
    'RIVERCHAT_IMAGE_ROOT',
    'RIVERCHAT_SKILL_ROOT',
    'RIVERCHAT_LOG_ROOT',
  ]) {
    try {
      assertFormalDirectory(release[name]);
    } catch {
      errors.push(`STORAGE_DIRECTORY_UNAVAILABLE_${name}`);
    }
  }
  try {
    const wacliPath = join(directory, 'wacli');
    const configPath = join(directory, 'librechat.yaml');
    assertRegularFile(wacliPath);
    assertRegularFile(configPath);
    const binary = readFileSync(wacliPath);
    if (!binary.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])))
      errors.push('WACLI_NOT_LINUX_ELF');
    if (createHash('sha256').update(binary).digest('hex') !== release.WACLI_LINUX_SHA256)
      errors.push('WACLI_DIGEST_MISMATCH');
    // Optional voice CA validation belongs to Get-RuntimeVoiceOverlayStatus in the launcher.
    // Invalid voice wiring disables that overlay; it must not reject the text service.
  } catch {
    errors.push('PRIVATE_RUNTIME_FILES_UNAVAILABLE');
  }
  return errors;
}

module.exports = {
  assertFormalDirectory,
  assertRegularFile,
  is32ByteBase64Url,
  validateConfiguration,
  runPreflight,
};
if (require.main === module) {
  const errors = runPreflight(join(__dirname, 'private'));
  console.log(
    JSON.stringify({
      configuration_preflight_passed: errors.length === 0,
      errors,
      deployment_verified: false,
      write_allowed: false,
    }),
  );
  process.exitCode = errors.length ? 1 : 0;
}
