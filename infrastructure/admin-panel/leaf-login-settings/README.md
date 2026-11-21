# Admin login settings overlay

This layer preserves the installed Admin application and adds `/login-settings`.
Its backend routes reuse the existing sealed Admin session, bearer refresh and
API authorization through TanStack's exported `requestHandler`. HTML retains the
existing response security headers. The SSR navigation adapter consumes the Bun
SSR response as text before rewriting it; piping the original SSR stream through
HTMLRewriter is not supported by the installed Bun runtime. The rebuilt response
preserves status, security headers and session cookies, and removes body-derived
Content-Length and ETag headers. SSR read failures propagate instead of returning
an incomplete page. PUT and DELETE require a matching Origin.

The page reads and updates `/api/admin/leaf-login-policy`, searches the existing
`/api/admin/users/search` endpoint, and lists/revokes exact-account sessions through
`/api/admin/leaf-login-sessions`. It does not own the token authority or persist a
second policy. The paired API must implement the central authority before release.
The displayed limit combines current Web browser sign-ins. It does not infer
native application identity from a browser user agent.

`apply-projects-schema.mjs` aligns the strict Project response schema with the
API's required `filexEnabled` boolean. It updates both the readable server source
and the one deployed server bundle, and rejects an unknown bundle contract.

## Build

Create a verified local tag for the installed baseline image ID
`sha256:2657f2261d9d0652582db0ab21e16a0288b17c1ea7f695031b2de485d29978fd`.
From this directory run `docker build -t <candidate-image> .`. Pass
`--build-arg ADMIN_BASE_IMAGE=<verified-baseline>` when selecting another baseline.
Build failure requires inspecting that baseline's contract instead of skipping
the patch checks.

## Verification

- Run `node --test apply-projects-schema.test.mjs apply-login-settings.test.mjs`.
- Mount this directory read-only in the candidate and run
  `bun test <mount>/apply-login-settings.stream.test.ts` for chunked SSR, response
  metadata, non-HTML requests and stream failure regressions.
- Mount `leafLoginSettings.test.ts` at `/app/src/server/leafLoginSettings.test.ts`
  in the candidate and run `bun test` on that path with `--network none`.
- Mount `page.test.ts` at `/app/src/server/page.test.ts` and run it using jsdom
  26.1.0 in an isolated test directory, setting `LEAF_TEST_JSDOM` to its `lib/api.js`.
  This test-only package is not copied into the candidate. The installed baseline
  has an incompatible css-color/lru-cache dependency combination in its jsdom.
- Candidate `tsc --noEmit` checks the new module but also reaches baseline source
  imports of `@/types`, which the deployed image omits. Report those existing
  missing-type errors separately. The new module must introduce no type errors.

The page confirms saves by a fresh GET. Failed or mismatched readback remains an
error, disables another save, and offers Retry. Session changes require choosing
a user by name/email, and read back the account's sessions after each revocation.
