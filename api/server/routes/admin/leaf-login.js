const express = require('express');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const leaf = require('~/server/services/leaf');

const router = express.Router();
router.use(
  ['/leaf-login-policy', '/leaf-login-sessions'],
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
);
router.use(leaf.loginAdminRouter);

module.exports = router;
