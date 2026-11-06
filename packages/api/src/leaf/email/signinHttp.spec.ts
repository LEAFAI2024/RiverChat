import express from 'express';
import request from 'supertest';
import { createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailSignInRedeemRouter, createPrivateEmailSignInRouter } from './signinHttp';

const actor: PrivateEmailActor = {
  tenantId: 'tenant-a',
  userId: 'owner-a',
  sessionId: 'session-a',
  surface: 'human',
  projectId: null,
};
const mailboxId = '0123456789abcdef01234567';
const ticket = `${mailboxId}.${'a'.repeat(43)}`;
const bridgeKey = Buffer.alloc(32, 9);
const redeemPath = '/api/auth/leaf/email/private/session-tickets/redeem';
const statusPath = `${redeemPath}/bridge-status`;

function deriveKey(purpose: 'hmac' | 'encryption', key = bridgeKey) {
  return Buffer.from(hkdfSync('sha256', key, '', `leaf-email-roundcube-bridge-v1/${purpose}`, 32));
}

function signedHeaders(value: string, key = bridgeKey) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const message = `POST\n${redeemPath}\n${timestamp}\n${value}`;
  return {
    'X-Roundcube-Bridge-Timestamp': timestamp,
    'X-Roundcube-Bridge-Signature': createHmac('sha256', deriveKey('hmac', key))
      .update(message)
      .digest('hex'),
  };
}

function signedStatusHeaders(challenge: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const message = `GET\n${statusPath}\n${timestamp}\n${challenge}`;
  return {
    'X-Roundcube-Bridge-Timestamp': timestamp,
    'X-Roundcube-Bridge-Signature': createHmac('sha256', deriveKey('hmac'))
      .update(message)
      .digest('hex'),
  };
}

function setup(checkReadOnlyScope?: (scope: string, mailboxId?: string) => Promise<boolean>) {
  let authenticated = true;
  let csrfAllowed = true;
  let sessionValid = true;
  let canRead = true;
  let redeemed = false;
  const issueTicket = jest.fn().mockResolvedValue({ ticket });
  const redeemTicket = jest.fn(async () => {
    if (redeemed) return null;
    redeemed = true;
    return {
      emailAddress: 'owner@example.test',
      username: 'owner@example.test',
      password: 'sensitive-test-value',
      storageHost: 'mail.example.test',
      storagePort: 993,
      storageSecurity: 'ssl' as const,
    };
  });
  const app = express();
  app.use(
    '/email/private/session-tickets/redeem',
    createPrivateEmailSignInRedeemRouter({
      bridgeKey,
      redeemTicket,
      checkReadOnlyScope,
      maxBodyBytes: 256,
    }),
  );
  app.use(
    '/email/private/session-tickets',
    createPrivateEmailSignInRouter({
      requireAuth: (_req, res, next) => {
        if (!authenticated) {
          res.status(401).json({ code: 'AUTH_REQUIRED' });
          return;
        }
        next();
      },
      requireCsrf: (_req, res, next) => {
        if (!csrfAllowed) {
          res.status(403).json({ code: 'CSRF_REQUIRED' });
          return;
        }
        next();
      },
      resolveActor: async () => actor,
      isSessionValid: async () => sessionValid,
      canReadEmail: async () => canRead,
      issueTicket,
      redeemTicket,
      maxBodyBytes: 256,
    }),
  );
  return {
    app,
    issueTicket,
    redeemTicket,
    unauthenticate: () => (authenticated = false),
    rejectCsrf: () => (csrfAllowed = false),
    invalidateSession: () => (sessionValid = false),
    denyRead: () => (canRead = false),
  };
}

it('requires a live authenticated RiverChat session, CSRF and mailbox read permission to mint', async () => {
  const test = setup();
  test.unauthenticate();
  await request(test.app).post('/email/private/session-tickets').send({ mailboxId }).expect(401);
  expect(test.issueTicket).not.toHaveBeenCalled();

  const csrf = setup();
  csrf.rejectCsrf();
  await request(csrf.app).post('/email/private/session-tickets').send({ mailboxId }).expect(403);
  expect(csrf.issueTicket).not.toHaveBeenCalled();

  const denied = setup();
  denied.denyRead();
  await request(denied.app).post('/email/private/session-tickets').send({ mailboxId }).expect(403);
  expect(denied.issueTicket).not.toHaveBeenCalled();

  const expired = setup();
  expired.invalidateSession();
  await request(expired.app).post('/email/private/session-tickets').send({ mailboxId }).expect(403);
  expect(expired.issueTicket).not.toHaveBeenCalled();

  const allowed = setup();
  const response = await request(allowed.app)
    .post('/email/private/session-tickets')
    .send({ mailboxId })
    .expect(201);
  expect(response.body).toEqual({ ticket, expiresInSeconds: 60 });
  expect(response.headers['cache-control']).toContain('no-store');
});

