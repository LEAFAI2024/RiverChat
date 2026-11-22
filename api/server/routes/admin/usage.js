const express = require('express');
const {
  createAdminErrorLogHandlers,
  createAdminUsageHandlers,
  createAdminBrowserPayloadUsageHandler,
  createAdminContextHandler,
} = require('@librechat/api');
const { SystemCapabilities, getLogDirectory } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const configMiddleware = require('~/server/middleware/config/app');
const db = require('~/models');
const leaf = require('~/server/services/leaf');

const router = express.Router();
const handlers = createAdminUsageHandlers({
  getUsageMetrics: db.getUsageMetrics,
  listLeafProjects: leaf.listLeafProjects,
  systemProjectTenantId: process.env.LEAF_TENANT_ID,
  strictTenantIsolation: process.env.TENANT_ISOLATION_STRICT === 'true',
  // The router below requires the platform-level READ_USAGE grant when the caller has no tenant.
  allowSystemUsageScope: true,
});
const errorLogHandlers = createAdminErrorLogHandlers({
  logDirectory: getLogDirectory(),
});
const browserPayloadUsageHandler = createAdminBrowserPayloadUsageHandler({
  listBrowserPayloadUsage: db.listBrowserPayloadUsage,
  strictTenantIsolation: process.env.TENANT_ISOLATION_STRICT === 'true',
  allowSystemUsageScope: true,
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
router.get('/browser-payload', browserPayloadUsageHandler);
router.get('/', configMiddleware, handlers.getUsage);

module.exports = router;
