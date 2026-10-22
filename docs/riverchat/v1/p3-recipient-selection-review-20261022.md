# P3 recipient-selection quality follow-up

Independent read-only quality review of `4d33497da9a5bc9a488847fa2a7958b2c9526e42` found two release-blocking gaps. This follow-up is a separate scoped commit in the same feature branch, not a deployment or P3 acceptance.

## Changes

- `packages/api/src/leaf/handoff/service.ts`: the reassignment write path now rechecks current LEAF source membership and the River/LEAF binding through the same eligibility service used by discovery. A direct request cannot bypass a removed candidate merely by retaining Group or Agent permissions.
- `packages/api/src/leaf/handoff/service.spec.ts`: covers a source-removed recipient and updates valid reassignment fixtures to include the new recipient's binding.
- `client/src/components/Leaf/WorkOrders/SentInstruction.tsx`: after an uncertain reassignment response, locks selection and submission. Refresh unlocks only after a successful fresh handoff-detail read and clears the prior choice.
- `client/src/components/Leaf/WorkOrders/__tests__/SentInstruction.test.tsx`: covers unsuccessful versus successful refresh after an uncertain result.
- A second follow-up exposes the authenticated sender's current recipient ID in the handoff detail, validates its shape in the client query, and keeps an uncertain reassignment locked until a fresh detail read actually includes that recipient. The field is optional in the shared type for mixed-version safety; absence does not unlock retry.

## Checks and limits

- Focused API service Jest: 43/43 passed.
- Focused SentInstruction Jest: 4/4 passed.
- After the recipient-confirmation follow-up, `node ../../node_modules/jest/bin/jest.js src/leaf/handoff/service.spec.ts --runInBand --silent --coverage=false` from `packages/api`: 43/43 passed; `node ../node_modules/jest/bin/jest.js src/components/Leaf/WorkOrders/__tests__/SentInstruction.test.tsx src/data-provider/Leaf/sentInstruction.spec.tsx --runInBand --silent --coverage=false` from `client`: 8/8 passed; `node ../../node_modules/typescript/bin/tsc --noEmit --pretty false` from `packages/data-provider`: passed. Scoped import sort, Prettier, ESLint and `git diff --check` passed.
- Scoped import sort, Prettier, ESLint and `git diff --check`: passed.
- Full workspace TypeScript checks and live two-user LEAF source membership remain unverified in this follow-up. The source membership read is current at request time but is not a transaction with the external LEAF system; no stronger atomicity is claimed.
- No production data, external messages or deployment. This commit must be integrated with the parent recipient-selection commit and reviewed against the integration head before release.
