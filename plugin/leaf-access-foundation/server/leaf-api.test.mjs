import assert from 'node:assert/strict';
import test from 'node:test';
import { FoundationError } from './contracts.mjs';
import { LeafApiClient } from './leaf-api.mjs';

test('uses form POST and never places session tokens in URLs', async () => {
  const requests = [];
  const client = new LeafApiClient({
    baseUrl: 'https://cloud.leaf.com.my/api/',
    appSecret: 'runtime-only-secret',
    fetchImpl: async (url, options) => {
      requests.push({ url: url.toString(), options });
      return {
        ok: true,
        async json() {
          if (url.toString().endsWith('/user/login')) {
            return { status_code: 1, id_user: 'leaf-1', user_email: 'user@example.com', user_name: 'user', user_fullname: 'User', session_token: 'opaque-token' };
          }
          return { status_code: 1, id_user: 'leaf-1', user_email: 'user@example.com', user_name: 'user', user_fullname: 'User', user_roles: { 'group-1': ['manager'] } };
        },
      };
    },
  });
  const session = await client.login({ userEmail: 'user@example.com', userPassword: 'password' });
  await client.view(session.sessionToken);
  assert.equal(requests.length, 2);
  assert.equal(requests.every(({ url }) => !url.includes('opaque-token')), true);
  assert.equal(requests.every(({ options }) => options.method === 'POST' && options.redirect === 'error' && options.headers['content-type'] === 'application/x-www-form-urlencoded'), true);
});

test('rejects remote HTTP endpoints and invalid LEAF responses', async () => {
  assert.throws(() => new LeafApiClient({ baseUrl: 'http://example.com/api', appSecret: 'secret', fetchImpl: async () => ({}) }), (error) => error instanceof FoundationError && error.code === 'INVALID_LEAF_ENDPOINT');
  const client = new LeafApiClient({ baseUrl: 'http://127.0.0.1:7474/api', appSecret: 'secret', fetchImpl: async () => ({ ok: true, async json() { return { status_code: 0 }; } }) });
  await assert.rejects(() => client.login({ userEmail: 'user@example.com', userPassword: 'password' }), (error) => error instanceof FoundationError && error.code === 'LEAF_AUTHORIZATION_FAILED');
});

test('rejects a changed response origin even when the HTTP status is successful', async () => {
  const client = new LeafApiClient({
    baseUrl: 'https://cloud.leaf.com.my/api',
    appSecret: 'secret',
    fetchImpl: async () => ({ ok: true, url: 'https://attacker.example/user/login', async json() { return { status_code: 1 }; } }),
  });
  await assert.rejects(() => client.login({ userEmail: 'user@example.com', userPassword: 'password' }), (error) => error instanceof FoundationError && error.code === 'LEAF_REDIRECT_REJECTED');
});
