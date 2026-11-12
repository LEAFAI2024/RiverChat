import { createHash } from 'node:crypto';
import { parsePrivateEmailSendContent } from './sendApproval';
import { createPrivateEmailSendProvider } from './sendHost';

const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const connection = {
  emailAddress: identity.username,
  authMode: 'password' as const,
  secret: 'synthetic',
  identity,
};
const content = parsePrivateEmailSendContent({
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: identity.username,
  envelopeRecipients: ['to@example.test'],
  from: identity.username,
  action: 'send',
  to: ['to@example.test'],
  cc: [],
  bcc: [],
  subject: 'Hello',
  text: 'Synthetic',
  attachments: [],
});
const reservation = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  operationId: '11111111-1111-4111-8111-111111111111',
  attemptId: '22222222-2222-4222-8222-222222222222',
  digest: 'b'.repeat(64),
};
const mime = Buffer.from(
  'From: owner@example.test\r\nTo: to@example.test\r\nSubject: Hello\r\n\r\nSynthetic\r\n',
);
const envelope = { from: identity.username, recipients: ['to@example.test'] };
function setup(actualIdentity = identity) {
  const issue = jest.fn().mockResolvedValue('g'.repeat(44));
  const submitted = jest.fn();
  const fetch = jest.fn(async (url: URL, init: RequestInit) => {
    const action = url.searchParams.get('_action');
    if (action === 'plugin.riverchat_identity')
      return new Response(JSON.stringify(actualIdentity), {
        headers: { 'content-type': 'application/json' },
      });
    if (action === 'plugin.riverchat_read_token')
      return new Response(JSON.stringify({ token: 'abcdefghijklmnop' }), {
        headers: { 'content-type': 'application/json' },
      });
    if (action === 'plugin.riverchat_send') {
      submitted(init);
      return new Response(
        '{"accepted":true,"sent":{"folder":"INBOX.Sent","uid":"64","uidValidity":"991"}}',
        { headers: { 'content-type': 'application/json' } },
      );
    }
    if (init.method === 'POST')
      return new Response(null, {
        status: 302,
        headers: {
          location: '/?_task=mail',
          'set-cookie': 'roundcube_sessauth=authenticated; Path=/; HttpOnly; Secure',
        },
      });
    return new Response(
      '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
      {
        headers: {
          'content-type': 'text/html',
          'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
        },
      },
    );
  });
  const send = createPrivateEmailSendProvider({
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    maxBodyBytes: 4096,
    maxCookieHeaderBytes: 8192,
    maxIdentityAttempts: 2,
    grant: { issue },
  });
  return { send, fetch, issue, submitted };
}
it('logs into the verified mailbox and binds the grant to actual MIME, cookie and envelope', async () => {
  const f = setup();
  const beforeDispatch = jest.fn().mockResolvedValue(undefined);
  await expect(
    f.send(connection, envelope, mime, { reservation, content, beforeDispatch }),
  ).resolves.toEqual({
    status: 'accepted',
    sentReference: { folder: 'INBOX.Sent', uid: '64', uidValidity: '991' },
  });
  expect(beforeDispatch).toHaveBeenCalledTimes(1);
  expect(f.submitted).toHaveBeenCalledTimes(1);
  const init = f.submitted.mock.calls[0][0] as RequestInit;
  const cookie = (init.headers as Record<string, string>).cookie;
  expect(f.issue).toHaveBeenCalledWith(reservation, {
    mimeHash: createHash('sha256').update(mime).digest('hex'),
    sessionHash: createHash('sha256').update(cookie).digest('hex'),
    envelopeHash: createHash('sha256')
      .update(JSON.stringify([envelope.from, envelope.recipients]))
      .digest('hex'),
  });
  expect(JSON.parse(String(init.body)).mime).toBe(mime.toString('base64'));
});
it('does not submit SMTP when the final authorization rejects', async () => {
  const f = setup();
  await expect(
    f.send(connection, envelope, mime, {
      reservation,
      content,
      beforeDispatch: async () => {
        throw new Error('revoked');
      },
    }),
  ).rejects.toThrow('revoked');
  expect(f.submitted).not.toHaveBeenCalled();
});
it('rejects another mailbox sender before login', async () => {
  const f = setup();
  await expect(
    f.send({ ...connection, emailAddress: 'other@example.test' }, envelope, mime, {
      reservation,
      content,
      beforeDispatch: async () => {},
    }),
  ).rejects.toThrow('EMAIL_SEND_ACCESS_DENIED');
  expect(f.fetch).not.toHaveBeenCalled();
});
