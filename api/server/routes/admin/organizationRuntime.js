const { logger } = require('@librechat/data-schemas');
const { createOrganizationDirectoryRuntime, registerShutdownTask } = require('@librechat/api');

const reportUnavailable = () => logger.error('[organizations] Business directory unavailable');
const runtime = createOrganizationDirectoryRuntime({
  connectionString: process.env.LEAF_DATABASE_URL,
  tenantId: process.env.LEAF_TENANT_ID,
  reportUnavailable,
});
registerShutdownTask('organization directory', runtime.close);
module.exports = { ...runtime, reportUnavailable };
