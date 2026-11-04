import { createRoundcubeCookieJar } from './cookie';

it('keeps only Roundcube authentication cookies in an isolated jar', async () => {
  const jar = createRoundcubeCookieJar('https://mail.example.test/roundcube/');
  jar.updateCookies([
    'roundcube_sessid=abc123; Path=/roundcube; HttpOnly; Secure',
    'roundcube_sessauth=auth123; Path=/; HttpOnly; Secure',
    'unrelated=value; Path=/; HttpOnly; Secure',
  ]);
  expect(jar.cookieHeader()).toBe('roundcube_sessid=abc123; roundcube_sessauth=auth123');
  await jar.clearCookies();
  expect(jar.cookieHeader()).toBe('');
});

it.each([
  'roundcube_sessid=abc; Domain=example.test; Path=/; HttpOnly; Secure',
  'roundcube_sessid=abc; Path=/other; HttpOnly; Secure',
  'roundcube_sessid=abc; Path=/; Secure',
  'roundcube_sessid=abc; Path=/; HttpOnly',
  'roundcube_sessid=abc; Path=/; Path=/; HttpOnly; Secure',
  'roundcube_sessid=abc\r\nInjected: true; Path=/; HttpOnly; Secure',
])('rejects invalid or insecure cookie scope: %s', (header) => {
  const jar = createRoundcubeCookieJar('https://mail.example.test/roundcube/');
  expect(() => jar.updateCookies([header])).toThrow();
  expect(jar.cookieHeader()).toBe('');
});

it('applies cookie updates atomically and respects expiration and deletion', () => {
  let clock = 100_000;
  const jar = createRoundcubeCookieJar('http://127.0.0.1/', () => clock);
  jar.updateCookies(['roundcube_sessid=old; Path=/; HttpOnly; Max-Age=10']);
  expect(() =>
    jar.updateCookies([
      'roundcube_sessid=new; Path=/; HttpOnly',
      'roundcube_sessauth=bad; Domain=example.test; Path=/; HttpOnly',
    ]),
  ).toThrow();
  expect(jar.cookieHeader()).toBe('roundcube_sessid=old');
  clock += 10_001;
  expect(jar.cookieHeader()).toBe('');
  jar.updateCookies(['roundcube_sessid=gone; Path=/; HttpOnly; Max-Age=0']);
  expect(jar.cookieHeader()).toBe('');
});
