import { readFileSync, writeFileSync } from 'node:fs';

export function updateAdminServer(source) {
  if (source.includes("from './src/server/leafLoginSettings'")) {
    throw new Error('LOGIN_SETTINGS_ALREADY_INSTALLED');
  }
  const routesMarker = "    '/health': () => new Response('ok'),";
  const responseMarker = '      const patched = new Response(res.body, res);';
  if (!source.includes(routesMarker) || !source.includes(responseMarker)) {
    throw new Error('ADMIN_SERVER_CONTRACT_CHANGED');
  }
  let updated = "import { loginSettingsHandler } from './src/server/leafLoginSettings';\n" + source;
  updated = updated.replace(routesMarker, `${routesMarker}
    [\x60\x24{BASE_PATH}/login-settings\x60]: async (req) => {
      const response = await loginSettingsHandler(req, {});
      applySecurityHeaders(response.headers);
      return response;
    },
    [\x60\x24{BASE_PATH}/login-settings/policy\x60]: (req) => loginSettingsHandler(req, {}),
    [\x60\x24{BASE_PATH}/login-settings/sessions\x60]: (req) => loginSettingsHandler(req, {}),
    [\x60\x24{BASE_PATH}/login-settings/users\x60]: (req) => loginSettingsHandler(req, {}),
    [\x60\x24{BASE_PATH}/login-settings/sessions/*\x60]: (req) => loginSettingsHandler(req, {}),
    ...Object.fromEntries(['page.js', 'style.css'].map((file) => [
      \x60\x24{BASE_PATH}/login-settings/\x24{file}\x60,
      () => new Response(Bun.file(join(import.meta.dir, 'leaf-login-settings', file)), {
        headers: { 'Cache-Control': 'no-store' },
      }),
    ])),
    [\x60\x24{BASE_PATH}/assets/leaf-login-settings-navigation.js\x60]: () =>
      new Response(Bun.file(join(import.meta.dir, 'leaf-login-settings/navigation.js')), {
        headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' },
      }),`);
  updated = updated.replace(responseMarker, `      let patched = new Response(res.body, res);
      if (req.method === 'GET' && (patched.headers.get('Content-Type') || '').startsWith('text/html')) {
        const html = await patched.text();
        const rewritten = new HTMLRewriter().on('body', {
          element(body) {
            body.append(\x60<script src="\x24{BASE_PATH}/assets/leaf-login-settings-navigation.js" defer></script>\x60, { html: true });
          },
        }).transform(html);
        const headers = new Headers(patched.headers);
        headers.delete('Content-Length');
        headers.delete('ETag');
        patched = new Response(rewritten, {
          status: patched.status,
          statusText: patched.statusText,
          headers,
        });
      }`);
  return updated;
}

if (process.argv[1]?.endsWith('apply-login-settings.mjs')) {
  const path = `${process.argv[2] ?? '/app'}/server.ts`;
  writeFileSync(path, updateAdminServer(readFileSync(path, 'utf8')));
}
