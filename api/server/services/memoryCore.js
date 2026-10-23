const { createTencentMemoryHost } = require('@librechat/api');
const { extractEnvVariable } = require('librechat-data-provider');
const db = require('~/models');

module.exports = createTencentMemoryHost({
  repository: db,
  getUserById: db.getUserById,
  getRoleByName: db.getRoleByName,
  resolveSecret: extractEnvVariable,
  fetch,
});