it('requires a Roundcube server signature and returns only an encrypted single-use credential', async () => {
  const test = setup();
  await request(test.app)
    .post('/email/private/session-tickets/redeem')
    .send({ ticket })
    .expect(403);
  expect(test.redeemTicket).not.toHaveBeenCalled();

  await request(test.app)
    .post('/email/private/session-tickets/redeem')
    .set(signedHeaders(ticket, Buffer.alloc(32, 8)))
    .send({ ticket })
    .expect(403);
  expect(test.redeemTicket).not.toHaveBeenCalled();

  const headers = signedHeaders(ticket);
  const response = await request(test.app)
    .post('/email/private/session-tickets/redeem')
    .set(headers)
    .send({ ticket })
    .expect(200);
  expect(response.body).toMatchObject({ version: 1 });
  expect(JSON.stringify(response.body)).not.toContain('sensitive-test-value');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey('encryption'),
    Buffer.from(response.body.iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(response.body.tag, 'base64url'));
  const credential = JSON.parse(
    Buffer.concat([
      decipher.update(Buffer.from(response.body.ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8'),
  );
  expect(credential).toMatchObject({
    emailAddress: 'owner@example.test',
    username: 'owner@example.test',
    password: 'sensitive-test-value',
  });
  expect(response.headers['cache-control']).toContain('no-store');
  await request(test.app)
    .post('/email/private/session-tickets/redeem')
    .set(headers)
    .send({ ticket })
    .expect(401);
  expect(test.redeemTicket).toHaveBeenCalledTimes(2);
});

it('verifies the Roundcube callback and signs the readiness challenge', async () => {
  const test = setup();
  const challenge = 'b'.repeat(43);
  await request(test.app)
    .get('/email/private/session-tickets/redeem/bridge-status')
    .query({ challenge })
    .expect(403);
  const response = await request(test.app)
    .get('/email/private/session-tickets/redeem/bridge-status')
    .query({ challenge })
    .set(signedStatusHeaders(challenge))
    .expect(200);
  expect(response.body).toEqual({
    ready: true,
    version: 1,
    challenge,
    signature: createHmac('sha256', deriveKey('hmac'))
      .update(`GET\n${statusPath}\n${challenge}\nready`)
      .digest('hex'),
  });
});

it('rejects malformed requests before issuing or redeeming', async () => {
  const test = setup();
  await request(test.app)
    .post('/email/private/session-tickets')
    .send({ mailboxId: '../' })
    .expect(400);
  await request(test.app)
    .post('/email/private/session-tickets/redeem')
    .set(signedHeaders('malformed'))
    .send({ ticket: 'malformed' })
    .expect(400);
  expect(test.issueTicket).not.toHaveBeenCalled();
  expect(test.redeemTicket).not.toHaveBeenCalled();
});

it('revalidates the read-only grant before exchanging a ticket and on each session check', async () => {
  const checkReadOnlyScope = jest.fn().mockResolvedValue(false);
  const test = setup(checkReadOnlyScope);
  const scope = 'scope.' + 'b'.repeat(43);
  const scopedTicket = ticket + '.' + scope;
  const redeem = '/email/private/session-tickets/redeem';
  await request(test.app)
    .post(redeem)
    .set(signedHeaders(scopedTicket))
    .send({ ticket: scopedTicket })
    .expect(403);
  expect(test.redeemTicket).not.toHaveBeenCalled();
  expect(checkReadOnlyScope).toHaveBeenLastCalledWith(scope, mailboxId);

  checkReadOnlyScope.mockResolvedValueOnce(true);
  const result = await request(test.app)
    .post(redeem)
    .set(signedHeaders(scopedTicket))
    .send({ ticket: scopedTicket })
    .expect(200);
  const cipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey('encryption'),
    Buffer.from(result.body.iv, 'base64url'),
  );
  cipher.setAuthTag(Buffer.from(result.body.tag, 'base64url'));
  const payload = Buffer.concat([
    cipher.update(Buffer.from(result.body.ciphertext, 'base64url')),
    cipher.final(),
  ]);
  expect(JSON.parse(payload.toString('utf8')).readOnlyScope).toBe(scope);

  checkReadOnlyScope.mockResolvedValueOnce(true);
  await request(test.app)
    .post(redeem + '/read-only-session')
    .send({ scope })
    .expect(204);
  await request(test.app)
    .post(redeem + '/read-only-session')
    .send({ scope })
    .expect(403);
});
