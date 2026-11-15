import express from 'express';
import request from 'supertest';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import type { PrivateEmailActor } from './private';
import { createPrivateDraftReadScopedGrantService } from './draftReadScopedGrant';
import { createPrivateDraftReadGrantService } from './draftReadGrant';
import { createPrivateDraftReadBridge } from './draftReadBridge';

const path = '/api/auth/leaf/email/private/drafts/read/redeem';
const key = Buffer.alloc(32, 9);
const body = JSON.stringify({
  grant: 'a'.repeat(43),
  sessionHash: 'b'.repeat(64),
  identity: { mailboxId: 'm', mailboxRevision: 1, folder: 'Drafts', uid: 7, uidValidity: 13 },
});
function headers(raw = body, timestamp = String(Math.floor(Date.now() / 1000))) {
  const derived = Buffer.from(
    hkdfSync('sha256', key, '', 'leaf-email-draft-read-bridge-v1/hmac', 32),
  );
  const digest = createHash('sha256').update(raw).digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-Roundcube-Bridge-Timestamp': timestamp,
    'X-Roundcube-Bridge-Signature': createHmac('sha256', derived)
      .update(`POST\n${path}\n${timestamp}\n${digest}`)
      .digest('hex'),
  };
}
function setup() {
  const consume = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const app = express();
  app.use(path, createPrivateDraftReadBridge({ bridgeKey: key, maxBodyBytes: 16384, consume }));
  return { app, consume };
}
it('requires a signed exact body and delegates replay prevention', async () => {
  const { app, consume } = setup();
  await request(app).post(path).set('Content-Type', 'application/json').send(body).expect(403);
  await request(app).post(path).set(headers()).send(body.replace('Drafts', 'INBOX')).expect(403);
  await request(app).post(path).set(headers()).send(body).expect(204);
  await request(app).post(path).set(headers()).send(body).expect(403);
  expect(consume).toHaveBeenCalledTimes(2);
  expect(consume).toHaveBeenCalledWith(JSON.parse(body));
});
it('rejects expired signatures and unexpected data before consumption', async () => {
  const { app, consume } = setup();
  await request(app).post(path).set(headers(body, '1000000000')).send(body).expect(403);
  const extra = JSON.stringify({ ...JSON.parse(body), actor: 'other' });
  await request(app).post(path).set(headers(extra)).send(extra).expect(403);
  expect(consume).not.toHaveBeenCalled();
});
it('redacts operational failures and sets no-store', async () => {
  const { app, consume } = setup();
  consume.mockReset().mockRejectedValueOnce(new Error('sensitive'));
  const res = await request(app).post(path).set(headers()).send(body).expect(503);
  expect(res.body).toEqual({ code: 'EMAIL_DRAFT_READ_BRIDGE_UNAVAILABLE' });
  expect(res.headers['cache-control']).toContain('no-store');
});

it('requires a body limit large enough for the bounded grant and identity', () => {
  expect(() =>
    createPrivateDraftReadBridge({ bridgeKey: key, maxBodyBytes: 4096, consume: async () => true }),
  ).toThrow('EMAIL_DRAFT_READ_BRIDGE_CONFIGURATION_INVALID');
});

it('accepts a signed long grant with PHP-style escaped Unicode folder bytes', async () => {
  const { app, consume } = setup();
  const folder = '\\u754c'.repeat(341) + 'x';
  const raw =
    '{"grant":"' +
    'a'.repeat(6144) +
    '","sessionHash":"' +
    'b'.repeat(64) +
    '","identity":{"mailboxId":"m","mailboxRevision":1,"folder":"' +
    folder +
    '","uid":7,"uidValidity":13}}';
  expect(Buffer.byteLength(JSON.parse(raw).identity.folder, 'utf8')).toBe(1024);
  await request(app).post(path).set(headers(raw)).send(raw).expect(204);
  expect(consume).toHaveBeenCalledTimes(1);
});

