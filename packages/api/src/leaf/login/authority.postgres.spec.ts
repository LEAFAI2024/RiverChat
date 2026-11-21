import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { LeafLoginAuthority } from './authority';
import { createLeafAuthorityApp } from './authority-http';
import { HttpLeafLoginAuthorityClient } from './authority-client';
import { LeafLoginClient } from './client';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const databaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = databaseURL ? describe : describe.skip;

integration('AWS login authority with real PostgreSQL and deterministic HTTP LEAF', () => {
  const pool = new Pool({ connectionString: databaseURL, max: 4 });
  const email = 'authority@example.invalid';
  const keys = { aws: 'a'.repeat(40), local: 'b'.repeat(40), ordinary: 'c'.repeat(40) };
  const profile = {
    id_user: '981',
    user_email: email,
    user_name: 'Authority',
    user_fullname: 'Authority Test',
  };
  let token = '';
  let logins = 0;
  let reads = 0;
  let outage = false;
  let deny = false;
  let dropResponse = false;
  let replaceAfterLeaseLoss = false;
  let beforeReply: (() => Promise<void>) | undefined;
  let upstream: Server;
  let service: Server;
  let base: string;
  let authority: LeafLoginAuthority;
  let aws: HttpLeafLoginAuthorityClient;
  let local: HttpLeafLoginAuthorityClient;
  function client(key: string) {
    return new HttpLeafLoginAuthorityClient({ baseUrl: base, serviceKey: key });
  }
  function login(target = aws, previousProof?: string, requestId = randomUUID()) {
    return target.authenticate(email, 'fixture-password', { requestId, previousProof });
  }
  beforeAll(async () => {
    const leaf = express();
    leaf.use(express.urlencoded({ extended: false }));
    leaf.post('/api/user/login', async (req, res) => {
      if (outage) {
        res.status(503).json({});
        return;
      }
      if (req.body.user_email !== email || req.body.user_password !== 'fixture-password') {
        res.json({ status_code: 0 });
        return;
      }
      logins++;
      token = 'fixture-token-' + logins;
      const issued = token;
      if (beforeReply) {
        const run = beforeReply;
        beforeReply = undefined;
        await run();
      }
      if (dropResponse) {
        dropResponse = false;
        res.destroy();
        return;
      }
      if (replaceAfterLeaseLoss) {
        replaceAfterLeaseLoss = false;
        beforeReply = undefined;
        await pool.query(`SELECT pg_terminate_backend(a.pid) FROM pg_stat_activity a
          WHERE a.datname=current_database() AND EXISTS(SELECT 1 FROM pg_locks l
          WHERE l.pid=a.pid AND l.locktype='advisory' AND l.granted)`);
        await login(local);
      }
      res.json({ status_code: 1, ...profile, session_token: issued });
    });
    leaf.post('/api/user/:action', (req, res) => {
      reads++;
      if (outage) {
        res.status(503).json({});
        return;
      }
      if (deny || req.body.session_token !== token) {
        res.json({ status_code: 0 });
        return;
      }
      res.json(
        req.params.action === 'view'
          ? { status_code: 1, ...profile, user_role_codes: [] }
          : { status_code: 1, group: [{ id_group: '99', group_name: 'Fixture' }] },
      );
    });
    upstream = await new Promise<Server>((resolve) => {
      const server = leaf.listen(0, '127.0.0.1', () => resolve(server));
    });
    const upstreamAddress = upstream.address();
    if (!upstreamAddress || typeof upstreamAddress === 'string')
      throw new Error('fixture address missing');
    authority = new LeafLoginAuthority({
      pool,
      encryptionKey: randomBytes(32),
      sessionTtlMs: 3600000,
      loginClient: new LeafLoginClient({
        baseUrl: `http://127.0.0.1:${upstreamAddress.port}/api/`,
        getAppSecret: () => 'fixture',
      }),
    });
    await authority.bootstrap();
    const app = createLeafAuthorityApp({
      authority,
      ready: Promise.resolve(),
      deployments: Object.entries(keys).map(([id, key]) => ({
        id,
        key,
        administrative: id !== 'ordinary',
      })),
    });
    service = await new Promise<Server>((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
    const address = service.address();
    if (!address || typeof address === 'string') throw new Error('service address missing');
    base = `http://127.0.0.1:${address.port}/`;
    aws = client(keys.aws);
    local = client(keys.local);
  });
  beforeEach(async () => {
    await pool.query(
      'TRUNCATE leaf_login_authority.requests, leaf_login_authority.sessions, leaf_login_authority.accounts, leaf_login_authority.audit, leaf_login_authority.policy',
    );
    await pool.query(
      'INSERT INTO leaf_login_authority.policy(singleton,max_devices) VALUES(true,3)',
    );
    token = '';
    logins = 0;
    reads = 0;
    outage = false;
    deny = false;
    dropResponse = false;
    replaceAfterLeaseLoss = false;
    beforeReply = undefined;
  });
  afterAll(async () => {
    await Promise.all([
      new Promise<void>((resolve, reject) =>
        service.close((error) => (error ? reject(error) : resolve())),
      ),
      new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      ),
    ]);
    await pool.end();
  });
  it('counts all deployments together, rejects fourth before rotating token, and refreshes old devices with the newest token', async () => {
    const first = await login(aws),
      second = await login(local),
      third = await login(aws);
    await expect(login(local)).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED' });
    expect(logins).toBe(3);
    for (const [target, proof] of [
      [aws, first.proof],
      [local, second.proof],
      [aws, third.proof],
    ] as const) {
      await expect(target.verify(proof)).resolves.toMatchObject({
        leafUserId: '981',
        memberships: [{ groupId: '99' }],
      });
    }
    await expect(local.check(first.proof)).rejects.toMatchObject({ code: 'AUTH_REAUTH_REQUIRED' });
    expect(JSON.stringify(await aws.listSessions('981'))).not.toContain('proof');
  });
  it('renews same-device proof without another slot and replays one request without another upstream call', async () => {
    const first = await login(),
      requestId = randomUUID();
    const renewed = await login(aws, first.proof, requestId);
    expect(renewed.proof).toBe(first.proof);
    expect(await login(aws, first.proof, requestId)).toEqual(renewed);
    expect(logins).toBe(2);
    expect((await aws.listSessions('981')).sessions).toHaveLength(1);
    await expect(
      aws.authenticate(email, 'different', { requestId, previousProof: first.proof }),
    ).rejects.toMatchObject({ code: 'INVALID_AUTHORITY_REQUEST' });
    await aws.logout(first.proof);
    await expect(login(aws, first.proof, requestId)).rejects.toMatchObject({
      code: 'AUTH_REAUTH_REQUIRED',
    });
  });
  it('keeps native check independent from upstream outage and token denial', async () => {
    const first = await login();
    const before = reads;
    outage = true;
    await expect(aws.check(first.proof)).resolves.toMatchObject({ leafUserId: '981' });
    expect(reads).toBe(before);
    await expect(aws.verify(first.proof)).rejects.toMatchObject({
      code: 'LOGIN_HTTP_FAILED',
    });
    await expect(aws.check(first.proof)).resolves.toMatchObject({ leafUserId: '981' });
    outage = false;
    deny = true;
    await expect(aws.verify(first.proof)).rejects.toMatchObject({
      code: expect.stringMatching(/^LEAF_(PROFILE|GROUP)_REFRESH_DENIED$/),
    });
    await expect(aws.check(first.proof)).resolves.toMatchObject({ leafUserId: '981' });
  });
  it('authorizes deployment keys, admin policy and exact device revocation', async () => {
    await expect(client('z'.repeat(40)).getPolicy()).rejects.toMatchObject({
      code: 'AUTHORITY_FORBIDDEN',
    });
    await expect(client(keys.ordinary).setPolicy(5)).rejects.toMatchObject({
      code: 'AUTHORITY_FORBIDDEN',
    });
    expect(await aws.getPolicy()).toEqual({ maxDevices: 3 });
    expect(await aws.setPolicy(2)).toEqual({ maxDevices: 2 });
    expect(await local.getPolicy()).toEqual({ maxDevices: 2 });
    await expect(aws.setPolicy(0)).rejects.toMatchObject({ code: 'INVALID_AUTHORITY_REQUEST' });
    const first = await login(),
      second = await login(local);
    await expect(login()).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED' });
    const devices = (await aws.listSessions('981')).sessions;
    await aws.revoke('981', devices.find((value) => value.deploymentId === 'aws')!.id);
    await expect(aws.check(first.proof)).rejects.toMatchObject({ code: 'AUTH_REAUTH_REQUIRED' });
    await expect(local.check(second.proof)).resolves.toMatchObject({ leafUserId: '981' });
    await expect(login()).resolves.toHaveProperty('proof');
    await request(service)
      .post('/v1/policy/set')
      .set('Authorization', 'Bearer ' + keys.aws)
      .send({ maxDevices: 4, deploymentId: 'forged' })
      .expect(400);
  });
  it('serializes six simultaneous admissions with a four-connection pool', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) => login(index % 2 ? local : aws)),
    );
    expect(results.filter((value) => value.status === 'fulfilled')).toHaveLength(3);
    expect(
      results
        .filter((value) => value.status === 'rejected')
        .map((value) => (value as PromiseRejectedResult).reason.code),
    ).toEqual(['DEVICE_LIMIT_REACHED', 'DEVICE_LIMIT_REACHED', 'DEVICE_LIMIT_REACHED']);
    expect(logins).toBe(3);
  });
  it('imports only verified existing devices, grandfathers them, and stores credentials encrypted', async () => {
    const first = await login();
    await aws.setPolicy(1);
    const input = {
      existingLeafToken: token,
      expectedLeafUserId: '981',
      sessionHash: 'd'.repeat(64),
    };
    const migrated = await local.migrate(input);
    expect(await local.migrate(input)).toEqual(migrated);
    expect((await aws.listSessions('981')).sessions).toHaveLength(2);
    await expect(login()).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED' });
    await expect(
      local.migrate({ ...input, existingLeafToken: 'wrong', sessionHash: 'e'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'AUTH_REAUTH_REQUIRED' });
    await expect(
      local.migrate({ ...input, expectedLeafUserId: '982', sessionHash: 'f'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'LOGIN_IDENTITY_MISMATCH' });
    const persisted = await pool.query('SELECT protected_token FROM leaf_login_authority.accounts');
    expect(persisted.rows[0].protected_token).not.toContain(token);
    expect(JSON.stringify(await aws.listSessions('981'))).not.toContain(token);
    await expect(aws.check(first.proof)).resolves.toHaveProperty('leafUserId', '981');
  });
  it('does not report success after upstream response loss, preserves proof, and restores by explicit reauthentication', async () => {
    const first = await login();
    dropResponse = true;
    await expect(login(local)).rejects.toMatchObject({ code: 'LOGIN_TRANSPORT_FAILED' });
    await expect(aws.check(first.proof)).resolves.toHaveProperty('leafUserId', '981');
    await expect(aws.verify(first.proof)).rejects.toMatchObject({
      code: expect.stringMatching(/^LEAF_(PROFILE|GROUP)_REFRESH_DENIED$/),
    });
    await login(local);
    await expect(aws.verify(first.proof)).resolves.toHaveProperty('leafUserId', '981');
  });
  it('preserves the rotated token when downstream session insertion fails', async () => {
    const first = await login();
    await pool.query(`CREATE FUNCTION leaf_login_authority.test_reject_session() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic insert failure'; END $$;
      CREATE TRIGGER test_reject_session BEFORE INSERT ON leaf_login_authority.sessions
      FOR EACH ROW EXECUTE FUNCTION leaf_login_authority.test_reject_session()`);
    try {
      await expect(login(local)).rejects.toMatchObject({ code: 'AUTHORITY_UNAVAILABLE' });
      expect(logins).toBe(2);
      await expect(aws.verify(first.proof)).resolves.toHaveProperty('leafUserId', '981');
      expect((await aws.listSessions('981')).sessions).toHaveLength(1);
    } finally {
      await pool.query(
        'DROP TRIGGER test_reject_session ON leaf_login_authority.sessions; DROP FUNCTION leaf_login_authority.test_reject_session()',
      );
    }
  });
  it('cannot overwrite a newer token after its PostgreSQL lease is terminated', async () => {
    const first = await login();
    replaceAfterLeaseLoss = true;
    await expect(login(local)).rejects.toMatchObject({ code: 'AUTHORITY_UNAVAILABLE' });
    expect(logins).toBe(3);
    await expect(aws.verify(first.proof)).resolves.toHaveProperty('leafUserId', '981');
  });
  it('replays verified migration after token rotation without accepting changed subject or credentials', async () => {
    await login();
    const original = {
      existingLeafToken: token,
      expectedLeafUserId: '981',
      sessionHash: '1'.repeat(64),
    };
    const imported = await local.migrate(original);
    await login();
    expect(await local.migrate(original)).toEqual(imported);
    await expect(local.migrate({ ...original, existingLeafToken: 'other' })).rejects.toMatchObject({
      code: 'AUTH_REAUTH_REQUIRED',
    });
    await expect(local.migrate({ ...original, expectedLeafUserId: '982' })).rejects.toMatchObject({
      code: 'AUTH_REAUTH_REQUIRED',
    });
  });
  it('keeps existing devices when policy decreases and applies the committed cap to subsequent admissions', async () => {
    const first = await login(),
      second = await login(local);
    await aws.setPolicy(1);
    await expect(login()).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED' });
    expect(logins).toBe(2);
    await expect(aws.check(first.proof)).resolves.toHaveProperty('leafUserId', '981');
    await expect(local.check(second.proof)).resolves.toHaveProperty('leafUserId', '981');
    await authority.bootstrap();
    expect(await aws.getPolicy()).toEqual({ maxDevices: 1 });
  });
  it('rechecks the committed policy after upstream authentication and before admitting a new device', async () => {
    const first = await login();
    let release!: () => void, started!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    beforeReply = async () => {
      started();
      await wait;
    };
    const pending = login(local);
    const outcome = pending.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await entered;
    await aws.setPolicy(1);
    release();
    expect(await outcome).toMatchObject({ error: { code: 'DEVICE_LIMIT_REACHED' } });
    expect((await aws.listSessions('981')).sessions).toHaveLength(1);
    await expect(aws.verify(first.proof)).resolves.toHaveProperty('leafUserId', '981');
  });
  it('enforces cap after an unknown changed email resolves to an existing subject and preserves its rotated token', async () => {
    const first = await login();
    await aws.setPolicy(1);
    await pool.query(
      'UPDATE leaf_login_authority.accounts SET normalized_email=$1 WHERE leaf_user_id=$2',
      ['previous@example.invalid', '981'],
    );
    await expect(login(local)).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED' });
    expect(logins).toBe(2);
    expect((await aws.listSessions('981')).sessions).toHaveLength(1);
    await expect(aws.verify(first.proof)).resolves.toHaveProperty('leafUserId', '981');
  });
  it('fails visibly when the central policy row is missing and preserves admitted devices', async () => {
    const first = await login();
    await pool.query('DELETE FROM leaf_login_authority.policy');
    await expect(aws.getPolicy()).rejects.toMatchObject({ code: 'AUTHORITY_UNAVAILABLE' });
    await expect(login(local)).rejects.toMatchObject({ code: 'AUTHORITY_UNAVAILABLE' });
    expect(logins).toBe(1);
    await expect(aws.check(first.proof)).resolves.toHaveProperty('leafUserId', '981');
    await authority.bootstrap();
    expect(await aws.getPolicy()).toEqual({ maxDevices: 3 });
  });
});
