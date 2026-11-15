const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

jest.mock('~/cache/getLogStores', () => {
  const { Keyv } = jest.requireActual('keyv');
  const { ViolationTypes } = jest.requireActual('librechat-data-provider');
  const original = jest.requireActual('~/cache/getLogStores');
  const stores = new Map();
  return (type) => {
    if (type === ViolationTypes.BAN) return original(type);
    if (!stores.has(type))
      stores.set(type, new Keyv({ store: new Map(), namespace: `social:${type}` }));
    return stores.get(type);
  };
});
jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  deleteAllUserSessions: jest.fn().mockResolvedValue(true),
}));
process.env.BAN_INTERVAL = '20';
delete process.env.USE_REDIS;
const { canReceiveSocialForUser } = require('@librechat/api');
const checkBan = require('~/server/middleware/checkBan');
const logViolation = require('~/cache/logViolation');

describe('social background ban guard', () => {
  let server;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('allows when ban enforcement is disabled and blocks the same user when enabled', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    process.env.BAN_VIOLATIONS = 'true';
    const req = { user: { id: userId }, headers: {}, _isAgentTrigger: true };
    await logViolation(
      req,
      { status: () => ({ json: () => {} }), clearCookie: () => {} },
      ViolationTypes.CONCURRENT,
      { type: ViolationTypes.CONCURRENT },
      20,
    );
    expect(await canReceiveSocialForUser(checkBan, userId)).toBe(false);
    process.env.BAN_VIOLATIONS = 'false';
    expect(await canReceiveSocialForUser(checkBan, userId)).toBe(true);
  });
  it('fails closed on a ban dependency error', async () => {
    await expect(
      canReceiveSocialForUser(
        (_req, _res, next) => next(new Error('store unavailable')),
        new mongoose.Types.ObjectId().toString(),
      ),
    ).rejects.toThrow('store unavailable');
  });
});
