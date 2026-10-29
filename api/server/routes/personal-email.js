const express = require('express');
const {
  createPersonalEmailHandlers,
  createAdminPersonalEmailHandler,
  createAdminPersonalEmailRemoveHandler,
  encryptCredential,
  decryptCredential,
} = require('@librechat/api');
const { logger, tenantStorage, SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');
const { getAppConfig } = require('~/server/services/Config');

const router = express.Router();
const handlers = createPersonalEmailHandlers({
  withTenantContext: (tenantId, next) => tenantStorage.run({ tenantId }, next),
  getRoleByName: db.getRoleByName,
  findBinding: db.findPersonalEmailBinding,
  getEmailUrl: async () =>
    (await getAppConfig({ baseOnly: true })).interfaceConfig?.nextcloud?.emailUrl,
  decrypt: decryptCredential,
  logError: (message, metadata) => logger.error(message, metadata),
});
const assignOwner = createAdminPersonalEmailHandler({
  getEmailUrl: async () =>
    (await getAppConfig({ baseOnly: true })).interfaceConfig?.nextcloud?.emailUrl,
  findOwnerById: db.getUserById,
  encrypt: encryptCredential,
  request: fetch,
  assign: db.assignPersonalEmailBinding,
  logError: (message, metadata) => logger.error(message, metadata),
});
const removeOwner = createAdminPersonalEmailRemoveHandler({
  remove: db.removePersonalEmailBinding,
  logError: (message, metadata) => logger.error(message, metadata),
});

router.use(handlers.noStore, requireJwtAuth, handlers.tenantContext);
router.post(
  '/admin/account/remove',
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.MANAGE_USERS),
  removeOwner,
);
router.post(
  '/admin/account',
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.MANAGE_USERS),
  assignOwner,
);
router.get(
  '/mailboxes',
  handlers.checkAccess,
  handlers.requireVerifiedOwnerBinding,
  handlers.listMailboxes,
);
router.get(
  '/messages',
  handlers.checkAccess,
  handlers.requireVerifiedOwnerBinding,
  handlers.listMessages,
);
router.get(
  '/messages/:id',
  handlers.checkAccess,
  handlers.requireVerifiedOwnerBinding,
  handlers.getMessage,
);

module.exports = router;
