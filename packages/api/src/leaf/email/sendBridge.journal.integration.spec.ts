import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { createHmac, hkdfSync } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateEmailSendJournal, tenantStorage } from '@librechat/data-schemas';
import { createPrivateEmailSendGrantService } from './sendGrant';
import { createPrivateEmailSendBridge } from './sendBridge';

const path = '/api/auth/leaf/email/private/send/redeem';
const owner = { tenantId: 'synthetic-tenant', userId: 'synthetic-owner' };
const reservation = {
  ...owner,
  sessionId: 'a'.repeat(64),
  projectId: 'synthetic-project',
  conversationId: 'synthetic-conversation',
  mailboxId: 'synthetic-mailbox',
  mailboxRevision: 1,
  operationId: '11111111-1111-4111-8111-111111111111',
  attemptId: '22222222-2222-4222-8222-222222222222',
  digest: 'b'.repeat(64),
};
const hashes = {
  mimeHash: 'c'.repeat(64),
  sessionHash: 'd'.repeat(64),
  envelopeHash: 'e'.repeat(64),
};
const bridgeKey = Buffer.alloc(32, 9);
const ownerContext = <T>(fn: () => Promise<T>) => tenantStorage.run(owner, fn);

function signedHeaders(body: {
  grant: string;
  mimeHash: string;
  sessionHash: string;
  operationId: string;
  envelopeHash: string;
}) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(hkdfSync('sha256', bridgeKey, '', 'leaf-email-send-bridge-v1/hmac', 32));
  const signature = createHmac('sha256', key)
    .update(
      `POST\n${path}\n${timestamp}\n${body.grant}\n${body.mimeHash}\n${body.sessionHash}\n${body.operationId}\n${body.envelopeHash}`,
    )
    .digest('hex');
  return {
    'X-Roundcube-Bridge-Timestamp': timestamp,
    'X-Roundcube-Bridge-Signature': signature,
  };
}

describe('private email send bridge with durable grant journal', () => {
  let mongo: MongoMemoryServer;
  let journal: ReturnType<typeof createPrivateEmailSendJournal>;
  let currentOwnerAuthorized = true;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    journal = createPrivateEmailSendJournal(mongoose.connection);
  });

  beforeEach(async () => {
    currentOwnerAuthorized = true;
    const db = mongoose.connection.db;
    if (!db) throw new Error('Test database unavailable');
    await db.collection('private_email_send_journal').deleteMany({});
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('rejects another current identity, consumes once in Mongo, and refuses replay', async () => {
    const grant = createPrivateEmailSendGrantService({
      key: bridgeKey,
      lifetimeMs: 60_000,
      runAsOwner: (_reservation, fn) => ownerContext(fn),
      authorizeCurrent: async (candidate) =>
        currentOwnerAuthorized &&
        candidate.tenantId === owner.tenantId &&
        candidate.userId === owner.userId,
      arm: (candidate, entry) => ownerContext(() => journal.armGrant(candidate, entry)),
      consume: (candidate, entry) => ownerContext(() => journal.consumeGrant(candidate, entry)),
    });
    let token = '';
    await ownerContext(async () => {
      await journal.reserve(reservation);
      token = await grant.issue(reservation, hashes);
      await journal.markDispatch(reservation);
    });

    const app = express();
    app.use(
      path,
      createPrivateEmailSendBridge({
        bridgeKey,
        maxBodyBytes: 4096,
        consume: grant.consumeHashes,
      }),
    );
    const body = {
      grant: token,
      ...hashes,
      operationId: reservation.operationId,
    };

    currentOwnerAuthorized = false;
    await request(app).post(path).set(signedHeaders(body)).send(body).expect(403);
    currentOwnerAuthorized = true;
    await request(app).post(path).set(signedHeaders(body)).send(body).expect(204);
    await request(app).post(path).set(signedHeaders(body)).send(body).expect(403);

    await ownerContext(async () => {
      await expect(
        journal.consumeGrant(reservation, {
          ...hashes,
          ticketHash: 'f'.repeat(64),
          expiresAt: new Date(Date.now() + 60_000),
        }),
      ).resolves.toBe(false);
      await expect(journal.lookup(reservation)).resolves.toEqual({ status: 'pending' });
    });
  });
});
