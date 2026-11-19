const { runAsSystem, tenantStorage } = require('@librechat/data-schemas');
const { createBrowserOwnerAuthorizer } = require('@librechat/api');
const { getUserById, getRoleByName, getConvo } = require('~/models');

const reauthorizeBrowserOwner = createBrowserOwnerAuthorizer({
  getUserById,
  getRoleByName,
  getConvo,
  runAsSystem,
  withTenant: (tenantId, fn) => tenantStorage.run({ tenantId }, fn),
});
module.exports = { reauthorizeBrowserOwner };
