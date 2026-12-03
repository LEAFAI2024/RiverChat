const { MongoMemoryServer } = require('mongodb-memory-server');

/** Uses a named database on the operator-owned isolated RS, or the ordinary local test server. */
async function createIdentityTestMongoServer(name, options) {
  if (!process.env.IDENTITY_TEST_MONGO_URI) return MongoMemoryServer.create(options);
  if (
    process.env.IDENTITY_TEST_MONGO_URI !==
      'mongodb://127.0.0.1:27017/identity_fixture?replicaSet=rs0' ||
    process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-admin-fixture' ||
    !/^[a-z][a-z0-9-]+$/.test(name)
  ) {
    throw new Error('ISOLATED_IDENTITY_FIXTURE_REQUIRED');
  }
  return {
    getUri: () =>
      `mongodb://127.0.0.1:27017/identity_fixture_${name}_${process.pid}?replicaSet=rs0`,
    // The enclosing test operator owns this RS and stops it after all suites settle.
    stop: async () => {
      if (require('mongoose').connection.readyState !== 0)
        throw new Error('EXTERNAL_TEST_CLIENT_NOT_DISCONNECTED');
    },
  };
}
module.exports = { createIdentityTestMongoServer };
