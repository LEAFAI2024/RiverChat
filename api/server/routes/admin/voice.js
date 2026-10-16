const express = require('express');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const leaf = require('~/server/services/leaf');

const router = express.Router();
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));
const read = requireCapability(SystemCapabilities.READ_CONFIGS);
const manage = requireCapability(SystemCapabilities.MANAGE_CONFIGS);
router.use((req, res, next) => {
  const isEngineTest = /^\/engine\/test\/?$/i.test(req.path);
  if (req.method === 'GET') return read(req, res, next);
  if (req.method === 'PUT' || (req.method === 'POST' && isEngineTest))
    return manage(req, res, next);
  return res
    .status(405)
    .json({ success: false, error_code: 'METHOD_NOT_ALLOWED', write_allowed: false });
});
router.use(leaf.voiceAdminRouter);

module.exports = router;
