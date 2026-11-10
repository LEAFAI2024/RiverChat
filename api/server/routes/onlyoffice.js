const { createOnlyOfficeRouter, createOnlyOfficeStorage } = require('@librechat/api');
const db = require('~/models');
const { requireJwtAuth } = require('~/server/middleware');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const { getFileStrategy } = require('~/server/utils/getFileStrategy');

const storage = createOnlyOfficeStorage({
  findFileById: db.findFileById,
  createFile: db.createFile,
  getStrategyFunctions,
  getFileStrategy: (request) => getFileStrategy(request.config, { context: 'message_attachment' }),
});

module.exports = createOnlyOfficeRouter({
  requireAuth: requireJwtAuth,
  createSession: db.createOnlyOfficeSession,
  getActiveSession: db.getActiveOnlyOfficeSessionById,
  getSession: db.getOnlyOfficeSessionById,
  getScopedSession: db.getScopedOnlyOfficeSession,
  hasSaveReceipt: db.hasOnlyOfficeSaveReceipt,
  recordSaveReceipt: db.recordOnlyOfficeSaveReceipt,
  getEditedCopies: db.getOnlyOfficeEditedCopies,
  ...storage,
});
