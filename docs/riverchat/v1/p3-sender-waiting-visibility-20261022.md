# P3 sender waiting-gate visibility (2026-10-22)

Status: independent development batch; not yet integrated, deployed, or live two-user tested. Base commit: `72cf193faaca1dd1f1c4a8a1d41e8e499738ae64`.

## Behavior and scope

- The sender can expand a waiting handoff to see whether it awaits data, approval, or an external receipt. Missing reason remains explicitly unavailable. The sender cannot edit a waiting instruction or treat a saved draft as a verified external delivery.
- The sender detail API returns only the waiting-reason enum for a waiting record; it never returns `waitingRef`. Existing sender, agent, Group and Work Order authorization checks remain mandatory. List rows remain metadata-only and detail is read on expansion.
- A confirmed list change in status or revision removes the stale panel; selecting its new version opens on the first click. A detail read failure offers retry and close. The waiting panel's accessible name says it is a read-only waiting view. Independent read-only review found and prompted fixes for these three edges; a second review found the reopen edge, which was also fixed and tested.
- Changed paths: `packages/api/src/leaf/handoff/service.ts` and its focused spec; `packages/data-provider/src/leaf.ts`; `client/src/data-provider/Leaf/sentInstruction.ts`; `client/src/components/Leaf/WorkOrders/SentHandoffs.tsx`, `SentInstruction.tsx` and their focused test; English locale; this record.

## Verification and limitations

- Focused client Jest (`client`, `node D:\LIN_RD\LEAF\LibreChat\node_modules\jest\bin\jest.js --config jest.config.cjs --runInBand src/components/Leaf/WorkOrders/__tests__/SentHandoffs.test.tsx`): **16/16 passed**. Includes waiting reasons, list transition, read error retry and close. Mocked query responses, not live two-user acceptance.
- Focused API Jest (`packages/api`, same Jest binary with `--config jest.config.mjs --runInBand src/leaf/handoff/service.spec.ts`): **30/30 passed** after building the local data-schemas package and linking it for test resolution. The first attempt resolved the primary checkout's stale package and failed two unrelated `WorkHandoffConflictError` constructor cases; this was a test dependency issue, not a code fix.
- `packages/data-provider`: `node --max-old-space-size=6144 D:\LIN_RD\LEAF\LibreChat\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json` passed.
- `packages/api` full workspace typecheck: failed on 251 diagnostics from unrelated files/dependencies after linking locally built provider/schema packages; no changed handoff service/spec diagnostic. `client` full workspace typecheck: failed on 255 unrelated or borrowed-package diagnostics; no changed component/test diagnostic after the final UI fix. The changed client data-provider hook still resolves a stale primary-checkout provider type despite a local package link, so its typecheck remains **unverified**, not passed.
- Scoped ESLint, Prettier, import-sort and `git diff --check` passed. Repository `npm run static-checks -- --against origin/dev` failed in unrelated ESLint, Prettier, import-sort and design-rule suppression gates across 1,371 candidate-to-origin/dev files. This is not a clean repository-wide check.
- No external send, authority expansion, production data change, or browser process. Lighthouse and live two-user T08–T11 acceptance remain unverified. P4 is untouched.
