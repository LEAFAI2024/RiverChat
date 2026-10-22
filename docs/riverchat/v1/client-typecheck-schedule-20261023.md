# Schedule chat picker typecheck follow-up — 23 October 2026

This independent batch addresses the `ScheduleDialog.tsx` client typecheck error observed during P3/P4 verification. The chat picker must not offer a conversation whose source omits a usable `conversationId`; it must not turn a missing ID into a selectable placeholder. Existing valid conversations remain selectable.

Base: integration candidate `08e8827d8bd9f6847b5cbec7a3a310635dcd229b`. Changed paths are `client/src/components/SidePanel/Schedules/ScheduleDialog.tsx`, its colocated `__tests__/ScheduleDialog.spec.tsx`, and this record. The other reported client error at `MarkdownWorkReferences.test.tsx:78` belongs to an active D3 batch and is deliberately out of scope. No external send, schedule creation against a live service, schema change, or deployment is part of this batch.

## Change and verification

- `ScheduleDialog.tsx`: omit chat options whose source `conversationId` is null, empty or whitespace-only. A missing ID is not fabricated, and valid options keep their original IDs.
- `ScheduleDialog.spec.tsx`: verify three invalid ID variants, disabled create/no write, and a mixed valid/invalid list including an invalid selected-chat record.
- `npm ci --ignore-scripts --no-audit --no-fund`: passed (2,927 packages).
- `npm run build:data-provider`, `npm run build:client-package`, `npm run build:chat`: passed.
- `npx jest src/components/SidePanel/Schedules/__tests__/ScheduleDialog.spec.tsx --runInBand --watch=false --testResultsProcessor '../config/junit.cjs' --testNamePattern 'invalid source ID|valid chat selectable' --silent --noStackTrace` from `client`: **4 passed**.
- The same Jest command without `--testNamePattern`: **47 passed, 2 failed**. The two failing cases are unchanged existing tests: `creates a recurring schedule that continues the selected project chat` (cannot find `Weekly Ops` picker option) and `blocks a malformed monthly record instead of guessing the first day` (cannot find expected validation summary). This batch does not claim a green full suite.
- `node --max-old-space-size=8192 ../node_modules/typescript/bin/tsc --noEmit --pretty false` from `client`: failed only on three errors outside this batch: `MarkdownWorkReferences.test.tsx:78` (D3-owned), `workspace-default.spec.tsx:394`, and `whatsappConnection.polling.spec.tsx:250`. The prior `ScheduleDialog.tsx:930` TS2322 is absent.
- `npm run sort-imports:check -- <the two changed TSX paths>`: passed. `git diff --check`: passed.
- Scoped `npx eslint` on the two changed TSX paths: failed on 16 existing `shadcn/no-restyle` Button-style findings in `ScheduleDialog.tsx`, outside the modified lines. No broad restyling was mixed into this fix.
- Read-only subagent QA found no blocking behavior issue. It identified ambiguous test evidence for the invalid selected record; the test now gives that record a distinct title and asserts it is absent. The four targeted cases were rerun and passed after this adjustment.

No live service, credentials, customer data, or deployment was used. This is a tested isolated candidate, not integrated or released. The coordinator must decide how to resolve the independent client typecheck and existing Jest failures before declaring the aggregate candidate green.

## Follow-up: complete ScheduleDialog suite

The coordinator required a zero-failure suite before integration. The two prior failures were test expectations inconsistent with the rendered UI, not a new backend integration: the project options are virtualized under jsdom, so the existing project-scope test's search-first method was applied to the chat-continuation test; an invalid monthly day intentionally hides the cadence summary and shows a validation message, so the test now asserts both facts. No production code changed in this follow-up.

`npx jest src/components/SidePanel/Schedules/__tests__/ScheduleDialog.spec.tsx --runInBand --watch=false --testResultsProcessor '../config/junit.cjs' --silent --noStackTrace` from `client`: **49 passed, 0 failed** after the test corrections. The three off-scope client type errors and existing scoped lint findings described above remain aggregate blockers; this suite result does not clear them.
