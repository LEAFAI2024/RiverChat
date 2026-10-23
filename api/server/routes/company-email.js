const express = require('express');
const { createAssignedCompanyMailboxHandler, generateCheckAccess } = require('@librechat/api');
const { PermissionTypes, Permissions } = require('librechat-data-provider');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { getRoleByName, findGroupById, listCompanyMailboxesForUser } = require('~/models');

const router = express.Router();
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(requireJwtAuth);
router.use((req, res, next) => {
  const tenantId = req.user?.tenantId;
  if (typeof tenantId !== 'string' || !tenantId.trim()) {
    return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
  }
  return tenantStorage.run({ tenantId }, next);
});

const checkEmailRead = generateCheckAccess({
  permissionType: PermissionTypes.NEXTCLOUD_EMAIL,
  permissions: [Permissions.USE, Permissions.READ],
  getRoleByName: async (...args) => {
    try {
      return await getRoleByName(...args);
    } catch {
      logger.error('[companyEmail] Role lookup failed');
      throw new Error('Role authorization unavailable');
    }
  },
});
router.get(
  '/mailboxes',
  checkEmailRead,
  createAssignedCompanyMailboxHandler({
    listCompanyMailboxesForUser,
    findGroupById,
    logError: (message, metadata) => logger.error(message, metadata),
  }),
);

module.exports = router;
