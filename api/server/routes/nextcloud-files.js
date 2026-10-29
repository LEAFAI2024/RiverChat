const express = require('express');
const {
  createNextcloudFilesCryptography,
  createNextcloudFilesHandlers,
  resolveNextcloudFilesConfig,
} = require('@librechat/api');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const leaf = require('~/server/services/leaf');
const db = require('~/models');
const { getAppConfig } = require('~/server/services/Config');

const router = express.Router();
const handlers = createNextcloudFilesHandlers({
  withTenantContext: (tenantId, next) => tenantStorage.run({ tenantId }, next),
  getRoleByName: db.getRoleByName,
  findNextcloudFileResourceForProject: db.findNextcloudFileResourceForProject,
  getConfig: async () => {
    const config = await getAppConfig({ baseOnly: true });
    return resolveNextcloudFilesConfig(config);
  },
  decryptSecret: (ciphertext) =>
    createNextcloudFilesCryptography(process.env.CREDS_KEY || '').decrypt(ciphertext),
  isProjectMember: leaf.isNextcloudProjectMember,
  logError: (message, metadata) => logger.error(message, metadata),
});

router.use(handlers.noStore, requireJwtAuth, handlers.tenantContext);
router.get('/entries', handlers.checkReadAccess, handlers.listEntries);
router.get('/content', handlers.checkReadAccess, handlers.readFile);

module.exports = router;
