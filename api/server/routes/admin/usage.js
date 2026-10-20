const express = require('express');
const { createAdminUsageHandlers, createAdminContextHandler } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();
const handlers = createAdminUsageHandlers({ getUsageMetrics: db.getUsageMetrics });

router.use(
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.READ_USAGE),
);
router.get('/context', createAdminContextHandler({ getContextSnapshots: db.getContextSnapshots }));
router.get('/', handlers.getUsage);

module.exports = router;
