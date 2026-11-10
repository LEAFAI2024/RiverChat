import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createSessionMethods } from './session';
import sessionSchema from '~/schema/session';

describe('native session binding for LEAF', () => {
  let server: MongoMemoryServer;
  let db: mongoose.Mongoose;
  const owner = new mongoose.Types.ObjectId().toString();
  const other = new mongoose.Types.ObjectId().toString();
  const hash = 'a'.repeat(64);
  const secondHash = 'b'.repeat(64);
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    db = new mongoose.Mongoose();
    db.set('autoIndex', false);
    db.model('Session', sessionSchema);
    await db.connect(server.getUri());
  });
  beforeEach(async () => {
    await db.models.Session.deleteMany({});
  });
  afterAll(async () => {
    await db.disconnect();
    await server.stop();
  });
  async function makeSession(user = owner, expiration = new Date(Date.now() + 60_000)) {
    const doc = await db.models.Session.create({
      user,
      expiration,
      refreshTokenHash: new mongoose.Types.ObjectId().toString(),
    });
    return doc._id.toString();
  }

  it('fails binding when existing hashes conflict without breaking the ordinary index path', async () => {
    const first = await makeSession();
    const second = await makeSession();
    await db.models.Session.updateMany(
      { _id: { $in: [first, second] } },
      { $set: { leafSessionHash: hash } },
    );
    const methods = createSessionMethods(db);
    await expect(
      methods.bindLeafNativeSession({ userId: owner, sessionId: first, leafSessionHash: hash }),
    ).rejects.toThrow();
    await expect(methods.ensureSessionIndexes()).resolves.toBeUndefined();
  });

  it('does not add the binding index to the ordinary login index path', async () => {
    const methods = createSessionMethods(db);
    await methods.ensureSessionIndexes();
    const before = await db.models.Session.collection.indexes();
    expect(before.some((index) => index.key.leafSessionHash === 1)).toBe(false);
    const id = await makeSession();
    expect(
      await methods.bindLeafNativeSession({ userId: owner, sessionId: id, leafSessionHash: hash }),
    ).toBe(true);
    const after = await db.models.Session.collection.indexes();
    expect(after).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { leafSessionHash: 1 }, unique: true }),
      ]),
    );
  });

  it('binds only the exact active owner and preserves the binding through refresh-token changes', async () => {
    const id = await makeSession();
    const methods = createSessionMethods(db);
    expect(
      await methods.bindLeafNativeSession({ userId: other, sessionId: id, leafSessionHash: hash }),
    ).toBe(false);
    expect(
      await methods.bindLeafNativeSession({ userId: owner, sessionId: id, leafSessionHash: hash }),
    ).toBe(true);
    expect(
      await methods.bindLeafNativeSession({ userId: owner, sessionId: id, leafSessionHash: hash }),
    ).toBe(true);
    expect(
      await methods.bindLeafNativeSession({
        userId: owner,
        sessionId: id,
        leafSessionHash: secondHash,
      }),
    ).toBe(false);
    await db.models.Session.updateOne({ _id: id }, { $set: { refreshTokenHash: 'rotated' } });
    expect(await methods.hasBoundLeafNativeSession({ userId: owner, leafSessionHash: hash })).toBe(
      true,
    );
    expect(await methods.hasBoundLeafNativeSession({ userId: other, leafSessionHash: hash })).toBe(
      false,
    );
  });

  it('prevents concurrent binding of one LEAF session to two native sessions', async () => {
    const first = await makeSession();
    const second = await makeSession();
    const methods = createSessionMethods(db);
    const results = await Promise.all(
      [first, second].map((sessionId) =>
        methods.bindLeafNativeSession({ userId: owner, sessionId, leafSessionHash: hash }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.models.Session.countDocuments({ leafSessionHash: hash })).toBe(1);
  });

  it('prevents concurrent binding of two LEAF sessions to the same native session', async () => {
    const sessionId = await makeSession();
    const methods = createSessionMethods(db);
    const results = await Promise.all(
      [hash, secondHash].map((leafSessionHash) =>
        methods.bindLeafNativeSession({ userId: owner, sessionId, leafSessionHash }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('does not borrow another active session after logout or expiration', async () => {
    const id = await makeSession();
    await makeSession();
    const methods = createSessionMethods(db);
    await methods.bindLeafNativeSession({ userId: owner, sessionId: id, leafSessionHash: hash });
    await db.models.Session.deleteOne({ _id: id });
    expect(await methods.hasBoundLeafNativeSession({ userId: owner, leafSessionHash: hash })).toBe(
      false,
    );
    const expiresLater = await makeSession();
    expect(
      await methods.bindLeafNativeSession({
        userId: owner,
        sessionId: expiresLater,
        leafSessionHash: hash,
      }),
    ).toBe(true);
    await db.models.Session.updateOne(
      { _id: expiresLater },
      { $set: { expiration: new Date(Date.now() - 10_000) } },
    );
    expect(await methods.hasBoundLeafNativeSession({ userId: owner, leafSessionHash: hash })).toBe(
      false,
    );
    const expired = await makeSession(owner, new Date(Date.now() - 10_000));
    expect(
      await methods.bindLeafNativeSession({
        userId: owner,
        sessionId: expired,
        leafSessionHash: secondHash,
      }),
    ).toBe(false);
  });

  it('propagates database outages and rejects malformed identities', async () => {
    const methods = createSessionMethods(db);
    await expect(
      methods.hasBoundLeafNativeSession({ userId: owner, leafSessionHash: 'invalid' }),
    ).rejects.toMatchObject({ code: 'INVALID_SESSION_BINDING' });
    db.set('bufferCommands', false);
    await db.disconnect();
    await expect(
      methods.hasBoundLeafNativeSession({ userId: owner, leafSessionHash: hash }),
    ).rejects.toThrow();
    await db.connect(server.getUri());
    db.set('bufferCommands', true);
  });
});
