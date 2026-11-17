const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const {
  createModels,
  tenantStorage,
  createUserErasurePrincipalReader,
} = require('@librechat/data-schemas');
const {
  createUserErasureScopeResolver,
  createLeafNativeNamespaceAuthority,
} = require('@librechat/api');
const { createSocialNativeMessageReader } = require('./socialTrigger');

let mongo;
let models;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  models = createModels(mongoose);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

it('resolves a real local owner and reads only the matching native Mongo scope', async () => {
  const id = new mongoose.Types.ObjectId();
  await models.User.collection.insertOne({ _id: id, provider: 'local', createdAt: new Date() });
  await models.Message.collection.insertMany([
    { user: id.toString(), messageId: 'absent' },
    { user: id.toString(), messageId: 'scoped', tenantId: 'native-a' },
    { user: id.toString(), messageId: 'other', tenantId: 'native-b' },
  ]);
  const readPrincipal = createUserErasurePrincipalReader(mongoose);
  const authority = createLeafNativeNamespaceAuthority({
    businessTenantId: 'business-a',
    loadConfig: async () => ({}),
    readAuthority: async () => {
      throw new Error('unexpected authority file');
    },
  });
  const resolveScope = createUserErasureScopeResolver({
    readPrincipal,
    namespaceAuthority: authority,
  });
  const read = createSocialNativeMessageReader({
    readPrincipal,
    resolveScope,
    runScoped: (scope, fn) => tenantStorage.run(scope, async () => fn()),
    getMessage: ({ user, messageId }) => models.Message.findOne({ user, messageId }).lean(),
  });
  const identity = { userId: id.toString(), tenantId: 'business-a' };
  expect((await read({ user: identity.userId, messageId: 'absent', identity }))?.messageId).toBe(
    'absent',
  );
  await expect(read({ user: identity.userId, messageId: 'scoped', identity })).resolves.toBeNull();
  await expect(read({ user: identity.userId, messageId: 'other', identity })).resolves.toBeNull();
  await expect(resolveScope(identity.userId, 'wrong-tenant')).rejects.toThrow(
    'USER_ERASURE_IDENTITY_CHANGED',
  );
});
