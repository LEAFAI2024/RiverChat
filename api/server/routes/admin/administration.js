const express = require('express');
const { createAdministrationHandlers } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');
const leaf = require('~/server/services/leaf');

const router = express.Router();
const handlers = createAdministrationHandlers({
  readAdministrationAccess: db.readAdministrationAccess,
  transferAdministrationOwner: db.transferAdministrationOwner,
  changeAdministrationAssignment: db.changeAdministrationAssignment,
  listAdministrationAssignments: db.listAdministrationAssignments,
  listAdministrationEvents: db.listAdministrationEvents,
  scopeExists: leaf.administrationScopeExists,
  listScopes: leaf.listAdministrationScopes,
  reportUnavailable: () => logger.error('[administration] Management storage unavailable'),
});

router.use(requireJwtAuth);
router.get('/me', handlers.me);
router.get('/directory', handlers.directory);
router.get('/assignments', handlers.assignments);
router.get('/events', handlers.events);
router.post('/owner', handlers.transferOwner);
router.put('/assignments', handlers.changeAssignment);

module.exports = router;
