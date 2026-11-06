# RiverChat Roundcube identity and read-only API

The `riverchat_signin` plugin exchanges a short-lived, single-use RiverChat ticket server-to-server
and creates a native Roundcube session. The mailbox password is returned only to the Roundcube
server and is never sent to browser JavaScript or HTML. RiverChat and Roundcube must have the same
separate 32-byte base64url bridge key configured as `LEAF_EMAIL_SIGNIN_BRIDGE_KEY` and
`ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY`; this key is distinct from the credential-encryption key.
Before issuing a ticket, RiverChat checks the Roundcube `plugin.riverchat_signin_status` action and
fails closed unless it returns the exact ready contract. Redemption is HMAC-signed with the bridge
key, and the credential response uses AES-256-GCM; neither the key nor mailbox password is sent to
the browser. Deploy the Roundcube plugin before the RiverChat frontend that submits tickets, so an
older Roundcube instance cannot fall through to its interactive login page.
The `riverchat_identity` plugin exposes the authenticated Roundcube identity, a CSRF request token,
and bounded read-only mailbox operations. The API transport and plugins use the same
`riverchat_*` actions; this plugin does not grant RiverChat mailbox access by itself. API callers
must verify the authenticated RiverChat user against the private mailbox owner before forwarding
the Roundcube session.

## Container configuration

The Compose override is the single source of the `ROUNDCUBEMAIL_PLUGINS` list for this deployment;
it includes `riverchat_session`, `riverchat_signin` and `riverchat_identity`. The Roundcube container also needs
`riverchat-session.php` in `/var/roundcube/config`. The deployment's config-directory mount hides
the copy in the image; the Compose override adds the versioned file as a read-only single-file mount
while keeping `local-frame.php` visible.

`compose.email.yaml` is the versioned override for the Roundcube service. It builds from the
`integrations/roundcube` directory where the Dockerfile's `COPY` sources live, enables the required
plugins, and mounts the versioned session policy read-only as a single file inside the existing
config bind mount. This keeps the deployment's `local-frame.php` and its named config/database
volumes. Set `RIVERCHAT_LIBRECHAT_REPO` and
`RIVERCHAT_ROUNDCUBE_SESSION_CONFIG_SOURCE` to the checked out source paths when invoking Compose.
Set `LEAF_EMAIL_SIGNIN_BRIDGE_KEY` from the protected runtime `release.env`; it is mapped to the
Roundcube-only `ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY` service variable.
The session policy defaults to three years; an optional `ROUNDCUBE_SESSION_LIFETIME_MINUTES` may
shorten it, up to the verified ten-year ceiling.

Render and verify the merged configuration without starting containers:

```powershell
pwsh -File integrations/roundcube/test-compose-contract.ps1 `
  -BaseComposePath "<deployment>/compose.yaml" `
  -RepositoryRoot "<LibreChat checkout>"
```

The check uses `docker compose config`, captures the rendered document without printing its
environment values, and verifies the exact plugin list, image build source, read-only session file
mount, every Dockerfile `COPY` source, existing config mount, and persistent volumes. It makes no
container or service changes.

After Roundcube generates its effective configuration, the image runs `boot-check.php`. It checks
the effective plugin list, plugin files and session lifetime, then exits with a stable error code
if any required plugin is unavailable or the lifetime differs from the configured value. The
Docker build patches the pinned Roundcube session source only when its expected source lines match;
the focused session test covers that patch and verifies logout still expires the cookie. The
Compose check verifies the override supplies the versioned session file at the mounted path. These
checks do not log mailbox credentials, cookies, message data, or configuration values.

These image changes do not update a running container by themselves. The live Roundcube deployment
must be rebuilt from this Dockerfile and its Compose plugin list and persistent config mount must be
updated and verified separately before this API is considered available to users.
