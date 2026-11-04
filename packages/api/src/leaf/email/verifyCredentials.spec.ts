import { createRoundcubeCredentialVerifier } from './verifyCredentials';

const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};

function setup() {
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(
      new Response(
        '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
        {
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
          },
        },
      ),
    )
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: {
          location: '/?_task=mail',
          'set-cookie': 'roundcube_sessauth=authenticated; Path=/; HttpOnly; Secure',
        },
      }),
    )
    .mockResolvedValue(
      new Response(JSON.stringify(identity), { headers: { 'content-type': 'application/json' } }),
    );
  const deps = {
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    maxBodyBytes: 4096,
    maxCookieHeaderBytes: 512,
    maxIdentityAttempts: 2,
  };
  return { deps, verify: createRoundcubeCredentialVerifier(deps) };
}

it('returns only the provider identity after successful login and session verification', async () => {
  const { deps, verify } = setup();
  const result = await verify('owner@example.test', 'synthetic-password');
  expect(result).toEqual({ ok: true, identity });
  expect(JSON.stringify(result)).not.toContain('synthetic-password');
  expect(deps.fetch).toHaveBeenCalledTimes(3);
});

it('supports a provider login name that differs from the mailbox address', async () => {
  const { deps, verify } = setup();
  deps.fetch
    .mockReset()
    .mockResolvedValueOnce(
      new Response(
        '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
        {
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
          },
        },
      ),
    )
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: {
          location: '/?_task=mail',
          'set-cookie': 'roundcube_sessauth=authenticated; Path=/; HttpOnly; Secure',
        },
      }),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ...identity, username: 'shared-mail-user' }), {
        headers: { 'content-type': 'application/json' },
      }),
    );

  await expect(
    verify('owner@example.test', 'synthetic-password', 'shared-mail-user'),
  ).resolves.toEqual({ ok: true, identity: { ...identity, username: 'shared-mail-user' } });
  expect(deps.fetch.mock.calls[1][1].body?.toString()).toContain('shared-mail-user');
});

it('returns an expected rejection for invalid credentials', async () => {
  const { deps, verify } = setup();
  deps.fetch
    .mockReset()
    .mockResolvedValueOnce(
      new Response(
        '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
        {
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
          },
        },
      ),
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: '/?_task=login&_err=login' } }),
    );
  await expect(verify('owner@example.test', 'synthetic-password')).resolves.toEqual({
    ok: false,
    code: 'EMAIL_CREDENTIAL_REJECTED',
  });
});

it('does not convert a provider outage or a mismatched mailbox into a password rejection', async () => {
  const outage = setup();
  outage.deps.fetch.mockReset().mockRejectedValue(new Error('synthetic-password network error'));
  await expect(outage.verify('owner@example.test', 'synthetic-password')).rejects.toThrow(
    'EMAIL_LOGIN_UNAVAILABLE',
  );

  const mismatch = setup();
  mismatch.deps.fetch.mockResolvedValue(
    new Response(
      JSON.stringify({
        ...identity,
        username: 'other@example.test',
      }),
      { headers: { 'content-type': 'application/json' } },
    ),
  );
  await expect(mismatch.verify('owner@example.test', 'synthetic-password')).rejects.toThrow(
    'EMAIL_LOGIN_IDENTITY_MISMATCH',
  );
});
