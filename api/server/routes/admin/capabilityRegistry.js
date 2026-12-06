const { createCapabilityRegistryAdminRouter } = require('@librechat/api');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

module.exports = createCapabilityRegistryAdminRouter({
  requireJwtAuth,
  currentScope: () => tenantStorage.getStore(),
  readAdministrationAccess: (userId) => db.readAdministrationAccess(userId),
  resolveRegistry: (request) =>
    request.app.locals.capabilityHubWorkSessionRuntime?.registry,
  reportUnavailable: () => logger.error('[capability-registry] Management unavailable'),
});
