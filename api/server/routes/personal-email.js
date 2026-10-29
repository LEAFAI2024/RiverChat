const express = require('express');
const {
  createPersonalEmailHandlers,
  encryptCredential,
  decryptCredential,
} = require('@librechat/api');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');
const { getAppConfig } = require('~/server/services/Config');

const router = express.Router();
const authPluginKey = 'nextcloud-personal-email';
const handlers = createPersonalEmailHandlers({
  withTenantContext: (tenantId, next) => tenantStorage.run({ tenantId }, next),
  getRoleByName: db.getRoleByName,
  getEmailUrl: async () =>
    (await getAppConfig({ baseOnly: true })).interfaceConfig?.nextcloud?.emailUrl,
  findCredential: async (userId, pluginKey, field) => {
    const auth = await db.findOnePluginAuth({ userId, pluginKey, authField: field });
    return auth?.value ?? null;
  },
  saveCredential: async (userId, pluginKey, field, value) => {
    await db.updatePluginAuth({ userId, pluginKey, authField: field, value });
  },
  deleteCredential: async (userId) => {
    await db.deletePluginAuth({ userId, pluginKey: authPluginKey, all: true });
  },
  encrypt: encryptCredential,
  decrypt: decryptCredential,
  logError: (message, metadata) => logger.error(message, metadata),
});

router.use(handlers.noStore, requireJwtAuth, handlers.tenantContext);
router.post(
  '/account',
  handlers.checkAccess,
  handlers.requireVerifiedOwnerBinding,
  handlers.connect,
);
router.delete('/account', handlers.checkAccess, handlers.disconnect);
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
