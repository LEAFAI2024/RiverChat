const { createOwnerCatalogRouter } = require('@librechat/api');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');
const store = require('~/models/capabilityCatalog');

module.exports = createOwnerCatalogRouter({
  store,
  requireJwtAuth,
  currentScope: () => tenantStorage.getStore(),
  readAdministrationAccess: (userId) => db.readAdministrationAccess(userId),
  reportUnavailable: () => logger.error('[capability-catalog] Management unavailable'),
});
