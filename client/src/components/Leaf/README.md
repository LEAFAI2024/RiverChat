# GroupSwitch integration

```tsx
import { GroupSwitch } from '~/components/Leaf';

<GroupSwitch />;
```

Mount inside the existing AuthContext, React Query and Router providers in ChatView. `GroupSwitch.tsx` also exports the default component. Only native accounts with `user.provider === 'leaf'` render it; `user.id` supplies the account namespace. No initial room is guessed.

The selector lists verified Groups and offers a selectable All Group set. Successful changes open `/c/new`. Existing conversation IDs load `getLeafConversationRoom(id)` and display their bound room, independently of the saved account preference. Null/error binding is explicitly unscoped; the existing binding is never rewritten by this component. Empty Group names use a visible Group-ID label. All displayed UI text is localized in the English translation source. Existing shared Select, Checkbox, Label, Button and Textarea primitives provide appearance; only layout uses feature-local Tailwind classes.

Context refresh preserves the mounted tab's selected room (including no selection), then recomputes its validity against refreshed memberships and snapshots. Only initial loading restores the cloud account preference. Both SSE payload creation sites capture `leafRoom` synchronously through `getLeafRequestRoom(queryClient, user)` from this tab's account-scoped query data. Non-LEAF, locked, absent or non-READY contexts omit the field; the server must reject a first binding without explicit valid selection. Resumable request retries reuse the detached initial room snapshot, never refetch a global preference. Existing server bindings remain authoritative regardless of this selection intent.

Server-restricted room states are not promoted by older usable local groups. An
errored bound-room query is displayed as unscoped even if React Query retains old
READY data; it cannot enable the draft editor. Successful bounded encrypted-cache
retrieval remains a separate successful query outcome, not an ignored server error.

Exports from `~/data-provider/Leaf`: `useLeafContext`, `useLeafConversationRoom`, `useLeafRefresh`, `useSelectLeafRoom`, `useLeafDrafts`, `leafCache`, `leafOutbox`, `LeafCache`, `LeafOutbox` and cache/outbox types. Import these directly; parent owns the shared data-provider barrel.

Parent must emit `window.dispatchEvent(new CustomEvent('leaf:lock'))` before native login/account replacement and logout. The event locks memory-held keys, clears account query state and invalidates pending refresh results; BroadcastChannel forwards locks to same-origin tabs when supported. Ordinary authenticated route unmount preserves the memory key so offline `/c/new` navigation can restore encrypted data. A reload or new login requires the server to supply the account's stable key again.

`context.cacheKey` is immediately imported as a nonextractable AES-GCM key; it is omitted from React Query data and persisted context. Ciphertext uses random IVs and account/document-name additional authenticated data. Logout preserves encrypted pending entries but removes their working key. A different account cannot mount them. Local room changes are validated against cached membership/snapshot validity and queued for server validation on reconnect. Resource authorization remains server-owned.

App-open, foreground, reconnect, daily and manual refresh hooks coalesce concurrent attempts per account. High-risk refreshes instead perform independent online requests with unique IDs, requiring matching response reason/ID; they cannot borrow an ordinary refresh or be throttled by it. All refreshes reject results from a previous locked generation. Manual and source failures are surfaced. Failed source refreshes do not advance successful verification time; explicit invalid/no-access results remove affected local grants before the next context fetch. Transport failure preserves only dated cache. A minute display check marks expired snapshots/scopes incomplete. Parent's server scheduler provides daily synchronization when the UI is not running.

Drafts are user-authored private data. Outbox IDs are immutable UUIDs; edits create a new ID. Upload sends the same shared `LeafDraft` on every retry and removes ciphertext only after an exact acknowledgement. The server independently validates the authenticated namespace and requested room. Cloud draft loading and upload failure remain visible; pending content is retained. This is not a LEAF business write interface.

Tests, without browser launch:

```powershell
$env:JEST_JUNIT_OUTPUT_FILE = Join-Path $env:TEMP 'librechat-leaf-jest.xml'
node node_modules/jest/bin/jest.js --config client/src/components/Leaf/jest.config.cjs --runInBand --testResultsProcessor 'D:\LIN_RD\LEAF\LibreChat\config\junit.cjs'
node node_modules/eslint/bin/eslint.js client/src/components/Leaf client/src/data-provider/Leaf --ext .ts,.tsx,.cjs
node node_modules/typescript/bin/tsc --project client/tsconfig.json --noEmit --pretty false
```

Tests exercise actual WebCrypto encryption, React Query account/lock/offline behavior and selector navigation/errors. Shared visual primitives are substituted only in component interaction tests; rendered browser acceptance remains the supervisor's responsibility. The scoped test config disables coverage and inherits the client Babel configuration, including the `~/` root-import transform and the configured module mappings. It also inherits the guarded `config/junit.cjs` results processor; the command above writes its JUnit report to a regular XML file under `%TEMP%` (not a Windows reserved name).
