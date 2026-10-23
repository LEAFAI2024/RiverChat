const express = require('express');
const { createCompanyEmailHandlers } = require('@librechat/api');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();
const handlers = createCompanyEmailHandlers({
  withTenantContext: (tenantId, next) => tenantStorage.run({ tenantId }, next),
  getRoleByName: db.getRoleByName,
  listCompanyMailboxesForUser: db.listCompanyMailboxesForUser,
  findGroupById: db.findGroupById,
  logError: (message, metadata) => logger.error(message, metadata),
});
router.use(handlers.noStore, requireJwtAuth, handlers.tenantContext);
router.get(
  '/mailboxes',
  handlers.checkReadAccess,
  handlers.listMailboxes,
);

module.exports = router;
