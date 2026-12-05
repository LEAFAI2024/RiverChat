const express = require('express');
const {
  createAdminErrorLogHandlers,
  createAdminUsageHandlers,
  createAdminBrowserPayloadUsageHandler,
  createAdminContextHandler,
} = require('@librechat/api');
const { SystemCapabilities, getLogDirectory } = require('@librechat/data-schemas');
const { hasCapability, requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const configMiddleware = require('~/server/middleware/config/app');
const db = require('~/models');

const router = express.Router();
const handlers = createAdminUsageHandlers({
  getUsageMetrics: db.getUsageMetrics,
  canReadSystemUsage: (user) =>
    hasCapability(user, SystemCapabilities.ACCESS_ADMIN) &&
    hasCapability(user, SystemCapabilities.READ_USAGE),
  strictTenantIsolation: process.env.TENANT_ISOLATION_STRICT === 'true',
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

router.use(requireJwtAuth);
router.get(
  '/errors',
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.READ_ERROR_LOGS),
  errorLogHandlers.getErrorLogs,
);

router.get(
  '/context',
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.READ_USAGE),
  createAdminContextHandler({ getContextSnapshots: db.getContextSnapshots }),
);
router.get(
  '/browser-payload',
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.READ_USAGE),
  browserPayloadUsageHandler,
);
router.get('/', configMiddleware, handlers.getUsage);

module.exports = router;
