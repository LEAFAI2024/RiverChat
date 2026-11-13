const express = require('express');
const {
  createFilexHandlers,
  createFilexNativeHandlers,
  createFilexUploadHandlers,
} = require('@librechat/api');
const { configSchema } = require('librechat-data-provider');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { getAppConfig } = require('~/server/services/Config');
const leaf = require('~/server/services/leaf');
const db = require('~/models');

const router = express.Router();
const dependencies = {
  withTenantContext: (tenantId, next) => tenantStorage.run({ tenantId }, next),
  getConfig: async () =>
    configSchema.shape.filex.parse((await getAppConfig({ baseOnly: true })).config?.filex),
  getSecret: (name) => process.env[name],
  resolvePrincipal: leaf.resolveFilexPrincipal,
  getRoleByName: (request, name) => leaf.readRoleForRequest(request, name),
  isProjectMember: leaf.isFilexProjectMember,
  logError: (message, metadata) => logger.error(message, metadata),
  getOnlyOfficeFilexSaveOperation: db.getOnlyOfficeFilexSaveOperation,
  completeOnlyOfficeFilexSaveOperation: db.completeOnlyOfficeFilexSaveOperation,
};
const handlers = createFilexHandlers(dependencies);
const native = createFilexNativeHandlers(dependencies);
const upload = createFilexUploadHandlers(dependencies);
router.use(requireJwtAuth);
router.get('/entries', handlers.listEntries);
router.get('/content', handlers.readFile);
router.get('/native-session', native.session);
router.get('/upload-capability', upload.capability);
router.post('/upload', upload.multipart);
router.get(/^\/native\/([1-9]\d{0,15})\/(api\/.*)$/, native.read);
module.exports = router;
