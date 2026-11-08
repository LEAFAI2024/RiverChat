import { createRoundcubeIdentityTransport, parseRoundcubeBase } from './identityTransport';

function setup() {
  const fetch = jest.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        username: 'owner@example.test',
        storageHost: 'mail.example.test',
        storagePort: 993,
        storageSecurity: 'ssl',
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'set-cookie': 'session=two; HttpOnly',
        },
      },
    ),
  );
  const make = createRoundcubeIdentityTransport({
    baseUrl: 'https://roundcube.example.test/mail/',
    fetch,
    maxBodyBytes: 1024,
    maxCookieHeaderBytes: 512,
  });
  return { fetch, make };
}

it('requests only the identity action without following redirects', async () => {
  const { fetch, make } = setup();
  const result = await make('session=one');
  expect(result.status).toBe(200);
  expect(result.setCookies).toEqual(['session=two; HttpOnly']);
  const [target, init] = fetch.mock.calls[0];
  expect(target.href).toBe(
    'https://roundcube.example.test/mail/?_task=mail&_action=plugin.riverchat_identity',
  );
  expect(init).toEqual({
    method: 'GET',
    headers: { accept: 'application/json', cookie: 'session=one' },
    redirect: 'manual',
  });
});

it('rejects redirects and non-JSON responses', async () => {
  const { fetch, make } = setup();
  fetch.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: 'https://other.example.test/' } }),
  );
  await expect(make('session=one')).rejects.toThrow('EMAIL_IDENTITY_REDIRECT');
  fetch.mockResolvedValueOnce(
    new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  );
  await expect(make('session=one')).rejects.toThrow('EMAIL_IDENTITY_RESPONSE_INVALID');
});

it('rejects oversized or invalid UTF-8 JSON without returning content', async () => {
  const { fetch, make } = setup();
  fetch.mockResolvedValueOnce(
    new Response('x'.repeat(2048), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await expect(make('session=one')).rejects.toThrow('EMAIL_IDENTITY_RESPONSE_INVALID');
  fetch.mockResolvedValueOnce(
    new Response(new Uint8Array([0xff]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await expect(make('session=one')).rejects.toThrow('EMAIL_IDENTITY_RESPONSE_INVALID');
});

it('rejects unsafe destinations and cookie headers', async () => {
  const { fetch, make } = setup();
  expect(() =>
    createRoundcubeIdentityTransport({
      baseUrl: 'http://remote.example.test/',
      fetch,
      maxBodyBytes: 10,
      maxCookieHeaderBytes: 10,
    }),
  ).toThrow('EMAIL_IDENTITY_CONFIGURATION_INVALID');
  expect(() =>
    createRoundcubeIdentityTransport({
      baseUrl: 'https://user:password@example.test/',
      fetch,
      maxBodyBytes: 10,
      maxCookieHeaderBytes: 10,
    }),
  ).toThrow('EMAIL_IDENTITY_CONFIGURATION_INVALID');
  await expect(make('session=one\r\nInjected: true')).rejects.toThrow('EMAIL_SESSION_INVALID');
  expect(fetch).not.toHaveBeenCalled();
});

it('allows only the Roundcube Docker service alias over HTTP', () => {
  expect(parseRoundcubeBase('http://roundcube/').href).toBe('http://roundcube/');
  expect(() => parseRoundcubeBase('http://roundcube:8080/')).toThrow(
    'EMAIL_IDENTITY_CONFIGURATION_INVALID',
  );
  expect(() => parseRoundcubeBase('http://roundcube.example.test/')).toThrow(
    'EMAIL_IDENTITY_CONFIGURATION_INVALID',
  );
  expect(() => parseRoundcubeBase('http://host.docker.internal:33095/')).toThrow(
    'EMAIL_IDENTITY_CONFIGURATION_INVALID',
  );
  expect(() => parseRoundcubeBase('http://remote.example.test:33095/')).toThrow(
    'EMAIL_IDENTITY_CONFIGURATION_INVALID',
  );
});
