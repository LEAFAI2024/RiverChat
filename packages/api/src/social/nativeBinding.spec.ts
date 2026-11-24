import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, runAsSystem } from '@librechat/data-schemas';
import { createNativeBindingAssessor, createNativeBindingVerifier } from './nativeBinding';

describe('request-scoped native binding verification', () => {
  const secret = 'synthetic-test-secret';
  const userId = 'a'.repeat(24);
  const sessionId = 'b'.repeat(24);
  const otherId = 'c'.repeat(24);
  const leafSessionId = 'synthetic-bridge';
  const leafSessionHash = createHash('sha256').update(leafSessionId).digest('hex');
  const makeToken = (id = sessionId, owner = userId) =>
    jwt.sign({ id: owner, sessionId: id }, secret, { expiresIn: 60 });
  const request = (token?: string) => ({ cookies: { refreshToken: token } });

  it('requires the signed exact refresh token, native session and matching bridge reference', async () => {
    const token = makeToken();
    const findSession = jest.fn(
      async (input: { userId: string; sessionId: string; refreshToken: string }) =>
        input.userId === userId && input.sessionId === sessionId && input.refreshToken === token
          ? { leafSessionHash }
          : null,
    );
    const verify = createNativeBindingVerifier({ getSecret: () => secret, findSession });
    expect(await verify(request(token), userId, leafSessionId)).toBe(true);
    expect(await verify(request(makeToken(otherId)), userId, leafSessionId)).toBe(false);
    expect(await verify(request(token), userId, 'other-bridge')).toBe(false);
    expect(await verify(request(token), otherId, leafSessionId)).toBe(false);
    expect(await verify(request(), userId, leafSessionId)).toBe(false);
  });

  it('rejects expired, altered, and revoked credentials without accepting another session', async () => {
    const token = makeToken();
    const findSession = jest.fn(async () => null);
    const verify = createNativeBindingVerifier({ getSecret: () => secret, findSession });
    const expired = jwt.sign({ id: userId, sessionId }, secret, { expiresIn: -1 });
    expect(await verify(request(expired), userId, leafSessionId)).toBe(false);
    expect(await verify(request(`${token}x`), userId, leafSessionId)).toBe(false);
    expect(findSession).not.toHaveBeenCalled();
    expect(await verify(request(token), userId, leafSessionId)).toBe(false);
    expect(findSession).toHaveBeenCalledTimes(1);
  });

  it('reports only fixed safe categories for native binding failures', async () => {
    const noSession = async () => null;
    const hashMismatch = async () => ({ leafSessionHash: 'different' });
    const cases = [
      {
        token: undefined,
        owner: userId,
        reason: 'NATIVE_REFRESH_COOKIE_MISSING',
        findSession: noSession,
      },
      {
        token: 'not-a-jwt',
        owner: userId,
        reason: 'NATIVE_REFRESH_TOKEN_INVALID',
        findSession: noSession,
      },
      {
        token: makeToken(),
        owner: otherId,
        reason: 'NATIVE_REFRESH_TOKEN_OWNER_MISMATCH',
        findSession: noSession,
      },
      {
        token: jwt.sign({ id: userId, sessionId: 'invalid' }, secret),
        owner: userId,
        reason: 'NATIVE_REFRESH_SESSION_ID_INVALID',
        findSession: noSession,
      },
      {
        token: makeToken(),
        owner: userId,
        reason: 'NATIVE_REFRESH_SESSION_NOT_FOUND',
        findSession: noSession,
      },
      {
        token: makeToken(),
        owner: userId,
        reason: 'NATIVE_LEAF_SESSION_BINDING_MISSING',
        findSession: async () => ({ leafSessionHash: undefined }),
      },
      {
        token: makeToken(),
        owner: userId,
        reason: 'NATIVE_LEAF_SESSION_HASH_MISMATCH',
        findSession: hashMismatch,
      },
    ] as const;

    for (const { token, owner, reason, findSession } of cases) {
      const assessor = createNativeBindingAssessor({ getSecret: () => secret, findSession });
      const result = await assessor(request(token), owner, leafSessionId);
      expect(result).toEqual({ valid: false, reason });
      if (token) expect(JSON.stringify(result)).not.toContain(token);
      expect(JSON.stringify(result)).not.toContain(owner);
    }
  });

  it('propagates authority outages and refuses missing configuration', async () => {
    const token = makeToken();
    const unavailable = createNativeBindingVerifier({
      getSecret: () => secret,
      findSession: async () => {
        throw new Error('database unavailable');
      },
    });
    await expect(unavailable(request(token), userId, leafSessionId)).rejects.toThrow(
      'database unavailable',
    );
    const missing = createNativeBindingVerifier({
      getSecret: () => undefined,
      findSession: async () => null,
    });
    await expect(missing(request(token), userId, leafSessionId)).rejects.toThrow(
      'NATIVE_REFRESH_SECRET_UNAVAILABLE',
    );
  });
});

describe('native binding against real session storage', () => {
  let server: MongoMemoryServer;
  let db: mongoose.Mongoose;
  const userId = new mongoose.Types.ObjectId().toString();
  const bridge = 'synthetic-bridge';
  const leafSessionHash = createHash('sha256').update(bridge).digest('hex');
  const secret = 'synthetic-test-secret';
  const priorSecret = process.env.JWT_REFRESH_SECRET;

  beforeAll(async () => {
    process.env.JWT_REFRESH_SECRET = secret;
    server = await MongoMemoryServer.create();
    db = new mongoose.Mongoose();
    createModels(db);
    await db.connect(server.getUri());
  });
  afterAll(async () => {
    await db.disconnect();
    await server.stop();
    if (priorSecret === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = priorSecret;
  });

  it('enforces exact refresh token and revocation even with another active device', async () => {
    const methods = createMethods(db);
    const first = await runAsSystem(() => methods.createSession(userId));
    const other = await runAsSystem(() => methods.createSession(userId));
    const firstId = String(first.session._id);
    expect(
      await runAsSystem(() =>
        methods.bindLeafNativeSession({ userId, sessionId: firstId, leafSessionHash }),
      ),
    ).toBe(true);
    const verify = createNativeBindingVerifier({
      getSecret: () => secret,
      findSession: (input) => runAsSystem(() => methods.findSession(input)),
    });
    const browser = (token: string) => ({ cookies: { refreshToken: token } });
    expect(await verify(browser(first.refreshToken), userId, bridge)).toBe(true);
    expect(await verify(browser(other.refreshToken), userId, bridge)).toBe(false);
    const original = await runAsSystem(() =>
      methods.findSession({ userId, sessionId: firstId }, { lean: false }),
    );
    expect(original).not.toBeNull();
    const reused = await runAsSystem(() =>
      methods.generateRefreshToken(original!, first.refreshToken),
    );
    expect(reused).toBe(first.refreshToken);
    expect(await verify(browser(reused), userId, bridge)).toBe(true);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const racingVerify = createNativeBindingVerifier({
      getSecret: () => secret,
      findSession: async (input) => {
        started();
        await gate;
        return runAsSystem(() => methods.findSession(input));
      },
    });
    const inFlight = racingVerify(browser(first.refreshToken), userId, bridge);
    await entered;
    await runAsSystem(() => methods.deleteSession({ sessionId: firstId }));
    release();
    expect(await inFlight).toBe(false);
    expect(await verify(browser(first.refreshToken), userId, bridge)).toBe(false);
    expect(await verify(browser(other.refreshToken), userId, bridge)).toBe(false);
  });
});
