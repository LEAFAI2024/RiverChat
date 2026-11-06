import { loginRoundcube } from './login';

const token = 'synthetic-token-123456789';
const loginHtml = `<form><input name="_token" value="${token}"><input name="_user"><input name="_pass"></form>`;

function setup() {
  let cookie = 'old=session';
  const jar = {
    cookieHeader: jest.fn(() => cookie),
    updateCookies: jest.fn((values: string[]) => {
      if (values.length) cookie = values[0].split(';')[0];
    }),
    clearCookies: jest.fn(async () => {
      cookie = '';
    }),
  };
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(
      new Response(loginHtml, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'set-cookie': 'session=fresh; HttpOnly',
        },
      }),
    )
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: '/?_task=mail', 'set-cookie': 'auth=valid; HttpOnly' },
      }),
    );
  const deps = {
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    jar,
    verifyIdentity: jest.fn().mockResolvedValue(undefined),
    maxBodyBytes: 4096,
    maxCookieHeaderBytes: 512,
  };
  return deps;
}

it('creates a fresh server-side session and verifies its identity', async () => {
  const deps = setup();
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, deps),
  ).resolves.toBeUndefined();
  expect(deps.jar.clearCookies).toHaveBeenCalledTimes(1);
  const [url, init] = deps.fetch.mock.calls[1];
  expect(url.href).toBe('https://roundcube.example.test/?_task=login');
  expect(url.href).not.toContain('synthetic-password');
  expect(init.redirect).toBe('manual');
  expect(init.headers.cookie).toBe('session=fresh');
  expect(new URLSearchParams(init.body).get('_pass')).toBe('synthetic-password');
  expect(deps.verifyIdentity).toHaveBeenCalledTimes(1);
});

it('rejects invalid credentials or a missing login token without using stale cookies', async () => {
  const badForm = setup();
  badForm.fetch.mockReset().mockResolvedValue(
    new Response('<html>bad form</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  );
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, badForm),
  ).rejects.toThrow('EMAIL_LOGIN_RESPONSE_INVALID');
  expect(badForm.fetch).toHaveBeenCalledTimes(1);
  expect(badForm.jar.clearCookies).toHaveBeenCalledTimes(2);

  const rejected = setup();
  rejected.fetch
    .mockReset()
    .mockResolvedValueOnce(
      new Response(loginHtml, {
        status: 200,
        headers: { 'content-type': 'text/html', 'set-cookie': 'session=fresh' },
      }),
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: '/?_task=login&_err=login' } }),
    );
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, rejected),
  ).rejects.toThrow('EMAIL_LOGIN_REJECTED');
  expect(rejected.verifyIdentity).not.toHaveBeenCalled();
});

it('rejects cross-origin redirects and an identity mismatch', async () => {
  const redirect = setup();
  redirect.fetch
    .mockReset()
    .mockResolvedValueOnce(
      new Response(loginHtml, {
        status: 200,
        headers: { 'content-type': 'text/html', 'set-cookie': 'session=fresh' },
      }),
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'https://other.example.test/' } }),
    );
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, redirect),
  ).rejects.toThrow('EMAIL_LOGIN_RESPONSE_INVALID');
  expect(redirect.verifyIdentity).not.toHaveBeenCalled();

  const mismatch = setup();
  mismatch.verifyIdentity.mockRejectedValue(new Error('EMAIL_IDENTITY_MISMATCH'));
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, mismatch),
  ).rejects.toThrow('EMAIL_LOGIN_IDENTITY_MISMATCH');
  expect(mismatch.jar.clearCookies).toHaveBeenCalledTimes(2);
});

it('does not expose provider errors that contain credentials', async () => {
  const deps = setup();
  deps.fetch.mockReset().mockRejectedValue(new Error('synthetic-password leaked by provider'));
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, deps),
  ).rejects.toThrow('EMAIL_LOGIN_UNAVAILABLE');
  expect(deps.jar.clearCookies).toHaveBeenCalledTimes(2);
});

it.each([
  [401, 'rejected', 'text/html; charset=utf-8', 'EMAIL_LOGIN_REJECTED'],
  [401, undefined, 'text/html', 'EMAIL_LOGIN_UNAVAILABLE'],
  [401, 'rejected', 'application/json', 'EMAIL_LOGIN_UNAVAILABLE'],
  [200, 'rejected', 'text/html', 'EMAIL_LOGIN_REJECTED'],
  [200, undefined, 'text/html', 'EMAIL_LOGIN_UNAVAILABLE'],
  [503, 'rejected', 'text/html', 'EMAIL_LOGIN_UNAVAILABLE'],
])(
  'classifies Roundcube login response %i with marker %s and content type %s',
  async (status, marker, contentType, code) => {
    const deps = setup();
    deps.fetch
      .mockReset()
      .mockResolvedValueOnce(
        new Response(loginHtml, {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'session=fresh' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(loginHtml, {
          status,
          headers: {
            'content-type': contentType,
            ...(marker ? { 'x-riverchat-roundcube-login': marker } : {}),
          },
        }),
      );
    await expect(
      loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, deps),
    ).rejects.toThrow(code);
    expect(deps.verifyIdentity).not.toHaveBeenCalled();
  },
);

it('distinguishes a provider outage from rejected credentials', async () => {
  const deps = setup();
  deps.fetch
    .mockReset()
    .mockResolvedValueOnce(
      new Response(loginHtml, {
        status: 200,
        headers: { 'content-type': 'text/html', 'set-cookie': 'session=fresh' },
      }),
    )
    .mockResolvedValueOnce(new Response('upstream error with synthetic-password', { status: 500 }));
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, deps),
  ).rejects.toThrow('EMAIL_LOGIN_UNAVAILABLE');
  expect(deps.verifyIdentity).not.toHaveBeenCalled();
});

it('distinguishes an unavailable identity service from a mismatched identity', async () => {
  const deps = setup();
  deps.verifyIdentity.mockRejectedValue(new Error('network failure containing synthetic-password'));
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, deps),
  ).rejects.toThrow('EMAIL_LOGIN_IDENTITY_UNAVAILABLE');
});

it('fails closed if old cookies cannot be removed', async () => {
  const deps = setup();
  deps.jar.clearCookies.mockResolvedValue(undefined);
  await expect(
    loginRoundcube({ username: 'owner@example.test', secret: 'synthetic-password' }, deps),
  ).rejects.toThrow('EMAIL_LOGIN_SESSION_CLEANUP_FAILED');
  expect(deps.fetch).not.toHaveBeenCalled();
});
