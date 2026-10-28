const express = require('express');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const leaf = require('~/server/services/leaf');

const router = express.Router();
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));
router.use(
  typeof leaf.rcAdminRouter === 'function'
    ? leaf.rcAdminRouter
    : (_req, res) => res.status(503).json({ ok: false, error: 'RC_STORAGE_UNAVAILABLE' }),
);
module.exports = router;
