const mongoose = require('mongoose');
const { createUserErasurePrincipalReader } = require('@librechat/data-schemas');
const {
  createUserErasureScopeResolver,
  createLeafNativeNamespaceAuthority,
  readLeafNativeNamespaceAuthorityFile,
} = require('@librechat/api');
const { getAppConfig } = require('~/server/services/Config');

module.exports = createUserErasureScopeResolver({
  readPrincipal: createUserErasurePrincipalReader(mongoose),
  namespaceAuthority: createLeafNativeNamespaceAuthority({
    businessTenantId: process.env.LEAF_TENANT_ID,
    loadConfig: () => getAppConfig({ baseOnly: true }),
    readAuthority: readLeafNativeNamespaceAuthorityFile,
  }),
});
