# Private Email callback TLS

Use this overlay with the existing Roundcube base Compose file and `compose.email.yaml`.
It adds an internal TLS endpoint for the two one-use grant redemption operations. It
publishes no host port and forwards only POST requests for the exact draft/send paths.
The API still checks its signed bridge proof, current authorization and durable grant.

Set these deployment values:

1. `RIVERCHAT_LIBRECHAT_REPO`: the integrated source checkout.
2. `LEAF_EMAIL_CALLBACK_IMAGE`: an already installed, pinned nginx image with TLS.
3. `LEAF_EMAIL_CALLBACK_TLS_DIRECTORY`: a private directory containing `ca.crt`,
   `tls.crt` and `tls.key`. Keep `ca.key` private; neither service mounts it.

For a new local deployment, `initialize.ps1 -TlsDirectory <absolute-D-drive-directory>
-OpenSslImage <installed-image-sha256>` creates a private CA and a certificate for
`email-callback`. It refuses an occupied directory and never replaces credentials.
Restrict access to this directory to the deployment administrator and runtime service.
The server certificate expires after three years; certificate renewal remains separate
from mailbox session retention.

The API must already be reachable as `api:33080` on the Roundcube Compose network,
matching `infrastructure/runtime/compose.yaml` and the deployed API process.
Confirm that alias before deployment. Build the Roundcube image from this source:
its startup task installs only the supplied public CA into the system trust store,
retaining normal TLS verification and existing public CAs. A missing/invalid trust
installation must be repaired; never disable peer or hostname verification.

Deployment order: generate and protect credentials, build the integrated Roundcube
image, render all three Compose files, check that `email-callback` has no `ports`, then
start the proxy and update Roundcube. Verify authenticated 204 responses for both
redemption paths through the actual draft/send operations. Unknown paths must return
404 and non-POST requests on the redemption paths must return 405. No real mail is
sent by certificate initialization or Compose rendering.
