const mongoose = require('mongoose');
const { createMethods, createUserRoleMergeRuntimeOperator } = require('@librechat/data-schemas');
const {
  matchModelName,
  findMatchingPattern,
  isDeploymentSkillId,
  createMessageBudgetReader,
  createUserRoleDirectoryReader,
  createPrivateEmailCredentialVerifier,
} = require('@librechat/api');
const getLogStores = require('~/cache/getLogStores');

const messageBudget = createMessageBudgetReader();
const userRoleDirectory = createUserRoleDirectoryReader({
  leafTenantId: process.env.LEAF_TENANT_ID,
});

const methods = createMethods(mongoose, {
  matchModelName,
  findMatchingPattern,
  isExternalSkillId: isDeploymentSkillId,
  getCache: getLogStores,
  getMCPAppMessageBudget: messageBudget.getBudget,
  getUserRoleDirectory: userRoleDirectory.getDirectory,
  verifyPrivateMailboxCredential: createPrivateEmailCredentialVerifier(
    process.env.LEAF_EMAIL_CREDENTIAL_KEY,
  ),
});

const seedDatabase = async () => {
  await methods.initializeRoles();
  await methods.seedDefaultRoles();
  await methods.ensureDefaultCategories();
  await methods.prepareAdministrationIndexes();
};

module.exports = {
  ...methods,
  createUserRoleMergeOperator: (recordDirectory, mode) =>
    createUserRoleMergeRuntimeOperator(
      mongoose,
      {
        recordDirectory,
        getUserRoleDirectory: userRoleDirectory.getDirectory,
        getCache: getLogStores,
        withRoleWritersFenced: methods.withSystemRoleWritersFenced,
      },
      mode,
    ),
  initializeMessageBudget: messageBudget.initialize,
  initializeUserRoleDirectory: userRoleDirectory.initialize,
  seedDatabase,
};
