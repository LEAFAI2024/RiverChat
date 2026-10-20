# Scoped frontend correction on the current BB runtime

This supersedes the rejected whole-frontend transplant from `e842d090...`.
It is a candidate, not a completed live acceptance.

## Inputs and compatibility

The intended composer edits use existing chat submission, usage projection and
startup contracts. The earlier whole frontend additionally required a different
WhatsApp account contract; it was not cleared for deployment on BB's older API.
The contract audit is saved at
`D:/LIN_RD/_tmp/LibreChat/context-20261020/contract-audit/verdict.md`.

The scoped frontend was built from exact `37ad01cf...` source, preserving all
71 WhatsApp source files and its native composer recovery checks. Only
`TokenUsage/index.tsx` and `useCompactConversation.ts` change. `ChatForm.tsx`
remains byte-identical to BB's version, which already gates provenance reads on
the admitted native lease and preserves recovery failure/retry controls.

BB subsequently advanced its backend to
`sha256:423f5a26ab92512cf69daaa05ae29e6bd36a8be11d40bb154c119ff8912a0219`.
The frontend source (2,631 files), original frontend dist (390 files), compiled
data-provider (107 files), shared client (45 files), chat (36 files), and agents
controllers (42 files) have identical aggregate path/content hashes between
37ad and 423f. These checks establish the scoped frontend's build and chat
contract baseline; they do not establish successful browser acceptance.

## Immutable output

- Scoped frontend build: `sha256:ffe1c2300a131fd6e7aba4450527b6f578a1c468c74d8fafed1270fbe00eab81`.
- Native dev/test stage: `sha256:b6b7de524a5d0507f57d09313ee17d04899182fee3076b95f496ffe36b0c70ce`.
- Current-base candidate: `riverchat:context-bb423-frontend-20261020`,
  `sha256:41c9928ec4e862caec3b9126161aeda4951f9b49d99d0c8b721c50592cb37aa4`.
- All 423f filesystem layers remain its prefix. Only three COPY layers add the
  frontend dist and the two modified frontend sources. Environment and command
  are unchanged. No backend file is copied from the frontend build.
- Compiled API remains
  `b26874d8935cb4e985f4f22eeaba9915ac4ca300ee637be4d7f6ea9953fce45c`.
- WhatsApp connection source remains
  `ac913bba36c556ba56082ba920d4dcc445e524429de9d3045dc9df8c06c9d8f3`.
- WhatsApp registry source remains
  `58aaaed69f4f6dc6db95e5df79beaf5c0100e11b851823e9bd7221e2f56ce0de`.
- ChatForm remains
  `03d2939a69d6aebd14126c7985d0f38784838b04e86a9e4facaa5ff8fb3892cf`.

Recipes: `context-frontend-merge.Dockerfile` builds from the BB source plus the
reviewed named correction context; `context-frontend-overlay.Dockerfile` preserves
423f and copies only the verified scoped frontend artifacts. The build lock was
held and released for each build. BB alone owns runtime pins and rollout.

## Verification status

The production frontend build passed. Native focused tests on this merged source
passed: 71/71, zero failures/skips, 48.1 seconds (32 real usage-projection tests,
23 gauge/controller tests, 16 marker/compaction tests). Results and guarded JUnit
are saved under `D:/LIN_RD/_tmp/LibreChat/context-20261020/frontend-bb-native71`.
Both test containers were removed and the frozen source hashes were unchanged.
Live Chrome checks are pending. The earlier 53 ChatForm tests exercised a
different source baseline and must not be represented as this candidate's tests.
The full native client typecheck exhausted its 2 GiB Node heap and did not pass;
it was not repeatedly retried or given memory at the expense of the live service.
The administration tests and full administration typecheck passed separately,
but that administration patch is not part of this frontend-only candidate.
