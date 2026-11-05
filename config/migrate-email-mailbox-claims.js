const usage =
  'Usage: node config/migrate-email-mailbox-claims.js --dry-run|--execute --tenant-id TENANT_ID';
const allowedErrors = new Set([
  'MAILBOX_MIGRATION_CONTEXT_INVALID',
  'MAILBOX_MIGRATION_MODEL_MISSING',
  'MAILBOX_MIGRATION_FENCE_NOT_BLOCKED',
  'MAILBOX_MIGRATION_FENCE_BUSY',
  'MAILBOX_MIGRATION_INVENTORY_CONFLICT',
  'MAILBOX_MIGRATION_CLAIM_CONFLICT',
  'MAILBOX_MIGRATION_INVENTORY_CHANGED',
  'MAILBOX_WRITE_FENCE_CONTEXT_INVALID',
  'MAILBOX_WRITE_FENCE_INDEX_MISSING',
  'MAILBOX_WRITE_FENCE_UNAVAILABLE',
  'MAILBOX_WRITE_FENCE_OPEN_FAILED',
  'MAILBOX_ADDRESS_CLAIM_UNAVAILABLE',
  'MAILBOX_ADDRESS_CLAIM_STORE_UNAVAILABLE',
  'MAILBOX_ADDRESS_UNIQUE_INDEX_MISSING',
  'MAILBOX_WRITE_FENCE_RELEASE_FAILED',
]);

function parseOptions(args) {
  if (
    args.length !== 3 ||
    (args[0] !== '--dry-run' && args[0] !== '--execute') ||
    args[1] !== '--tenant-id' ||
    !args[2] ||
    args[2].trim() !== args[2] ||
    args[2].length > 128 ||
    args[2] === '__SYSTEM__'
  ) {
    throw new Error('EMAIL_MAILBOX_CLAIM_OPTIONS_INVALID');
  }
  return { mode: args[0] === '--execute' ? 'execute' : 'dry-run', tenantId: args[2] };
}

function getSafeErrorCode(error) {
  const code = error instanceof Error ? error.message : '';
  return allowedErrors.has(code) ? code : 'MAILBOX_CUTOVER_FAILED';
}

async function run(args, dependencies = {}) {
  let options;
  try {
    options = parseOptions(args);
  } catch {
    (dependencies.writeError ?? console.error)(usage);
    return 2;
  }

  const dispatch = dependencies.dispatch ?? require('./maintenance-dispatch');
  const maintenanceExitCode = dispatch('migrate-email-mailbox-claims', { args });
  if (maintenanceExitCode !== null) return maintenanceExitCode;

  require('dotenv').config();
  const mongoose = dependencies.mongoose ?? require('mongoose');
  const connect = dependencies.connect ?? require('./connect');
  const schemas = dependencies.schemas ?? require('@librechat/data-schemas');
  const write = dependencies.write ?? console.log;
  const writeError = dependencies.writeError ?? console.error;
  let exitCode = 0;
  try {
    await connect();
    const migration = schemas.createMailboxClaimMigration(mongoose);
    const cutover = schemas.createMailboxClaimCutover(mongoose);
    const result = await schemas.tenantStorage.run(
      { tenantId: options.tenantId, userId: 'system:email-mailbox-claims' },
      () =>
        options.mode === 'dry-run'
          ? migration(options.tenantId, { dryRun: true })
          : cutover(options.tenantId),
    );
    write(JSON.stringify({ mode: options.mode, tenantId: options.tenantId, ...result }, null, 2));
  } catch (error) {
    writeError(`Email mailbox claim migration failed: ${getSafeErrorCode(error)}`);
    exitCode = 1;
  } finally {
    try {
      await mongoose.disconnect();
    } catch {
      writeError('Email mailbox claim migration cleanup failed.');
      exitCode = 1;
    }
  }
  return exitCode;
}

if (require.main === module) {
  run(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { parseOptions, getSafeErrorCode, run };
