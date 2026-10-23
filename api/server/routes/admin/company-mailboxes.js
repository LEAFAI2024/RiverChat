const express = require('express');
const {
  createAdminCompanyMailboxHandlers,
  createCompanyMailboxCryptography,
} = require('@librechat/api');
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
router.use((req, res, next) => {
  const tenantId = req.user?.tenantId;
  if (typeof tenantId !== 'string' || !tenantId.trim()) {
    return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
  }
  return tenantStorage.run({ tenantId }, next);
});

const handlers = createAdminCompanyMailboxHandlers({
  createCompanyMailbox: db.createCompanyMailbox,
  listCompanyMailboxes: db.listCompanyMailboxes,
  listGroups: db.listGroups,
  countGroups: db.countGroups,
  findCompanyMailboxById: db.findCompanyMailboxById,
  updateCompanyMailbox: db.updateCompanyMailbox,
  findGroupById: db.findGroupById,
  findUsers: db.findUsers,
  encryptSecret: (plaintext) =>
    createCompanyMailboxCryptography(process.env.CREDS_KEY ?? '').encrypt(plaintext),
  recordAuditEntry: db.recordAuditEntry,
  auditFailClosed: process.env.AUDIT_LOG_FAIL_CLOSED !== 'false',
});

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
