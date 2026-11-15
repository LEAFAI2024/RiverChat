import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { createPrivateDraftReadAuthority } from '../../../api/src/leaf/email/draftReadAuthority';
import { createPrivateDraftReadGrantStore } from './privateDraftReadGrant';
import { tenantStorage } from '~/config/tenantContext';

const actor = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'session',
  projectId: 'project',
  conversationId: 'chat',
  surface: 'ai' as const,
};
const identity = {
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  folder: 'Drafts',
  uid: 7,
  uidValidity: 13,
};
const path = '/api/auth/leaf/email/private/drafts/read/redeem';
const bridgeKey = Buffer.alloc(32, 9);
function headers(raw: string) {
  const time = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(
    hkdfSync('sha256', bridgeKey, '', 'leaf-email-draft-read-bridge-v1/hmac', 32),
  );
  const hash = createHash('sha256').update(raw).digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-Roundcube-Bridge-Timestamp': time,
    'X-Roundcube-Bridge-Signature': createHmac('sha256', key)
      .update(`POST\n${path}\n${time}\n${hash}`)
      .digest('hex'),
  };
}

describe('draft read bridge and durable grant', () => {
  let server: MongoMemoryServer;
  let current = { ...actor };
  let allowed = true;
  let authCount = 0;
  let revokeAt = 0;
  let app: express.Express;
  let authority: ReturnType<typeof createPrivateDraftReadAuthority>;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });
  beforeEach(async () => {
    if (!mongoose.connection.db) throw new Error('database unavailable');
    await mongoose.connection.db.collection('private_email_draft_read_grants').deleteMany({});
    current = { ...actor };
    allowed = true;
    authCount = 0;
    revokeAt = 0;
    authority = createPrivateDraftReadAuthority({
      grantKey: Buffer.alloc(32, 7),
      bridgeKey,
      lifetimeMs: 10_000,
      store: createPrivateDraftReadGrantStore(mongoose.connection),
      runAsOwner: (owner, fn) => tenantStorage.run(owner, fn),
      authorizeCurrent: async (candidate, source) => {
        authCount += 1;
        if (authCount === revokeAt) allowed = false;
        return (
          allowed &&
          candidate.tenantId === current.tenantId &&
          candidate.userId === current.userId &&
          candidate.sessionId === current.sessionId &&
          candidate.projectId === current.projectId &&
          source.mailboxId === identity.mailboxId &&
          source.mailboxRevision === identity.mailboxRevision
        );
      },
    });
    app = express();
    app.use(path, authority.bridge);
  });
  async function issue() {
    const grant = await authority.issue(actor, { cookie: 'session=owner', identity });
    return JSON.stringify({
      grant,
      sessionHash: createHash('sha256').update('session=owner').digest('hex'),
      identity,
    });
  }
  it('only accepts one of two concurrent signed redemptions', async () => {
    const raw = await issue();
    const responses = await Promise.all([
      request(app).post(path).set(headers(raw)).send(raw),
      request(app).post(path).set(headers(raw)).send(raw),
    ]);
    expect(responses.map((value) => value.status).sort()).toEqual([204, 403]);
  });
  it.each(['tenantId', 'userId', 'sessionId', 'projectId'] as const)(
    'rejects a changed current %s',
    async (field) => {
      const raw = await issue();
      current = { ...current, [field]: 'other' };
      expect((await request(app).post(path).set(headers(raw)).send(raw)).status).toBe(403);
    },
  );
  it('rejects revoked access and altered draft identity', async () => {
    const raw = await issue();
    const changed = JSON.stringify({
      ...JSON.parse(raw),
      identity: { ...identity, uidValidity: 14 },
    });
    expect((await request(app).post(path).set(headers(changed)).send(changed)).status).toBe(403);
    allowed = false;
    expect((await request(app).post(path).set(headers(raw)).send(raw)).status).toBe(403);
  });
  it('rejects and deletes a proof if authorization is revoked after arming', async () => {
    revokeAt = 2;
    await expect(issue()).rejects.toThrow('EMAIL_DRAFT_READ_DENIED');
    const count = await mongoose.connection
      .db!.collection('private_email_draft_read_grants')
      .countDocuments();
    expect(count).toBe(0);
  });
  it('does not return success if access is revoked during atomic consumption', async () => {
    const raw = await issue();
    revokeAt = 4;
    expect((await request(app).post(path).set(headers(raw)).send(raw)).status).toBe(403);
    allowed = true;
    revokeAt = 0;
    expect((await request(app).post(path).set(headers(raw)).send(raw)).status).toBe(403);
  });
  it('rejects a proof expired according to the database clock', async () => {
    const raw = await issue();
    await mongoose.connection
      .db!.collection('private_email_draft_read_grants')
      .updateMany({}, { $set: { expiresAt: new Date(0) } });
    expect((await request(app).post(path).set(headers(raw)).send(raw)).status).toBe(403);
  });
});
