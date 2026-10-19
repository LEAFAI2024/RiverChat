const maintenanceExitCode = require('./maintenance-dispatch')('migrate-tenant-indexes');
if (maintenanceExitCode !== null) process.exit(maintenanceExitCode);

require('dotenv').config();
process.env.MONGO_AUTO_INDEX = 'false';
process.env.MONGO_AUTO_CREATE = 'false';
const mongoose = require('mongoose');
const { migrateTenantIndexes } = require('@librechat/data-schemas');
const connect = require('./connect');

(async () => {
  try {
    await connect();
    const result = await migrateTenantIndexes(mongoose.connection, {
      dryRun: process.argv.includes('--dry-run'),
    });
    process.exitCode = result.errors.length > 0 ? 1 : 0;
  } catch {
    console.error('Tenant index migration failed; details were omitted.');
    process.exitCode = 1;
  } finally {
    try {
      await mongoose.disconnect();
    } catch {
      console.error('Tenant index migration cleanup failed: MongoDB disconnect did not complete.');
      process.exitCode = 1;
    }
  }
  /** Redis/cache clients opened by connect() may otherwise keep this one-off command alive. */
  process.exit(process.exitCode ?? 0);
})();
