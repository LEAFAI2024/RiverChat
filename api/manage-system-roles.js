require('module-alias/register');
require('dotenv').config();
const mongoose = require('mongoose');
const { createModels, runAsSystem, runUserRoleMergeCli } = require('@librechat/data-schemas');
const { waitForKeyvRedisClient, keyvRedisClient, ioredisClient } = require('@librechat/api');

createModels(mongoose);
const db = require('./models');
// Initializes the same immutable base-config reader used by normal API startup.
require('./server/services/Config/app');

runUserRoleMergeCli(process.argv.slice(2), {
  connect: async () => {
    await waitForKeyvRedisClient();
    await require('./db/connect').connectDb();
  },
  disconnect: async () => {
    await mongoose.disconnect();
  },
  runAsSystem,
  createOperator: db.createUserRoleMergeOperator,
  write: console.log,
  writeError: console.error,
})
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    console.error('Role operation failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    if (keyvRedisClient?.isOpen) await keyvRedisClient.disconnect();
    ioredisClient?.disconnect();
  });
