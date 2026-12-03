const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { readFailureTrace } = require('./readFailureTrace');
const {
  createUserPreferencesHandler,
  createLeafWorkspaceSetupHandler,
  createOnboardingProfileHandler,
  createOnboardingCompanyHandler,
  createOnboardingCompleteHandler,
  createOnboardingPmsSuggestionsHandler,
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
const { updateUserStatefulCodeEnvironment, updateUserMatterPreferences, updateUser, getUserById, readAdministrationAccess, bootstrapCompanyFounder, hasCompanyFounderReceipt } = require('~/models');
const organizationRuntime = require('./admin/organizationRuntime');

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
const saveOnboardingProfile = createOnboardingProfileHandler({
  save: (userId, profile) => updateUser(userId, profile, { agentTriggerDeletionStartedAt: { $exists: false } }, { preserveExpiresAt: true }),
  reportFailure: () => logger.error('[onboarding] Unable to save profile'),
});
const getOnboardingPmsSuggestions = createOnboardingPmsSuggestionsHandler({
  readProfile: (id) => getUserById(id, 'name email onboardingStatus'),
  find: (profile) => organizationRuntime.findPmsSuggestions(profile),
  reportFailure: () => logger.error('[onboarding] Unable to find PMS suggestions'),
});
const createOnboardingCompany = createOnboardingCompanyHandler({
  tenantId: organizationRuntime.tenantId, founders: organizationRuntime.founders, readAdministrationAccess,
  bootstrap: bootstrapCompanyFounder, hasReceipt: hasCompanyFounderReceipt,
  reportFailure: () => logger.error('[onboarding] Unable to register company'),
});
const completeOnboarding = createOnboardingCompleteHandler({
  readProfile: (id) => getUserById(id, 'name contactPhone'),
  hasJoinRequest: async (id, companyId) => (await organizationRuntime.joinRequests.listForUser(organizationRuntime.tenantId(), id))
    .some((item) => item.companyId === companyId && (item.status === 'pending' || item.status === 'approved')),
  hasFounderReceipt: (id, companyId, operationId) => hasCompanyFounderReceipt({ tenantId: organizationRuntime.tenantId(), companyId, userId: id, operationId }),
  complete: async (id, mode) => {
    const updated = await updateUser(id, { onboardingStatus: 'complete', onboardingMode: mode, leafWorkspaceSetupStatus: 'complete' }, { onboardingStatus: 'required', agentTriggerDeletionStartedAt: { $exists: false } }, { preserveExpiresAt: true });
    if (updated) return true;
    const current = await getUserById(id, 'onboardingStatus onboardingMode agentTriggerDeletionStartedAt');
    return Boolean(current && !current.agentTriggerDeletionStartedAt && current.onboardingStatus === 'complete' && current.onboardingMode === mode);
  },
  reportFailure: () => logger.error('[onboarding] Unable to complete setup'),
});

router.use('/settings', settings);
router.get('/', readFailureTrace('/api/user', logger), requireJwtAuth, getUserController);
router.patch('/preferences', requireJwtAuth, configMiddleware, updateUserPreferences);
router.patch('/onboarding/profile', requireJwtAuth, saveOnboardingProfile);
router.get('/onboarding/pms-suggestions', requireJwtAuth, getOnboardingPmsSuggestions);
router.post('/onboarding/complete', requireJwtAuth, completeOnboarding);
router.get('/onboarding/companies', requireJwtAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const query = req.query.q;
  if (Object.keys(req.query).length !== 1 || typeof query !== 'string' || query.trim().length < 2 || query.trim().length > 200) {
    return res.status(400).json({ code: 'COMPANY_SEARCH_INVALID' });
  }
  try {
    return res.status(200).json({ companies: await organizationRuntime.searchCompanyNames(query.trim()) });
  } catch {
    logger.error('[onboarding] Unable to search companies');
    return res.status(503).json({ code: 'COMPANY_SEARCH_UNAVAILABLE' });
  }
});
router.post('/onboarding/company', requireJwtAuth, createOnboardingCompany);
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
