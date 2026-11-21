import assert from 'node:assert/strict';
import test from 'node:test';
import { updateAdminServer } from './apply-login-settings.mjs';

test('adds the dedicated route and preserves the existing SSR handler', () => {
  const source = `routes: {
    '/health': () => new Response('ok'),
    '/*': async (req) => {
      const patched = new Response(res.body, res);
      return patched;
    }
  }`;
  const patched = updateAdminServer(source);
  assert.match(patched, /loginSettingsHandler\(req, \{\}\)/);
  assert.match(patched, /login-settings\/sessions\/\*/);
  assert.match(patched, /new HTMLRewriter/);
  assert.match(patched, /'\/\*': async \(req\)/);
  assert.throws(() => updateAdminServer(patched), /ALREADY_INSTALLED/);
});

test('refuses a different server contract', () => {
  assert.throws(() => updateAdminServer('other server'), /ADMIN_SERVER_CONTRACT_CHANGED/);
});
