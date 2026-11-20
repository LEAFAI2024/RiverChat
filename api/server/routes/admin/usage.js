const express = require('express');
const {
  createAdminErrorLogHandlers,
  createAdminUsageHandlers,
  createAdminContextHandler,
} = require('@librechat/api');
const { SystemCapabilities, getLogDirectory } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const configMiddleware = require('~/server/middleware/config/app');
const leaf = require('~/server/services/leaf');
const db = require('~/models');

const router = express.Router();
const handlers = createAdminUsageHandlers({
  getUsageMetrics: db.getUsageMetrics,
  listLeafProjects: leaf.listNextcloudProjects,
  systemProjectTenantId: process.env.LEAF_TENANT_ID,
  strictTenantIsolation: process.env.TENANT_ISOLATION_STRICT === 'true',
  // The router below requires the platform-level READ_USAGE grant when the caller has no tenant.
  allowSystemUsageScope: true,
});
const errorLogHandlers = createAdminErrorLogHandlers({
  logDirectory: getLogDirectory(),
});

router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));
router.get(
  '/errors',
  requireCapability(SystemCapabilities.READ_ERROR_LOGS),
  errorLogHandlers.getErrorLogs,
);

router.use(requireCapability(SystemCapabilities.READ_USAGE));
router.get('/context', createAdminContextHandler({ getContextSnapshots: db.getContextSnapshots }));
router.get('/projects', handlers.listProjects);
router.get('/', configMiddleware, handlers.getUsage);

module.exports = router;
