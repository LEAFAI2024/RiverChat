const {
  createOnlyOfficeRouter,
  createOnlyOfficeStorage,
  createFilexAccess,
  filexScopedPath,
  filexRelativePath,
  readFilexBytes,
  resolveFilexConversationId,
} = require('@librechat/api');
const { createHash } = require('crypto');
const path = require('path');
const { configSchema } = require('librechat-data-provider');
const { logger } = require('@librechat/data-schemas');
const db = require('~/models');
const { requireJwtAuth } = require('~/server/middleware');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const { getFileStrategy } = require('~/server/utils/getFileStrategy');
const { getAppConfig } = require('~/server/services/Config');
const leaf = require('~/server/services/leaf');

const filexDependencies = {
  getConfig: async () =>
    configSchema.shape.filex.parse((await getAppConfig({ baseOnly: true })).config?.filex),
  getSecret: (name) => process.env[name],
  resolvePrincipal: leaf.resolveFilexPrincipal,
  getRoleByName: (request, name) => leaf.readRoleForRequest(request, name),
  authorizeFilexRole: leaf.authorizeFilexRole,
  isFilexProjectEnabled: leaf.isFilexProjectEnabled,
  isProjectMember: leaf.isFilexProjectMember,
  logError: (message, metadata) => logger.error(message, metadata),
};
const withFilexAccess = createFilexAccess(filexDependencies);

async function readFilexOfficeSource(request, projectId, filexPath, resourceId, maxBytes) {
  const operation = () =>
    withFilexAccess(
      request,
      projectId,
      async ({ resource, config, request: filexRequest }) => {
        const scopedPath = filexScopedPath(resource.rootPath, filexPath);
        if (filexRelativePath(resource.rootPath, scopedPath) !== filexPath)
          throw new Error('FILEX_PATH_INVALID');
        const response = await filexRequest('/api/files/manager', {
          action: 'preview',
          path: scopedPath,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error('FILEX_READ_FAILED');
        }
        return {
          bytes: await readFilexBytes(response, Math.min(maxBytes, config.maxFileBytes)),
          resourceId: `${resource.id}:${resource.revision}`,
        };
      },
      resourceId,
    );
  return operation();
}

const storage = createOnlyOfficeStorage({
  findFileById: db.findFileById,
  createFile: db.createFile,
  getStrategyFunctions,
  getFileStrategy: (request) => getFileStrategy(request.config, { context: 'message_attachment' }),
  readFilexSource: async (request, session) => {
    const { bytes } = await readFilexOfficeSource(
      request,
      session.filexProjectId,
      session.filexPath,
      session.filexResourceId,
      session.sourceBytes,
    );
    return bytes;
  },
});

module.exports = createOnlyOfficeRouter({
  requireAuth: requireJwtAuth,
  createSession: db.createOnlyOfficeSession,
  createFilexSession: async (request, input) => {
    const source = await readFilexOfficeSource(
      request,
      input.projectId,
      input.path,
      input.resourceId,
      input.maxFileBytes,
    );
    const filename = path.posix.basename(input.path);
    return db.createFilexOnlyOfficeSession({
      userId: input.userId,
      tenantId: input.tenantId,
      filexTenantId: input.filexTenantId,
      accessScopeId: input.accessScopeId,
      conversationId: resolveFilexConversationId(input.conversationId, input.projectId),
      filexProjectId: input.projectId,
      filexResourceId: source.resourceId,
      filexPath: input.path,
      sourceFilename: filename,
      sourceBytes: source.bytes.length,
      sourceSha256: createHash('sha256').update(source.bytes).digest('hex'),
      leafSessionHash: input.leafSessionHash,
      mode: input.mode,
      maxFileBytes: input.maxFileBytes,
      ttlSeconds: input.ttlSeconds,
    });
  },
  createFilexSessionReference: (request, input) =>
    leaf.createOnlyOfficeFilexSessionReference(request, input.projectId, input.userId, input.mode),
  authorizeFilexRead: (request, scope) => leaf.authorizeOnlyOfficeFilexRead(request, scope),
  getActiveSession: db.getActiveOnlyOfficeSessionById,
  getSession: db.getOnlyOfficeSessionById,
  getScopedSession: db.getScopedOnlyOfficeSession,
  hasSaveReceipt: db.hasOnlyOfficeSaveReceipt,
  getSaveReceipt: db.getOnlyOfficeSaveReceipt,
  recordSaveReceipt: db.recordOnlyOfficeSaveReceipt,
  beginFilexSaveOperation: db.beginOnlyOfficeFilexSaveOperation,
  getPendingFilexSaveOperation: db.getPendingOnlyOfficeFilexSaveOperation,
  acknowledgeFilexSaveOperation: db.acknowledgeOnlyOfficeFilexSaveOperation,
  getEditedCopies: db.getOnlyOfficeEditedCopies,
  ...storage,
});
