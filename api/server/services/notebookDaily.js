const mongoose = require('mongoose');
const { createModels, SYSTEM_TENANT_ID } = require('@librechat/data-schemas');
const { notebookDailyLogScheduleSchema } = require('librechat-data-provider');
const {
  createNotebookDailyRunDay,
  generateDailyLog,
  startNotebookDailyScheduler,
} = require('@librechat/api');
const db = require('~/models');

/** Database and process wiring for the package-level daily journal service. */
function startNotebookDailyLogScheduler(appConfig) {
  const config = appConfig?.notebook?.dailyLog;
  const parsedConfig = notebookDailyLogScheduleSchema.parse(config ?? {});
  if (!parsedConfig.enabled) {
    return startNotebookDailyScheduler({
      config: parsedConfig,
      runDay: async () => {
        throw new Error('NOTEBOOK_DAILY_SCHEDULER_DISABLED');
      },
    });
  }

  const models = createModels(mongoose);
  const dependencies = {
    listOwners: async (afterId, limit) => {
      const now = new Date();
      const users = await db.findUsers(
        {
          agentTriggerDeletionStartedAt: { $exists: false },
          role: { $type: 'string', $ne: '' },
          tenantId: { $ne: SYSTEM_TENANT_ID },
          ...(afterId ? { _id: { $gt: afterId } } : {}),
          $or: [
            { expiresAt: { $exists: false } },
            { expiresAt: null },
            { expiresAt: { $gt: now } },
          ],
        },
        '_id role tenantId',
        { limit, sort: { _id: 1 } },
      );
      return users.map((user) => ({
        id: user._id.toString(),
        role: user.role ?? '',
        ...(typeof user.tenantId === 'string' ? { tenantId: user.tenantId } : {}),
      }));
    },
    getRole: (roleName) => db.getRoleByName(roleName),
    generate: (input) => generateDailyLog(input, models),
  };
  const runDay = createNotebookDailyRunDay(parsedConfig, dependencies);
  return startNotebookDailyScheduler({ config: parsedConfig, runDay });
}

module.exports = { startNotebookDailyLogScheduler };
