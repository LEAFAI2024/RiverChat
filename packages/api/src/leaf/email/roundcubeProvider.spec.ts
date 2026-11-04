import { createRoundcubePrivateReadProvider } from './roundcubeProvider';
import { createRoundcubeReadTransport } from './readTransport';

const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const connection = {
  emailAddress: 'owner@example.test',
  authMode: 'password' as const,
  secret: 'synthetic-password',
  identity,
};
const input = { operation: 'folders' as const };

function setup() {
  const loginPage = new Response(
    '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
    {
      headers: {
        'content-type': 'text/html',
        'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
      },
    },
  );
  const loginResult = new Response(null, {
    status: 302,
    headers: {
      location: '/?_task=mail',
      'set-cookie': 'roundcube_sessauth=authenticated; Path=/; HttpOnly; Secure',
    },
  });
  const identityResponse = () =>
    new Response(JSON.stringify(identity), { headers: { 'content-type': 'application/json' } });
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(loginPage)
    .mockResolvedValueOnce(loginResult)
    .mockImplementation(async () => identityResponse());
  const deps = {
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    readSession: jest.fn().mockResolvedValue({ value: { folders: ['INBOX'] }, setCookies: [] }),
    maxBodyBytes: 4096,
    maxCookieHeaderBytes: 512,
    maxIdentityAttempts: 2,
  };
  return { deps, read: createRoundcubePrivateReadProvider(deps) };
}

it('verifies the session before and after reading with the same isolated cookie jar', async () => {
  const { deps, read } = setup();
  await expect(read(connection, input)).resolves.toEqual({ folders: ['INBOX'] });
  expect(deps.readSession).toHaveBeenCalledWith(
    expect.objectContaining({
      cookieHeader: expect.any(Function),
      updateCookies: expect.any(Function),
      verifyIdentity: expect.any(Function),
    }),
    input,
  );
  expect(deps.readSession.mock.calls[0][0].cookieHeader()).toBe('');
  expect(deps.fetch).toHaveBeenCalledTimes(4);
});

it('composes the read transport with the identity checks and rotated cookie', async () => {
  const { deps } = setup();
  deps.fetch.mockImplementation(async (url: URL) => {
    if (url.searchParams.get('_action') === 'plugin.riverchat_read_token') {
      return new Response('{"token":"syntheticToken123456789"}', {
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.searchParams.get('_action') === 'plugin.riverchat_email_read') {
      return new Response('{"folders":["INBOX"]}', {
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'roundcube_sessauth=rotated; Path=/; HttpOnly; Secure',
        },
      });
    }
    return new Response(JSON.stringify(identity), {
      headers: { 'content-type': 'application/json' },
    });
  });
  const readSession = createRoundcubeReadTransport(deps);
  const read = createRoundcubePrivateReadProvider({ ...deps, readSession });
  await expect(read(connection, input)).resolves.toEqual({ folders: ['INBOX'] });
  expect(deps.fetch.mock.calls[4][0].searchParams.get('_action')).toBe(
    'plugin.riverchat_email_read',
  );
  expect(deps.fetch.mock.calls[5][1].headers.cookie).toContain('roundcube_sessauth=rotated');
});

it('does not read when the authenticated mailbox is not the trusted identity', async () => {
  const { deps, read } = setup();
  await expect(
    read({ ...connection, identity: { ...identity, username: 'other@example.test' } }, input),
  ).rejects.toThrow('EMAIL_LOGIN_IDENTITY_MISMATCH');
  expect(deps.readSession).not.toHaveBeenCalled();
});

it('discards the result when session identity changes during reading', async () => {
  const { deps, read } = setup();
  deps.readSession.mockImplementationOnce(async () => {
    deps.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ...identity, username: 'other@example.test' }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    return { value: { folders: ['INBOX'] }, setCookies: [] };
  });
  await expect(read(connection, input)).rejects.toThrow('EMAIL_IDENTITY_MISMATCH');
});

it('verifies rotated session cookies before returning the result', async () => {
  const { deps, read } = setup();
  deps.readSession.mockResolvedValueOnce({
    value: { folders: ['INBOX'] },
    setCookies: ['roundcube_sessauth=rotated; Path=/; HttpOnly; Secure'],
  });
  await expect(read(connection, input)).resolves.toEqual({ folders: ['INBOX'] });
  expect(deps.fetch.mock.calls[3][1].headers.cookie).toContain('roundcube_sessauth=rotated');
});

it('does not return results if rotated cookies have an unsafe scope', async () => {
  const { deps, read } = setup();
  deps.readSession.mockResolvedValueOnce({
    value: { folders: ['INBOX'] },
    setCookies: ['roundcube_sessauth=rotated; Domain=example.test; Path=/; HttpOnly; Secure'],
  });
  await expect(read(connection, input)).rejects.toThrow('EMAIL_COOKIE_SCOPE_INVALID');
  expect(deps.fetch).toHaveBeenCalledTimes(3);
});

it('fails closed for unsupported OAuth without sending the token as a password', async () => {
  const { deps, read } = setup();
  await expect(read({ ...connection, authMode: 'oauth2' }, input)).rejects.toThrow(
    'EMAIL_AUTH_MODE_UNSUPPORTED',
  );
  expect(deps.fetch).not.toHaveBeenCalled();
  expect(deps.readSession).not.toHaveBeenCalled();
});

it('keeps concurrent users in separate Roundcube sessions', async () => {
  const { deps } = setup();
  let nextSession = 0;
  const sessionOwners = new Map<string, string>();
  deps.fetch.mockReset().mockImplementation(async (url: URL, init: RequestInit) => {
    if (url.searchParams.get('_task') === 'login' && init.method === 'GET') {
      const session = `session${++nextSession}`;
      return new Response(
        '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
        {
          headers: {
            'content-type': 'text/html',
            'set-cookie': `roundcube_sessid=${session}; Path=/; HttpOnly; Secure`,
          },
        },
      );
    }
    const cookie = (init.headers as Record<string, string>).cookie;
    const session = /roundcube_sessid=([^;]+)/.exec(cookie)?.[1];
    if (!session) throw new Error('Missing synthetic session');
    if (url.searchParams.get('_task') === 'login') {
      const username = new URLSearchParams(String(init.body)).get('_user');
      if (!username) throw new Error('Missing synthetic identity');
      sessionOwners.set(session, username);
      return new Response(null, { status: 302, headers: { location: '/?_task=mail' } });
    }
    return new Response(JSON.stringify({ ...identity, username: sessionOwners.get(session) }), {
      headers: { 'content-type': 'application/json' },
    });
  });
  deps.readSession.mockImplementation(async (session: { cookieHeader: () => string }) => {
    const cookie = session.cookieHeader();
    const sessionId = /roundcube_sessid=([^;]+)/.exec(cookie)?.[1];
    return { value: { owner: sessionId && sessionOwners.get(sessionId) }, setCookies: [] };
  });
  const read = createRoundcubePrivateReadProvider(deps);
  const result = await Promise.all([
    read(connection, input),
    read(
      {
        ...connection,
        emailAddress: 'other@example.test',
        identity: { ...identity, username: 'other@example.test' },
      },
      input,
    ),
  ]);
  expect(result).toEqual([{ owner: 'owner@example.test' }, { owner: 'other@example.test' }]);
});
