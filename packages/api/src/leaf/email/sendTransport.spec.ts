import type { PrivateEmailSendReservation } from '@librechat/data-schemas';
import { createRoundcubeEmailSendTransport } from './sendTransport';

const cookie = 'roundcube_sess=synthetic';
const reservation = {
  tenantId: 'tenant',
  userId: 'user',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  operationId: '11111111-1111-4111-8111-111111111111',
  attemptId: '22222222-2222-4222-8222-222222222222',
  digest: 'a'.repeat(64),
};
const content = {
  tenantId: 'tenant',
  userId: 'user',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['to@example.test'],
  action: 'send' as const,
  from: 'owner@example.test',
  to: ['to@example.test'],
  cc: [],
  bcc: [],
  subject: 'Synthetic',
  text: 'No real mail is sent by these tests.',
  attachments: [],
};
const mime = Buffer.from('From: owner@example.test\r\nTo: to@example.test\r\n\r\nSynthetic body');
const json = (value: unknown, status = 200, headers = new Headers()) => {
  const responseHeaders = new Headers({ 'content-type': 'application/json' });
  headers.forEach((value, key) => responseHeaders.set(key, value));
  return new Response(JSON.stringify(value), {
    status,
    headers: responseHeaders,
  });
};

function fixture(
  options: {
    sendResponse?: Response;
    tokenResponse?: Response;
    verifyIdentityFailure?: boolean;
  } = {},
) {
  const currentCookies = [cookie];
  const session = {
    cookieHeader: () => currentCookies.join('; '),
    updateCookies: (values: string[]) => {
      currentCookies.splice(0, currentCookies.length, ...values);
    },
    verifyIdentity: jest.fn(async () => {
      if (options.verifyIdentityFailure) throw new Error('identity verification failed');
    }),
  };
  const fetch = jest
    .fn<Promise<Response>, [URL, RequestInit]>()
    .mockResolvedValueOnce(options.tokenResponse ?? json({ token: 'abcdefghijklmnop' }))
    .mockResolvedValueOnce(options.sendResponse ?? json({ accepted: true }));
  const issueGrant = jest.fn<
    Promise<string>,
    [
      {
        mime: Buffer;
        cookie: string;
        reservation: Readonly<PrivateEmailSendReservation>;
        envelope: { from: string; recipients: readonly string[] };
      },
    ]
  >(async () => 'g'.repeat(44));
  const beforeDispatch = jest.fn(async () => undefined);
  const transport = createRoundcubeEmailSendTransport({
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    maxCookieHeaderBytes: 8192,
    issueGrant,
  });
  const dispatch = { reservation, content, beforeDispatch };
  return { transport, session, fetch, issueGrant, beforeDispatch, dispatch };
}

