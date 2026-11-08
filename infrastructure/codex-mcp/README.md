# RiverChat Codex MCP

An optional Streamable HTTP MCP service that runs the official TypeScript Codex SDK in an isolated, per-user workspace. It accepts only files explicitly sent to `codex_execute`; it has no RiverChat database client and must not be given LEAF PMS credentials or database access.

## Tools

- `codex_execute`: submit a task and optional base64 input files; run synchronously by default or return a task ID with `wait: false`.
- `codex_status`: read status, summary, token usage, and output-file links for a task owned by the authenticated user.
- `codex_cancel`: cancel a running task owned by the authenticated user.

`codex_execute` is intentionally optional. Its description tells the model to prefer ordinary answers and existing tools when code execution does not materially help.

## Deploy

Build this image and attach it to a private Docker network reachable by the RiverChat API container. Do not publish port 3210 to the public internet. Apply container limits at deployment (`read_only`, `cap_drop: [ALL]`, `no-new-privileges`, CPU, memory, PID and writable-volume quotas). The Codex server itself needs outbound access to the configured model endpoint; generated commands run with Codex `workspace-write` sandboxing and network access disabled. Enforce outbound allowlisting at the host/network boundary as well.

Provide these environment variables through the deployment's secret store, not source control:

- `CODEX_API_KEY`: dedicated, revocable OpenAI API key used by Codex SDK. Codex-generated code may be able to read this value; use a restricted project/key and budget, never reuse RiverChat, LEAF, or other application credentials, and rotate it if exposed.
- `CODEX_MCP_MODEL`: Codex SDK model ID; defaults to `gpt-6-luna`.
- `CODEX_MCP_BEARER_TOKEN`: at least 32 random characters; shared only with RiverChat.
- `CODEX_MCP_ARTIFACT_SIGNING_KEY`: at least 32 random characters; signs expiring download URLs.
- `CODEX_MCP_PUBLIC_BASE_URL`: HTTPS URL reachable by RiverChat users for output downloads.
- `CODEX_MCP_DATA_DIR`: persistent, access-restricted volume, default `/var/lib/codex-mcp`.
- `CODEX_MCP_MAX_TIMEOUT_MS`: maximum run duration in milliseconds, default `900000`.

Node.js 22+ and Python are included. The image preinstalls NumPy, pandas, SciPy, openpyxl, XlsxWriter, matplotlib, python-pptx, and pypdf. Output is limited per run to 20 files, 25 MiB per file, and 100 MiB total. Input is limited to 20 MiB total. Audit records store hashed user namespace, task status, elapsed time, error code, and SDK token usage; prompts and input contents are not written into audit records. Codex SDK reports token usage, but this service does not guess a monetary cost from a mutable pricing table.

## Register in RiverChat

Register the service as a database-backed MCP server named exactly `codex` (not a YAML/global server), with this configuration:

```yaml
type: streamable-http
url: http://codex-mcp:3210/mcp
headers:
  Authorization: Bearer <paste-the-generated-service-token>
```

Configure the URL and paste the actual generated bearer token into RiverChat's MCP Server UI (DB-backed configs do not expand host environment variables). LibreChat encrypts stored MCP credentials. Keep this server private and do not publish it. The MCP service allows authenticated catalog discovery with the service token alone; for actual calls RiverChat's backend overwrites/injects `X-LibreChat-User-ID` from the authenticated session. Never accept that identity from model arguments or user-editable headers. At every tool call, RiverChat bypasses its effective-config cache and re-resolves the `codex` DB MCP config for the current user; the config must still be accessible through that user's User/Group/Role ACL.

In Access management, grant the intended administrator role/group `MCP_SERVERS.USE`; keep it disabled for maintenance roles if they must not use any MCP. Then share only the `codex` MCP server with the intended principal using its Viewer permission, which allows viewing and calling that one server. Do not grant public access. This combines the global role/group switch with a server-specific ACL rather than treating a model-supplied user/group argument as authorization.

## Enable for AI agents

After the `codex` server is registered and shared with an authorized user/group/role, add that MCP server (or its individual tools) to the Agent's tool selection. The regular Agent loader resolves the selected server's current MCP catalog and passes the returned function definitions to the model; the model may then choose `codex_execute`, `codex_status`, or `codex_cancel` when useful. Agents that do not select the server do not receive these tools. Every invocation rechecks `MCP_SERVERS.USE` and the caller's direct `codex` server ACL, so configuring a tool on an Agent does not grant access to otherwise unauthorized users. The service credentials are never exposed as model arguments.

To verify the Agent path, use an account granted both permissions, select the Codex tools on a test Agent, and ask it to run a small synthetic calculation. Confirm that the Agent emits a Codex tool call and receives its result. Repeat with a user lacking either permission and confirm the call is denied. A listed tool or successful server connection alone is not proof of execution.

## Current boundary

The existing Chat Projects model in this checkout is owner-private and has no project-level MCP grant/settings. Project conversations therefore inherit the owning user's role/group and `codex` server ACL; this service does not create a new project ACL system. A future project-sharing feature must pass a server-verified project identity and enforce it server-side before allowing shared project members to execute tasks.

The service scopes task IDs, status, cancellation, data directories, and audit records to the authenticated RiverChat user. Existing MCP group grants determine who can invoke the server; the service does not accept group IDs or user IDs as tool arguments. All business input must be supplied as files to the MCP call. The service has no PMS DB access, but it sends task descriptions and supplied files to the configured Codex model provider for inference.

For file outputs, the MCP tool returns expiring signed links served by this service. An existing Nextcloud MCP can be enabled alongside it and the model may pass the resulting output to Nextcloud if that server's permissions permit; this repository currently contains no dedicated Nextcloud/WebDAV connector to reuse.

## Local checks

```sh
npm ci
npm test
```

The unit tests use synthetic inputs and an injected fake Codex runner. They exercise isolation, limits, cancellation, timeout, and artifact authorization without sending data to an external model or incurring model charges. A real end-to-end Codex run requires deployment credentials and should be run explicitly against synthetic data only.
