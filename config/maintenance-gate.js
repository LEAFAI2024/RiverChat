const fs = require('node:fs');
let verifiedContainerId;

function validateContainerIdentity(expected, hostname) {
  if (
    !/^[a-f0-9]{64}$/.test(expected) ||
    !/^[a-f0-9]{12,64}$/.test(hostname) ||
    !expected.startsWith(hostname)
  ) {
    throw new Error('Maintenance process is not inside the inspected API container.');
  }
}

function validateEnvironment(env, original) {
  if (
    env.MONGO_URI !== 'mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929?replicaSet=rs0' ||
    env.PORT !== '33080' ||
    env.NODE_ENV !== 'production' ||
    env.CONFIG_PATH !== '/app/librechat.yaml'
  ) {
    throw new Error('Maintenance requires the formal API environment.');
  }
  const entries = original.split('\0').filter(Boolean);
  if (entries.length !== Object.keys(env).length) {
    throw new Error('Maintenance environment differs from container startup environment.');
  }
  const names = new Set();
  for (const entry of entries) {
    const index = entry.indexOf('=');
    const name = entry.slice(0, index);
    if (
      index < 1 ||
      names.has(name) ||
      !Object.hasOwn(env, name) ||
      env[name] !== entry.slice(index + 1)
    ) {
      throw new Error('Maintenance environment differs from container startup environment.');
    }
    names.add(name);
  }
}

function assertMaintenanceContext() {
  if (
    !process.execArgv.includes('/app/config/maintenance-gate.js') ||
    process.cwd() !== '/app' ||
    !fs.existsSync('/.dockerenv')
  ) {
    throw new Error('Host maintenance is prohibited. Use npm run maintenance -- <command>.');
  }
  const expected = verifiedContainerId ?? process.argv[1];
  validateContainerIdentity(expected, fs.readFileSync('/etc/hostname', 'utf8').trim());
  verifiedContainerId = expected;
  validateEnvironment(process.env, fs.readFileSync('/proc/1/environ', 'utf8'));
  if (fs.existsSync('/app/.env') && fs.statSync('/app/.env').size !== 0) {
    throw new Error(
      'Maintenance refuses an additional .env; use the original container environment.',
    );
  }
}

if (process.execArgv.includes('/app/config/maintenance-gate.js')) {
  assertMaintenanceContext();
  setTimeout(
    () => {
      console.error(
        'Maintenance deadline exceeded. Changes may already be committed; inspect before retrying.',
      );
      process.exit(124);
    },
    30 * 60 * 1000,
  ).unref();
}
module.exports = { assertMaintenanceContext, validateEnvironment, validateContainerIdentity };
