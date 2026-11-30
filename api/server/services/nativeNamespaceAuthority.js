const {
  createLeafNativeNamespaceAuthority,
  readLeafNativeNamespaceAuthorityFile,
} = require('@librechat/api');
const { getAppConfig } = require('~/server/services/Config');

/** All server consumers share the LEAF runtime reader; non-LEAF authority remains unchanged. */
function createConfiguredNativeNamespaceAuthority({ baseOnly = false } = {}) {
  const leafEnabled = process.env.LEAF_LOGIN_ENABLED === 'true';
  const legacy = createLeafNativeNamespaceAuthority({
    businessTenantId: process.env.LEAF_TENANT_ID,
    loadConfig: baseOnly ? () => getAppConfig({ baseOnly: true }) : getAppConfig,
    readAuthority: readLeafNativeNamespaceAuthorityFile,
  });
  return {
    resolve: (principal) =>
      leafEnabled && principal.provider === 'leaf'
        ? require('./leaf').resolveRegisteredNativeNamespace(
            principal,
            baseOnly ? 'base-only' : undefined,
          )
        : legacy.resolve(principal),
  };
}

module.exports = { createConfiguredNativeNamespaceAuthority };
