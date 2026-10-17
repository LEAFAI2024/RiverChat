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

const read = requireCapability(SystemCapabilities.READ_USERS);
const manage = requireCapability(SystemCapabilities.MANAGE_USERS);

router.use((req, res, next) => {
  if (req.method === 'GET') return read(req, res, next);
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
    return manage(req, res, next);
  }
  return res.status(405).json({
    success: false,
    error_code: 'METHOD_NOT_ALLOWED',
    write_allowed: false,
  });
});

router.use(
  typeof leaf.whatsappCompanyLineAdminRouter === 'function'
    ? leaf.whatsappCompanyLineAdminRouter
    : (_req, res) =>
        res.status(503).json({
          success: false,
          error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_NOT_DEPLOYED',
          write_allowed: false,
        }),
);

module.exports = router;
