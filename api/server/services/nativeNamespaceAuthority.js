const {
  createLeafNativeNamespaceAuthority,
  readLeafNativeNamespaceAuthorityFile,
} = require('@librechat/api');
const { resolve: resolveBoundLeafNamespace } = require('./leafNamespaceResolver');
const { getAppConfig } = require('~/server/services/Config');

/** All server consumers share the LEAF runtime reader; non-LEAF authority remains unchanged. */
function createConfiguredNativeNamespaceAuthority({ baseOnly = false } = {}) {
  const legacy = createLeafNativeNamespaceAuthority({
    businessTenantId: process.env.LEAF_TENANT_ID,
    loadConfig: baseOnly ? () => getAppConfig({ baseOnly: true }) : getAppConfig,
    readAuthority: readLeafNativeNamespaceAuthorityFile,
  });
  return {
    resolve: (principal) =>
      principal.provider === 'leaf'
        ? resolveBoundLeafNamespace(principal)
        : legacy.resolve(principal),
  };
}

module.exports = { createConfiguredNativeNamespaceAuthority };
