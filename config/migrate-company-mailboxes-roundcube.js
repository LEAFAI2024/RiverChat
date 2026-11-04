const { assertTargetHost, parseOptions } = require('./company-mailbox-migration-options');

let options;
try {
  options = parseOptions(process.argv.slice(2));
} catch {
  console.error(
    'Usage: node config/migrate-company-mailboxes-roundcube.js --dry-run --target-db NAME --target-host HOST | --execute --target-db NAME --target-host HOST',
  );
  process.exit(2);
}

const maintenanceExitCode = require('./maintenance-dispatch')(
  'migrate-company-mailboxes-roundcube',
);
if (maintenanceExitCode !== null) process.exit(maintenanceExitCode);

require('dotenv').config();
const mongoose = require('mongoose');
const {
  assertCompanyMailboxMigrationTarget,
  migrateCompanyMailboxesToRoundcube,
} = require('@librechat/data-schemas');
const connect = require('./connect');

(async () => {
  let exitCode = 0;
  try {
    await connect();
    const connection = mongoose.connection;
    assertCompanyMailboxMigrationTarget(connection, options.targetDatabaseName);
    assertTargetHost(connection, options.targetHost);
    const result = await migrateCompanyMailboxesToRoundcube(connection, {
      dryRun: options.mode === 'dry-run',
    });
    console.log(
      JSON.stringify(
        {
          databaseName: connection.name,
          targetHost: options.targetHost,
          mode: options.mode,
          ...result,
        },
        null,
        2,
      ),
    );
  } catch {
    console.error('Company mailbox migration failed; details were omitted.');
    exitCode = 1;
  } finally {
    try {
      await mongoose.disconnect();
    } catch {
      console.error('Company mailbox migration cleanup failed.');
      exitCode = 1;
    }
  }
  process.exit(exitCode);
})();
