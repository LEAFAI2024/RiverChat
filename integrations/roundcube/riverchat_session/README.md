# RiverChat Roundcube session bridge

This plugin keeps Roundcube's native CSRF-protected logout behavior while allowing the RiverChat
email page to request a logout before another RiverChat user can see the embedded mailbox.

## Install

1. Copy `riverchat_session/` into Roundcube's `plugins/` directory.
2. Add `riverchat_session` to Roundcube's `$config['plugins']` array.
3. Copy `config.inc.php.dist` to `plugins/riverchat_session/config.inc.php` and set
   `ROUNDCUBE_RIVERCHAT_PARENT_ORIGINS` to a JSON array of exact RiverChat origins, including
   scheme and non-default port. Use HTTPS outside localhost. Do not use `*` or a broad suffix.
4. Reload Roundcube and verify the plugin script is present on both the login and mailbox pages.

## Embedding policy

Roundcube defaults to `X-Frame-Options: sameorigin`, which blocks RiverChat when the two apps
have different origins. For an approved RiverChat deployment, set Roundcube's `$config['x_frame_options']`
to an empty string and configure the web server to return a Content Security Policy with
`frame-ancestors 'self' https://riverchat.example.com`, replacing the example with the exact
RiverChat origin. Keep the exact-origin allowlist in the plugin config aligned with this policy;
never use a wildcard. Verify the response has the intended `Content-Security-Policy` and no
`X-Frame-Options` header before testing the iframe. Apply this only on the Roundcube service
intended for RiverChat embedding.

The RiverChat iframe URL must use a dedicated origin that is different from RiverChat, and must
match the Roundcube origin configured in the allowlist. RiverChat rejects same-origin URLs. Keep
Roundcube redirects on its dedicated origin; do not reverse-proxy Roundcube under the RiverChat
origin. Configure RiverChat and Roundcube session cookies as host-only; do not share a parent-domain
cookie across the two apps. The iframe is intentionally not sandboxed because Roundcube needs its
real origin for authenticated requests; its separate origin and server-side redirect policy are
the isolation boundary. The bridge accepts messages only from its parent window and an exact allowlisted origin. Logout is
performed by Roundcube's own `rcmail.command('logout')`, which supplies the request token. The
bridge reports Roundcube's active username to RiverChat so the tab's session owner marker is bound
to both the RiverChat user and the actual mailbox; a mismatch forces logout. Roundcube tabs also
broadcast mailbox identity changes, causing RiverChat to hide the mailbox and require a fresh
server-rendered session check. If Roundcube has an unsaved compose draft, RiverChat asks before
discarding it. The RiverChat page stays covered until the reloaded Roundcube login page confirms
completion.

This plugin does not authenticate a mailbox or store mail credentials. Users still authenticate
with the mailbox credentials configured for their Roundcube/IMAP service.

## RiverChat session lifetime

The RiverChat LEAF bridge session defaults to three years from sign-in (`LEAF_SESSION_TTL_MS`
unset). Deployments may set a shorter lifetime, but the configured value cannot exceed three years.
Signing out revokes the bridge session immediately; the three-year expiry is not a promise that an
upstream identity provider or Roundcube cookie will remain valid for the same duration.

## Container build

The adjacent Dockerfile adds the session plugin to the pinned Roundcube 1.7.5 image. The plugin is
enabled through `ROUNDCUBEMAIL_PLUGINS`; configure the exact parent-origin JSON through
`ROUNDCUBE_RIVERCHAT_PARENT_ORIGINS`. Do not reuse the local demo origin in a production image.
