const express = require('express');
const { createOrganizationHandlers } = require('@librechat/api');
const { requireJwtAuth } = require('~/server/middleware');
const { readAdministrationAccess } = require('~/models');

const runtime = require('./organizationRuntime');
const handlers = createOrganizationHandlers({
  directory: runtime.directory,
  tenantId: runtime.tenantId,
  readAdministrationAccess,
  reportUnavailable: runtime.reportUnavailable,
});
const router = express.Router();
router.use(requireJwtAuth);
router.get('/', handlers.list);
router.post('/', handlers.create);
router.put('/:companyId', handlers.update);
module.exports = router;
