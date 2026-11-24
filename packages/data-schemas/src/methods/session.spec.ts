import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createSessionModel } from '../models/session';
import { createSessionMethods } from './session';

let mongo: MongoMemoryServer;
const methods = createSessionMethods(mongoose);
const originalSecret = process.env.JWT_REFRESH_SECRET;
const testSecret = randomBytes(32).toString('hex');

beforeAll(async () => {
  process.env.JWT_REFRESH_SECRET = testSecret;
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  createSessionModel(mongoose);
}, 60000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
  if (originalSecret === undefined) delete process.env.JWT_REFRESH_SECRET;
  else process.env.JWT_REFRESH_SECRET = originalSecret;
}, 60000);

beforeEach(async () => {
  await mongoose.models.Session.deleteMany({});
});

async function activeSession() {
  const userId = new mongoose.Types.ObjectId().toString();
  const result = await methods.createSession(userId);
  const read = async () => {
    const session = await methods.findSession(
      { userId, refreshToken: result.refreshToken },
      { lean: false },
    );
    if (!session) throw new Error('Expected an active session');
    return session;
  };
  return { userId, refreshToken: result.refreshToken, read };
}

describe('native refresh concurrency', () => {
  it('keeps overlapping responses valid across signing seconds and reversed delivery order', async () => {
    const { userId, refreshToken, read } = await activeSession();
    const first = await read();
    const second = await read();
    const hash = first.refreshTokenHash;
    const expiration = first.expiration.getTime();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 1100);
    try {
      const firstResponse = await methods.generateRefreshToken(first, refreshToken);
      clock.mockReturnValue(now + 2200);
      const secondResponse = await methods.generateRefreshToken(second, refreshToken);
      expect(firstResponse).toBe(refreshToken);
      expect(secondResponse).toBe(refreshToken);
      for (const deliveredLast of [secondResponse, firstResponse]) {
        const current = await methods.findSession({ userId, refreshToken: deliveredLast });
        expect(current?.refreshTokenHash).toBe(hash);
        expect(current?.expiration.getTime()).toBe(expiration);
      }
      expect(await mongoose.models.Session.countDocuments({})).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('preserves an already-issued token including its original iat and exp', async () => {
    const { refreshToken, read } = await activeSession();
    const payload = jwt.decode(refreshToken);
    expect(await methods.generateRefreshToken(await read(), refreshToken)).toBe(refreshToken);
    expect(jwt.decode(refreshToken)).toEqual(payload);
    const session = await read();
    const verified = jwt.verify(refreshToken, testSecret);
    if (typeof verified === 'string' || verified.exp === undefined)
      throw new Error('Expected refresh expiry');
    expect(verified.exp).toBeLessThanOrEqual(Math.floor(session.expiration.getTime() / 1000));
    expect(verified.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it.each(['missing', 'arbitrary', 'different-session', 'expired', 'deleted'])(
    'fails closed for %s without saving or resurrecting a session',
    async (reason) => {
      const { refreshToken, read } = await activeSession();
      const stale = await read();
      let presented: string | undefined = refreshToken;
      if (reason === 'missing') presented = undefined;
      if (reason === 'arbitrary') presented = 'not-the-stored-token';
      if (reason === 'different-session') presented = (await activeSession()).refreshToken;
      if (reason === 'expired')
        await mongoose.models.Session.updateOne({ _id: stale._id }, { expiration: new Date(0) });
      if (reason === 'deleted') await methods.deleteSession({ refreshToken });
      const save = jest.spyOn(stale, 'save');
      await expect(methods.generateRefreshToken(stale, presented)).rejects.toThrow();
      expect(save).not.toHaveBeenCalled();
      if (reason === 'deleted')
        expect(await mongoose.models.Session.findById(stale._id)).toBeNull();
    },
  );

  it('does not accept a formerly valid token after its stored hash changes', async () => {
    const { refreshToken, read } = await activeSession();
    const stale = await read();
    await mongoose.models.Session.updateOne(
      { _id: stale._id },
      { refreshTokenHash: 'revoked-hash' },
    );
    await expect(methods.generateRefreshToken(stale, refreshToken)).rejects.toThrow();
    expect(await methods.findSession({ refreshToken })).toBeNull();
  });
});

describe('updateExpiration', () => {
  it('preserves the not-found result for a missing session id', async () => {
    const missingId = new mongoose.Types.ObjectId().toString();

    await expect(methods.updateExpiration(missingId)).rejects.toMatchObject({
      name: 'SessionError',
      code: 'SESSION_NOT_FOUND',
    });
  });

  it('reports a database read failure as an update failure, not as absence', async () => {
    const failure = new Error('database unavailable');
    const findById = jest.spyOn(mongoose.models.Session, 'findById').mockRejectedValue(failure);

    try {
      await expect(
        methods.updateExpiration(new mongoose.Types.ObjectId().toString()),
      ).rejects.toMatchObject({
        name: 'SessionError',
        code: 'UPDATE_EXPIRATION_FAILED',
      });
    } finally {
      findById.mockRestore();
    }
  });
});

describe('createSession LEAF binding', () => {
  it('persists an explicitly provided binding atomically with the new native session', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const leafSessionHash = 'a'.repeat(64);
    const result = await methods.createSession(userId, { leafSessionHash });
    const stored = await methods.findSession({ userId, refreshToken: result.refreshToken });

    expect(stored?.leafSessionHash).toBe(leafSessionHash);
  });

  it('leaves ordinary native sessions unbound and rejects malformed binding hashes', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const ordinary = await methods.createSession(userId);

    expect(ordinary.session.leafSessionHash).toBeUndefined();
    await expect(
      methods.createSession(userId, { leafSessionHash: 'not-a-hash' }),
    ).rejects.toMatchObject({
      code: 'INVALID_SESSION_BINDING',
    });
    expect(await mongoose.models.Session.countDocuments({ user: userId })).toBe(1);
  });

  it('allows only one concurrent native session to claim the same LEAF session hash', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const leafSessionHash = 'b'.repeat(64);
    const results = await Promise.allSettled([
      methods.createSession(userId, { leafSessionHash }),
      methods.createSession(userId, { leafSessionHash }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { code: 'LEAF_SESSION_BINDING_CONFLICT' },
    });
    expect(JSON.stringify(rejected)).not.toContain(leafSessionHash);
    expect(await mongoose.models.Session.countDocuments({ leafSessionHash })).toBe(1);
  });
});
