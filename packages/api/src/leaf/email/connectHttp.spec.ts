import express from 'express';
import request from 'supertest';
import { createPrivateEmailCredentialVault } from './credential';
import { createPrivateEmailConnectRouter } from './connectHttp';
import { createPrivateMailboxConnector } from './connect';

const actor = {
  tenantId: 'tenant-a',
  userId: 'owner-a',
  sessionId: 'session-a',
  surface: 'human' as const,
  projectId: null,
};
const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const id = '0123456789abcdef01234567';
const input = { emailAddress: 'owner@example.test', password: 'synthetic-password' };

function setup() {
  const verifyCredentials = jest.fn().mockResolvedValue({ ok: true, identity });
  const createMailbox = jest.fn().mockResolvedValue({ id });
  const connector = createPrivateMailboxConnector({
    vault: createPrivateEmailCredentialVault(Buffer.alloc(32, 7)),
    maxPasswordBytes: 128,
    isSessionValid: async () => true,
    canConnect: async () => true,
    verifyCredentials,
    newMailboxId: () => id,
    createMailbox,
  });
  const reportFailure = jest.fn();
  let authenticated = true;
  let csrfAllowed = true;
  const app = express();
  app.use(
    '/email/connect',
    createPrivateEmailConnectRouter({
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
      connect: connector,
      reportFailure,
      maxBodyBytes: 256,
    }),
  );
  return {
    app,
    verifyCredentials,
    createMailbox,
    reportFailure,
    unauthenticate: () => (authenticated = false),
    rejectCsrf: () => (csrfAllowed = false),
  };
}

it('returns only the new mailbox id after verified credential enrollment', async () => {
  const { app, createMailbox } = setup();
  const response = await request(app).post('/email/connect').send(input).expect(201);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({ id });
  expect(JSON.stringify(response.body)).not.toContain(input.password);
  expect(JSON.stringify(createMailbox.mock.calls)).not.toContain(input.password);
});

it('rejects unauthenticated access and caller-supplied owner identities', async () => {
  const { app, createMailbox, unauthenticate } = setup();
  await request(app)
    .post('/email/connect')
    .send({ ...input, userId: 'other' })
    .expect(400);
  unauthenticate();
  await request(app).post('/email/connect').send(input).expect(401);
  expect(createMailbox).not.toHaveBeenCalled();
});

it('requires the host CSRF check before processing credentials', async () => {
  const { app, createMailbox, verifyCredentials, rejectCsrf } = setup();
  rejectCsrf();
  await request(app).post('/email/connect').send(input).expect(403, { code: 'CSRF_REQUIRED' });
  expect(verifyCredentials).not.toHaveBeenCalled();
  expect(createMailbox).not.toHaveBeenCalled();
});

it('allows account setup without mailbox-content permission after authentication and CSRF checks', async () => {
  const { app, verifyCredentials, createMailbox } = setup();
  await request(app).post('/email/connect').send(input).expect(201);
  expect(verifyCredentials).toHaveBeenCalledTimes(1);
  expect(createMailbox).toHaveBeenCalledTimes(1);
});

it('returns a safe error when the provider rejects credentials', async () => {
  const { app, verifyCredentials, createMailbox } = setup();
  verifyCredentials.mockResolvedValue({ ok: false, code: 'EMAIL_CREDENTIAL_REJECTED' });
  const response = await request(app).post('/email/connect').send(input).expect(422);
  expect(response.body).toEqual({ code: 'EMAIL_CONNECT_VERIFICATION_FAILED' });
  expect(JSON.stringify(response.body)).not.toContain(input.password);
  expect(createMailbox).not.toHaveBeenCalled();
});

it('reports a provider outage as unavailable without exposing provider details', async () => {
  const { app, verifyCredentials, createMailbox, reportFailure } = setup();
  verifyCredentials.mockRejectedValue(new Error(`provider unavailable ${input.password}`));
  const response = await request(app).post('/email/connect').send(input).expect(503);
  expect(response.body).toEqual({ code: 'EMAIL_CONNECT_FAILED' });
  expect(reportFailure).toHaveBeenCalledWith({
    stage: 'mailbox_connection',
    code: 'EMAIL_CONNECT_FAILED',
  });
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain(input.emailAddress);
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain(input.password);
  expect(JSON.stringify(response.body)).not.toContain(input.password);
  expect(createMailbox).not.toHaveBeenCalled();
});

it('logs an allowlisted provider failure code without changing the public response', async () => {
  const { app, verifyCredentials, reportFailure } = setup();
  verifyCredentials.mockRejectedValue(new Error('EMAIL_LOGIN_RESPONSE_INVALID'));
  const response = await request(app).post('/email/connect').send(input).expect(503);
  expect(response.body).toEqual({ code: 'EMAIL_CONNECT_FAILED' });
  expect(reportFailure).toHaveBeenCalledWith({
    stage: 'mailbox_connection',
    code: 'EMAIL_LOGIN_RESPONSE_INVALID',
  });
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain(input.emailAddress);
  expect(JSON.stringify(reportFailure.mock.calls)).not.toContain(input.password);
});

it('does not disclose unexpected storage errors or credentials', async () => {
  const { app, createMailbox } = setup();
  createMailbox.mockRejectedValue(new Error(`storage failure ${input.password}`));
  const response = await request(app).post('/email/connect').send(input).expect(503);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({ code: 'EMAIL_CONNECT_FAILED' });
  expect(JSON.stringify(response.body)).not.toContain(input.password);
});

it('reports an unavailable address without disclosing the owner or credentials', async () => {
  const { app, createMailbox } = setup();
  createMailbox.mockRejectedValue({
    code: 'PRIVATE_MAILBOX_ADDRESS_CONFLICT',
    message: 'private owner',
  });
  const response = await request(app).post('/email/connect').send(input).expect(409);
  expect(response.body).toEqual({ code: 'EMAIL_ADDRESS_UNAVAILABLE' });
});

it('rejects malformed and oversized request bodies without processing credentials', async () => {
  const { app, createMailbox } = setup();
  await request(app)
    .post('/email/connect')
    .set('content-type', 'application/json')
    .send('{broken')
    .expect(400, { code: 'EMAIL_CONNECT_REQUEST_INVALID' });
  await request(app)
    .post('/email/connect')
    .send({ ...input, password: 'x'.repeat(512) })
    .expect(413, { code: 'EMAIL_CONNECT_REQUEST_TOO_LARGE' });
  expect(createMailbox).not.toHaveBeenCalled();
});
