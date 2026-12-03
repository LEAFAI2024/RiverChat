const express = require('express');
const { createAdministrationHandlers, createProjectServiceHandlers } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');
const directory = require('./organizationRuntime');

const router = express.Router();
const handlers = createAdministrationHandlers({
  readAdministrationAccess: db.readAdministrationAccess,
  transferAdministrationOwner: db.transferAdministrationOwner,
  changeAdministrationAssignment: db.changeAdministrationAssignment,
  listAdministrationAssignments: db.listAdministrationAssignments,
  listAdministrationEvents: db.listAdministrationEvents,
  scopeExists: directory.scopeExists,
  listScopes: directory.listScopes,
  reportUnavailable: () => logger.error('[administration] Management storage unavailable'),
});
const projectServices = createProjectServiceHandlers({
  readAdministrationAccess: db.readAdministrationAccess,
  tenantId: directory.tenantId,
  scopeExists: directory.scopeExists,
  services: directory.projectServices,
  reportUnavailable: directory.reportUnavailable,
});

router.use(requireJwtAuth);
router.get('/me', handlers.me);
router.get('/directory', handlers.directory);
router.get('/projects/:groupId/services', projectServices.read);
router.put('/projects/:groupId/services', projectServices.update);
router.get('/assignments', handlers.assignments);
router.get('/events', handlers.events);
router.post('/owner', handlers.transferOwner);
router.put('/assignments', handlers.changeAssignment);

module.exports = router;
