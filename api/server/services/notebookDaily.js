const mongoose = require('mongoose');
const {
  createNotebookModels,
  createNotebookDailyOwnerMethods,
} = require('@librechat/data-schemas');
const { createNotebookDailyRuntime, generateDailyLog } = require('@librechat/api');
const db = require('~/models');

/** Composition only; owner projection, authority and scheduling behavior live in TypeScript. */
function startNotebookDailyLogScheduler(appConfig, authority) {
  return createNotebookDailyRuntime(appConfig?.notebook?.dailyLog, authority, {
    processPendingDailyLogRevocations: db.processPendingDailyLogRevocations,
    listOwners: createNotebookDailyOwnerMethods(mongoose).listNotebookDailyOwners,
    getRole: db.getRoleByName,
    generate: (input) => generateDailyLog(input, createNotebookModels(mongoose)),
  });
}

module.exports = { startNotebookDailyLogScheduler };
