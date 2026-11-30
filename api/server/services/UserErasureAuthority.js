const mongoose = require('mongoose');
const { createUserErasurePrincipalReader } = require('@librechat/data-schemas');
const { createUserErasureScopeResolver } = require('@librechat/api');
const { createConfiguredNativeNamespaceAuthority } = require('./nativeNamespaceAuthority');

module.exports = createUserErasureScopeResolver({
  readPrincipal: createUserErasurePrincipalReader(mongoose),
  namespaceAuthority: createConfiguredNativeNamespaceAuthority({ baseOnly: true }),
});
