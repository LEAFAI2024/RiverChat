const express = require('express');
const { createAdminNextcloudFilesHandlers } = require('@librechat/api');
const { SystemCapabilities, tenantStorage } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const leaf = require('~/server/services/leaf');
const db = require('~/models');

const router = express.Router();
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));

const handlers = createAdminNextcloudFilesHandlers(
  {
    withTenantContext: (tenantId, next) => tenantStorage.run({ tenantId }, next),
    createNextcloudFileResource: db.createNextcloudFileResource,
    listNextcloudFileResources: db.listNextcloudFileResources,
    findNextcloudFileResourceById: db.findNextcloudFileResourceById,
    updateNextcloudFileResource: db.updateNextcloudFileResource,
    listLeafProjects: leaf.listNextcloudProjects,
    recordAuditEntry: db.recordAuditEntry,
  },
  { CREDS_KEY: process.env.CREDS_KEY },
);

router.use(handlers.tenantContext);
router.get('/', requireCapability(SystemCapabilities.READ_GROUPS), handlers.list);
router.get('/projects', requireCapability(SystemCapabilities.READ_GROUPS), handlers.listProjects);
router.post('/', requireCapability(SystemCapabilities.MANAGE_USERS), handlers.create);
router.patch('/:id', requireCapability(SystemCapabilities.MANAGE_USERS), handlers.update);

module.exports = router;
