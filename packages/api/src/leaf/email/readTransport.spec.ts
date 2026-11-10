import type { PrivateEmailToolInput } from './input';
import { createRoundcubeReadTransport, RoundcubeSourceStaleError } from './readTransport';

function setup(
  response = new Response('{"folders":["INBOX"]}', {
    headers: { 'content-type': 'application/json' },
  }),
) {
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(
      new Response('{"token":"syntheticToken123456789"}', {
        headers: { 'content-type': 'application/json' },
      }),
    )
    .mockResolvedValue(response);
  const transport = createRoundcubeReadTransport({
    baseUrl: 'https://mail.example.test/roundcube/',
    fetch,
    maxBodyBytes: 128,
    maxCookieHeaderBytes: 256,
  });
  const session = {
    cookieHeader: jest.fn(),
    updateCookies: jest.fn(),
    verifyIdentity: jest.fn().mockResolvedValue(undefined),
  };
  const read = (cookie: string, input: PrivateEmailToolInput) => {
    session.cookieHeader.mockReturnValue(cookie);
    return transport(session, input);
  };
  return { fetch, read, session };
}

it.each([
  { query: 'private terms' },
  { since: '2026-11-02', before: '2026-11-09' },
  { query: '合約', since: '2026-11-02' },
])('sends validated search data only in the body: %j', async (filters) => {
  const { fetch, read } = setup();
  const input = { operation: 'search' as const, folder: 'INBOX', ...filters };
  await expect(read('roundcube_sessid=synthetic', input)).resolves.toEqual({
    value: { folders: ['INBOX'] },
    setCookies: [],
  });
  const [url, request] = fetch.mock.calls[1];
  expect(url.href).toBe(
    'https://mail.example.test/roundcube/?_task=mail&_action=plugin.riverchat_email_read',
  );
  expect(url.href).not.toContain('private');
  expect(request.method).toBe('POST');
  expect(request.headers['x-roundcube-request']).toBe('syntheticToken123456789');
  expect(JSON.parse(request.body)).toEqual(input);
  expect(request.redirect).toBe('manual');
});

it('rejects an unavailable token without sending a mail read request', async () => {
  const { fetch, read } = setup();
  fetch.mockReset().mockResolvedValue(new Response('denied', { status: 401 }));
  await expect(read('roundcube_sessid=synthetic', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_READ_TOKEN_UNAVAILABLE',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('checks the identity before using a rotated token-session cookie', async () => {
  const { fetch, read, session } = setup();
  session.updateCookies.mockImplementation(() =>
    session.cookieHeader.mockReturnValue('roundcube_sessid=rotated'),
  );
  fetch
    .mockReset()
    .mockResolvedValueOnce(
      new Response('{"token":"syntheticToken123456789"}', {
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'roundcube_sessid=rotated; Path=/; HttpOnly; Secure',
        },
      }),
    )
    .mockResolvedValueOnce(
      new Response('{"folders":["INBOX"]}', { headers: { 'content-type': 'application/json' } }),
    );
  await expect(read('roundcube_sessid=synthetic', { operation: 'folders' })).resolves.toEqual({
    value: { folders: ['INBOX'] },
    setCookies: [],
  });
  expect(session.verifyIdentity).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[1][1].headers.cookie).toBe('roundcube_sessid=rotated');
});

it('does not send a mail read request if the rotated session fails identity verification', async () => {
  const { fetch, read, session } = setup();
  session.verifyIdentity.mockRejectedValue(new Error('EMAIL_IDENTITY_MISMATCH'));
  fetch.mockReset().mockResolvedValue(
    new Response('{"token":"syntheticToken123456789"}', {
      headers: {
        'content-type': 'application/json',
        'set-cookie': 'roundcube_sessid=rotated; Path=/; HttpOnly; Secure',
      },
    }),
  );
  await expect(read('roundcube_sessid=synthetic', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_IDENTITY_MISMATCH',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('preserves a stale batch selection as a typed failure', async () => {
  const { read } = setup(new Response('{"code":"EMAIL_SOURCE_STALE"}', { status: 409 }));
  await expect(
    read('roundcube_sessid=synthetic', {
      operation: 'read_many',
      folder: 'INBOX',
      uids: ['1'],
      uidValidity: '12',
    }),
  ).rejects.toBeInstanceOf(RoundcubeSourceStaleError);
});

it('preserves a stale search folder as a typed failure', async () => {
  const { read } = setup(new Response('{"code":"EMAIL_SOURCE_STALE"}', { status: 409 }));
  await expect(
    read('roundcube_sessid=synthetic', {
      operation: 'search',
      folder: 'INBOX',
      query: 'invoice',
    }),
  ).rejects.toBeInstanceOf(RoundcubeSourceStaleError);
});

it('preserves a stale guarded single-message selection as a typed failure', async () => {
  const { read } = setup(new Response('{"code":"EMAIL_SOURCE_STALE"}', { status: 409 }));
  await expect(
    read('roundcube_sessid=synthetic', {
      operation: 'read',
      folder: 'INBOX',
      uid: '7',
      uidValidity: '12',
    }),
  ).rejects.toBeInstanceOf(RoundcubeSourceStaleError);
});

it('rejects invalid input before making a network request', async () => {
  const { fetch, read } = setup();
  await expect(read('roundcube_sessid=x\r\nheader: y', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_READ_REQUEST_INVALID',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  new Response(null, { status: 302, headers: { location: 'https://other.example.test/' } }),
  new Response('private provider error', { status: 500 }),
])('rejects redirects and upstream errors without disclosing their content', async (response) => {
  const { read } = setup(response);
  await expect(read('roundcube_sessid=synthetic', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_READ_UNAVAILABLE',
  );
});

it.each([
  new Response('{"folders":[]}', { headers: { 'content-type': 'text/html' } }),
  new Response('invalid json', { headers: { 'content-type': 'application/json' } }),
  new Response(JSON.stringify({ folders: ['x'.repeat(256)] }), {
    headers: { 'content-type': 'application/json' },
  }),
])('rejects malformed, wrong-type, or oversized responses', async (response) => {
  const { read } = setup(response);
  await expect(read('roundcube_sessid=synthetic', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_READ_RESPONSE_INVALID',
  );
});
