const express = require('express');
const {
  createFilexHandlers,
  createFilexNativeHandlers,
  createFilexUploadHandlers,
} = require('@librechat/api');
const { configSchema } = require('librechat-data-provider');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { getAppConfig } = require('~/server/services/Config');
const leaf = require('~/server/services/leaf');
const db = require('~/models');

const router = express.Router();
const dependencies = {
  resolvePrincipal: leaf.resolveFilexPrincipal,
  getConfig: async () =>
    configSchema.shape.filex.parse((await getAppConfig({ baseOnly: true })).config?.filex),
  getSecret: (name) => process.env[name],
  getRoleByName: leaf.readRoleForRequest,
  authorizeFilexRole: leaf.authorizeFilexRole,
  isFilexProjectEnabled: leaf.isFilexProjectEnabled,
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
router.post(/^\/native\/([1-9]\d{0,15})\/(api\/.*)$/, (req, res, next) => {
  if (req.params[1] === 'api/files/manager' && req.query.action === 'upload') {
    return upload.native(req, res, next);
  }
  return native.write(req, res);
});
router.get(/^\/native\/([1-9]\d{0,15})\/api\/files\/ops$/, native.operations);
router.get(/^\/native\/([1-9]\d{0,15})\/(api\/.*)$/, native.read);
module.exports = router;
