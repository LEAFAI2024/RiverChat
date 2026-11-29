const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { readFailureTrace } = require('./readFailureTrace');
const {
  createUserPreferencesHandler,
  createLeafWorkspaceSetupHandler,
} = require('@librechat/api');
const {
  updateUserPluginsController,
  resendVerificationController,
  getTermsStatusController,
  acceptTermsController,
  verifyEmailController,
  requestEmailChangeController,
  confirmEmailChangeController,
  deleteUserController,
  getUserController,
} = require('~/server/controllers/UserController');
const {
  verifyEmailLimiter,
  emailChangeLimiter,
  emailChangeSubmissionLimiter,
  emailChangeSubmissionIpLimiter,
  verifyEmailSubmissionLimiter,
  configMiddleware,
  strictConfigMiddleware,
  canDeleteAccount,
  requireJwtAuth,
} = require('~/server/middleware');

const settings = require('./settings');
const { updateUserStatefulCodeEnvironment, updateUserMatterPreferences, updateUser } = require('~/models');

const router = express.Router();

const updateUserPreferences = createUserPreferencesHandler({
  updateStatefulCodeEnvironment: updateUserStatefulCodeEnvironment,
  updateMatterPreferences: updateUserMatterPreferences,
});
const completeLeafWorkspaceSetup = createLeafWorkspaceSetupHandler({
  completeSetup: (userId, tenantId, options) =>
    updateUser(
      userId,
      { leafWorkspaceSetupStatus: 'complete' },
      { provider: 'leaf', ...(tenantId ? { tenantId } : {}) },
      options,
    ),
});

router.use('/settings', settings);
router.get('/', readFailureTrace('/api/user', logger), requireJwtAuth, getUserController);
router.patch('/preferences', requireJwtAuth, configMiddleware, updateUserPreferences);
router.post('/leaf-workspace-setup/complete', requireJwtAuth, completeLeafWorkspaceSetup);
router.get('/terms', requireJwtAuth, getTermsStatusController);
router.post('/terms/accept', requireJwtAuth, acceptTermsController);
router.post('/plugins', requireJwtAuth, updateUserPluginsController);
router.delete('/delete', requireJwtAuth, canDeleteAccount, configMiddleware, deleteUserController);
router.post(
  '/email/change',
  requireJwtAuth,
  emailChangeLimiter,
  strictConfigMiddleware,
  requestEmailChangeController,
);
router.post(
  '/email/verify',
  emailChangeSubmissionIpLimiter,
  emailChangeSubmissionLimiter,
  confirmEmailChangeController,
);
router.post('/verify', verifyEmailSubmissionLimiter, verifyEmailController);
router.post('/verify/resend', verifyEmailLimiter, resendVerificationController);

module.exports = router;
