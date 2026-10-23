const express = require('express');
const { createAdminCompanyMailboxRuntime } = require('@librechat/api');
const { SystemCapabilities, tenantStorage } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));
const handlers = createAdminCompanyMailboxRuntime(
  {
    withTenantContext: (tenantId, next) => tenantStorage.run({ tenantId }, next),
    createCompanyMailbox: db.createCompanyMailbox,
    listCompanyMailboxes: db.listCompanyMailboxes,
    listCompanyMailboxGroups: db.listCompanyMailboxGroups,
    countCompanyMailboxGroups: db.countCompanyMailboxGroups,
    findCompanyMailboxById: db.findCompanyMailboxById,
    updateCompanyMailbox: db.updateCompanyMailbox,
    findCompanyMailboxGroupById: db.findCompanyMailboxGroupById,
    findCompanyMailboxGroupMembers: db.findCompanyMailboxGroupMembers,
    recordAuditEntry: db.recordAuditEntry,
  },
  {
    CREDS_KEY: process.env.CREDS_KEY,
    AUDIT_LOG_FAIL_CLOSED: process.env.AUDIT_LOG_FAIL_CLOSED,
  },
);

router.use(handlers.tenantContext);

router.get('/', requireCapability(SystemCapabilities.READ_USERS), handlers.list);
router.get('/groups', requireCapability(SystemCapabilities.READ_GROUPS), handlers.listGroups);
router.get(
  '/groups/:id/members',
  requireCapability(SystemCapabilities.READ_GROUPS),
  requireCapability(SystemCapabilities.READ_USERS),
  handlers.listGroupMembers,
);
router.post('/', requireCapability(SystemCapabilities.MANAGE_USERS), handlers.create);
router.patch('/:id', requireCapability(SystemCapabilities.MANAGE_USERS), handlers.update);

module.exports = router;