describe('Roundcube private email send transport', () => {
  it.each([
    [
      { folder: 'Sent', uid: '42', uidValidity: '12' },
      { status: 'accepted', sent: { folder: 'Sent', uid: '42', uidValidity: '12' } },
    ],
    [{ folder: 'Sent', uid: '42', uidValidity: '0' }, 'accepted'],
  ])('keeps SMTP acceptance independent of Sent identity: %j', async (sent, expected) => {
    const f = fixture({ sendResponse: json({ accepted: true, sent }) });
    await expect(
      f.transport(
        f.session,
        { from: 'owner@example.test', recipients: ['to@example.test'] },
        mime,
        f.dispatch,
      ),
    ).resolves.toEqual(expected);
    expect(f.beforeDispatch).toHaveBeenCalledTimes(1);
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });
  it('issues a session-bound grant, runs the dispatch gate once, and accepts one send receipt', async () => {
    const f = fixture();
    await expect(
      f.transport(
        f.session,
        { from: 'owner@example.test', recipients: ['to@example.test'] },
        mime,
        f.dispatch,
      ),
    ).resolves.toBe('accepted');

    expect(f.beforeDispatch).toHaveBeenCalledTimes(1);
    expect(f.issueGrant).toHaveBeenCalledWith({
      mime,
      cookie,
      reservation,
      envelope: { from: 'owner@example.test', recipients: ['to@example.test'] },
    });
    expect(f.fetch).toHaveBeenCalledTimes(2);
    const sendCall = f.fetch.mock.calls[1];
    if (!sendCall) throw new Error('Expected one Roundcube send request');
    const [url, init] = sendCall;
    expect(url.searchParams.get('_action')).toBe('plugin.riverchat_send');
    expect(init.headers).toMatchObject({
      'x-riverchat-send-grant': 'g'.repeat(44),
      'x-riverchat-sent-receipt': '1',
    });
    expect(JSON.parse(String(init.body))).toMatchObject({
      mime: mime.toString('base64'),
      operationId: reservation.operationId,
      from: 'owner@example.test',
      recipients: ['to@example.test'],
    });
  });

  it('verifies identity after Roundcube rotates the session cookie', async () => {
    const rotated = new Headers();
    rotated.append('set-cookie', 'roundcube_sess=rotated; Path=/; HttpOnly');
    const f = fixture({ tokenResponse: json({ token: 'abcdefghijklmnop' }, 200, rotated) });
    await f.transport(
      f.session,
      { from: 'owner@example.test', recipients: ['to@example.test'] },
      mime,
      f.dispatch,
    );
    expect(f.session.verifyIdentity).toHaveBeenCalledTimes(1);
    expect(f.issueGrant.mock.calls[0][0].cookie).toContain('roundcube_sess=rotated');
  });

  it('does not dispatch if the grant is malformed or pre-dispatch authorization fails', async () => {
    const f = fixture();
    f.issueGrant.mockResolvedValueOnce('not-a-grant');
    await expect(
      f.transport(
        f.session,
        { from: 'owner@example.test', recipients: ['to@example.test'] },
        mime,
        f.dispatch,
      ),
    ).rejects.toThrow('EMAIL_SEND_GRANT_UNAVAILABLE');
    expect(f.beforeDispatch).not.toHaveBeenCalled();
    expect(f.fetch).toHaveBeenCalledTimes(1);

    const denied = fixture();
    denied.beforeDispatch.mockRejectedValueOnce(new Error('denied'));
    await expect(
      denied.transport(
        denied.session,
        { from: 'owner@example.test', recipients: ['to@example.test'] },
        mime,
        denied.dispatch,
      ),
    ).rejects.toThrow('denied');
    expect(denied.fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects mismatched envelopes before network or grant issuance', async () => {
    const f = fixture();
    await expect(
      f.transport(
        f.session,
        { from: 'other@example.test', recipients: ['to@example.test'] },
        mime,
        f.dispatch,
      ),
    ).rejects.toThrow('EMAIL_SEND_INVALID');
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.issueGrant).not.toHaveBeenCalled();
  });

  it('treats missing or malformed SMTP receipts as uncertain and never retries', async () => {
    for (const sendResponse of [json({ accepted: false }), json({ accepted: true }, 502)]) {
      const f = fixture({ sendResponse });
      await expect(
        f.transport(
          f.session,
          { from: 'owner@example.test', recipients: ['to@example.test'] },
          mime,
          f.dispatch,
        ),
      ).rejects.toThrow('EMAIL_SEND_OUTCOME_UNCERTAIN');
      expect(f.fetch).toHaveBeenCalledTimes(2);
      expect(f.beforeDispatch).toHaveBeenCalledTimes(1);
    }
  });

  it('treats any failure after the SMTP POST starts as uncertain and never retries', async () => {
    const networkFailure = fixture();
    networkFailure.fetch
      .mockReset()
      .mockResolvedValueOnce(json({ token: 'abcdefghijklmnop' }))
      .mockRejectedValueOnce(new Error('connection reset after request'));
    await expect(
      networkFailure.transport(
        networkFailure.session,
        { from: 'owner@example.test', recipients: ['to@example.test'] },
        mime,
        networkFailure.dispatch,
      ),
    ).rejects.toThrow('EMAIL_SEND_OUTCOME_UNCERTAIN');
    expect(networkFailure.fetch).toHaveBeenCalledTimes(2);
    expect(networkFailure.beforeDispatch).toHaveBeenCalledTimes(1);

    const rotated = new Headers();
    rotated.append('set-cookie', 'roundcube_sess=rotated; Path=/; HttpOnly');
    const identityFailure = fixture({
      sendResponse: json({ accepted: true }, 200, rotated),
      verifyIdentityFailure: true,
    });
    await expect(
      identityFailure.transport(
        identityFailure.session,
        { from: 'owner@example.test', recipients: ['to@example.test'] },
        mime,
        identityFailure.dispatch,
      ),
    ).rejects.toThrow('EMAIL_SEND_OUTCOME_UNCERTAIN');
    expect(identityFailure.fetch).toHaveBeenCalledTimes(2);
  });

  it('rejects cookie limits larger than the Roundcube endpoint limit', () => {
    expect(() =>
      createRoundcubeEmailSendTransport({
        baseUrl: 'https://roundcube.example.test/',
        fetch: jest.fn(),
        maxCookieHeaderBytes: 16 * 1024 + 1,
        issueGrant: jest.fn(),
      }),
    ).toThrow('EMAIL_SEND_CONFIGURATION_INVALID');
  });
});