it('matches the Roundcube PHP fixed signature vector', () => {
  expect(headers(body, '1794010000')['X-Roundcube-Bridge-Signature']).toBe(
    '5d5ca2ea8bc1fdff049217003ef568329ed173892d3343d2fe1efe208692b008',
  );
});

it('connects an authenticated bridge to the one-use grant contract', async () => {
  let stored: { ticketHash: string; sessionHash: string; identity: unknown } | undefined;
  const grants = createPrivateDraftReadGrantService({
    lifetimeMs: 1000,
    authorizeAndArm: async (_actor, proof) => {
      stored = proof;
      return true;
    },
    authorizeAndConsume: async (proof) => {
      if (
        !stored ||
        JSON.stringify(proof) !==
          JSON.stringify({
            ticketHash: stored.ticketHash,
            sessionHash: stored.sessionHash,
            identity: stored.identity,
          })
      )
        return false;
      stored = undefined;
      return true;
    },
  });
  const identity = {
    mailboxId: 'm',
    mailboxRevision: 1,
    folder: 'Drafts',
    uid: 7,
    uidValidity: 13,
  };
  const grant = await grants.issue(
    { tenantId: 't', userId: 'u', sessionId: 's', projectId: 'p', surface: 'ai' },
    { cookie: 'cookie=owner', identity },
  );
  const raw = JSON.stringify({
    grant,
    sessionHash: createHash('sha256').update('cookie=owner').digest('hex'),
    identity,
  });
  const app = express();
  app.use(
    path,
    createPrivateDraftReadBridge({
      bridgeKey: key,
      maxBodyBytes: 16384,
      consume: ({ grant: ticket, sessionHash, identity: source }) =>
        grants.consumeHashes(ticket, { sessionHash, identity: source }),
    }),
  );
  await request(app).post(path).set(headers(raw)).send(raw).expect(204);
  await request(app).post(path).set(headers(raw)).send(raw).expect(403);
  expect(stored).toBeUndefined();
});

it('redeems encrypted original actor scope only through the signed bridge', async () => {
  let armed = '';
  const actor = {
    tenantId: 'tenant',
    userId: 'owner',
    sessionId: 'session',
    projectId: 'project',
    conversationId: 'chat',
    surface: 'ai' as const,
  };
  const authorizeAndConsume = jest.fn(
    async (_scope: PrivateEmailActor, proof: { ticketHash: string }) => {
      if (proof.ticketHash !== armed) return false;
      armed = '';
      return true;
    },
  );
  const grants = createPrivateDraftReadScopedGrantService({
    key: Buffer.alloc(32, 7),
    lifetimeMs: 1000,
    authorizeAndArm: async (_scope, proof) => {
      armed = proof.ticketHash;
      return true;
    },
    authorizeAndConsume,
  });
  const identity = {
    mailboxId: 'm',
    mailboxRevision: 1,
    folder: 'Drafts',
    uid: 7,
    uidValidity: 13,
  };
  const grant = await grants.issue(actor, { cookie: 'cookie=owner', identity });
  const raw = JSON.stringify({
    grant,
    sessionHash: createHash('sha256').update('cookie=owner').digest('hex'),
    identity,
  });
  const app = express();
  app.use(
    path,
    createPrivateDraftReadBridge({
      bridgeKey: key,
      maxBodyBytes: 16384,
      consume: ({ grant: ticket, sessionHash, identity: source }) =>
        grants.consumeHashes(ticket, { sessionHash, identity: source }),
    }),
  );
  await request(app).post(path).send(raw).set('Content-Type', 'application/json').expect(403);
  expect(authorizeAndConsume).not.toHaveBeenCalled();
  await request(app).post(path).set(headers(raw)).send(raw).expect(204);
  expect(authorizeAndConsume.mock.calls[0][0]).toEqual(actor);
  await request(app).post(path).set(headers(raw)).send(raw).expect(403);
});
