# Branch owner inventory — 2026-10-22

Snapshot: 2026-10-22 15:44 UTC, refreshed at 15:51 UTC. Candidate `8048f51ca336547fa96df3ab26274ea6701bd08c` (clean when checked). 42 `refs/heads/codex/*`: 25 with at least one `git cherry` `+` patch. The remaining 17 are ancestor or patch-equivalent-only; they are not automatically safe to delete. This is a patch inventory, not a feature or release-acceptance count.

Evidence rule: a direct Git commit command in the original Codex rollout is owner evidence. Commit author email, branch name, worktree attachment, and later mentions are clues only. `+` means patch-unique relative to the snapshot candidate, not that functionality is absent. No code, service, or owner worktree was changed for this inventory.

## Branches with unique patches

| Ref / tip | + commits | Scope (union of commit paths) | Registered worktree; dirty / ignored entries | Owner evidence | Routing |
|---|---:|---|---|---|---|
| `codex/action-log-crs-v1-20261022` / `79b608dd915c3a77b8b78edb918d53d3455ec0ba` | 1 | 39 paths; packages/api 10; packages/data-schemas 10; client/src 8 | C:/Users/LIN SHIH WEI/.codex/worktrees/action-log-crs-v1/LibreChat (0 / 3) | WA: 79b608dd91 direct rollout | owner split |
| `codex/agent-startup-readiness` / `d604a87d8084e1674b4c7b0543f0a1d498ef0e6d` | 4 | 54 paths; client/src 24; packages/api 15; api/server 9 | none registered | F: d604a87d80 direct; 3 upstream commits | owner split + upstream excluded |
| `codex/archive-whatsapp-paired-candidate-20261016` / `1b0788f427abd2284216aaf3caa17ec4c497f90c` | 22 | 170 paths; packages/api 108; packages/data-provider 18; packages/data-schemas 11 | none registered | WA: 10 direct commits; 12 unproven | partial owner split; preserve carrier |
| `codex/batch-integration-recovery-20261021` / `60cdcdff680a968b77e9acf95d613a109b5e27ce` | 1 | 2 paths; client/src 2 | D:/LIN_RD/_tmp/LibreChat/batch-integration-recovery-20261021 (0 / 0) | no direct tip-owner evidence | duplicate patch of voice-playback; owner unproven |
| `codex/client-primitives-unified-20261019` / `a510de945058ff6517fdd629a53f95a6b4e37d57` | 6 | 61 paths; packages/data-provider 44; packages/data-schemas 7; api/strategies 4 | D:/LIN_RD/_tmp/LibreChat/client-primitives-integration-20261019 (12 / 2) | no direct tip-owner evidence | unknown / preserve |
| `codex/composer-diagnostic-candidate-526f33e1` / `23e5dc323b9bfe5d7a82e5637dc68c34b2cb7a28` | 51 | 219 paths; client/src 57; packages/api 56; packages/data-provider 45 | none registered | no direct tip-owner evidence | unknown / preserve |
| `codex/composer-diagnostics-20261020` / `6955b3257b66f741ff90ecd04b026d8b40a5a1d9` | 2 | 2 paths; client/src 2 | none registered | no direct tip-owner evidence | unknown / preserve |
| `codex/composer-protection` / `912ce6106693ace45d2ebc9fe582ad168596be00` | 5 | 12 paths; client/src 12 | none registered | C: tip 912ce61066 direct; ancestors unproven | partial owner split; preserve carrier |
| `codex/context-evidence-20261020` / `0f29c55fd6410c53d280530f1fb5a572674b12d1` | 57 | 234 paths; packages/api 62; client/src 57; packages/data-provider 45 | none registered | C: 6 direct commits; others unproven | partial owner split; preserve carrier |
| `codex/leaf-mainline-reconciliation-20261018` / `2e639a18a64fb90e48c55b5fc2fe550ecd128508` | 7 | 160 paths; packages/api 127; packages/data-schemas 7; client/src 6 | none registered | no direct tip-owner evidence | unknown / preserve |
| `codex/leaf-sidebar-icons` / `ca9afa1ca7126a9dc1901715a9be0d6a08d1b1ef` | 13 | 86 paths; packages/data-provider 44; packages/data-schemas 18; packages/api 14 | none registered | tip ca9afa1ca7 owner unproven; G's eb788901bb is not in this ref | unknown / preserve |
| `codex/leaf-unified-main-integration-20261018` / `ef3a63332ee339c4a24623f6f326647665c8e3ac` | 38 | 167 paths; packages/data-provider 45; packages/api 45; client/src 21 | none registered | mixed historical contributors; tip unproven | mixed / preserve |
| `codex/native-mic-stt-fix` / `c705e9eb746f0cd067facaccf4df0d347c031ab4` | 1 | 21 paths; client/src 21 | C:/Users/LIN SHIH WEI/.codex/worktrees/native-mic-stt-fix/LibreChat (0 / 5) | no direct tip-owner evidence | unknown / preserve |
| `codex/notebook-todo-data-schemas-20261019` / `8797cb1941692cbdf45ba3c7a56d17c95032d02c` | 8 | 72 paths; packages/data-provider 44; packages/data-schemas 18; api/strategies 4 | none registered | no direct tip-owner evidence | unknown / preserve |
| `codex/p2-chat-cache-window` / `e519d2eac37edd5aeddd38ba47ed932340ce64e0` | 1 | 8 paths; client/src 7; eslint-suppressions.json 1 | C:/Users/LIN SHIH WEI/.codex/worktrees/p2-chat-cache-window/LibreChat (0 / 29) | F: e519d2eac3 direct | owner choice vs P2 followup |
| `codex/p2-latest-page-followup` / `fbc70cfd358d4132dd613389f07465bc6ff66937` | 1 | 8 paths; client/src 8 | none registered | F: fbc70cfd35 direct | owner choice vs P2 cache |
| `codex/runtime-release-operations-20261019` / `5c57734d7acb7356c3b6ff11d75ad711eae1c641` | 50 | 219 paths; client/src 57; packages/api 56; packages/data-provider 45 | none registered | mixed historical contributors; tip unproven | mixed / preserve |
| `codex/schedules-api-batch-20261019` / `414e6aaa6ad773b346f82ee284927266dd86a52a` | 7 | 75 paths; packages/data-provider 44; packages/api 16; packages/data-schemas 7 | none registered | no direct tip-owner evidence | unknown / preserve |
| `codex/sop-wiki-docs-independent-20261019` / `2762254a50b3346308eced2423ce5899ca7f28ec` | 12 | 79 paths; packages/data-provider 44; packages/data-schemas 18; packages/api 7 | none registered | no direct tip-owner evidence | unknown / preserve |
| `codex/task-editor-qc-fix-20261022` / `e51a809f907d1528c3726ba5207afb2f2ad52ae8` | 2 | 2 paths; client/src 2 | none registered | D5: both 2288cc8770 and e51a809f90 direct | owner rebase assessment; preserve |
| `codex/task-editor-qc-8048-20261022` / `f2570f3e70f58f65212e8b2853edd1c7ca09a648` | 1 | 1 path; client/src 1 | C:/Users/LIN SHIH WEI/.codex/worktrees/task-editor-qc-8048-20261022/LibreChat (0 / 0) | D5 working owner; direct commit command receipt pending | owner delivery under verification |
| `codex/task-runtime-release-candidate-20261020` / `890237ceb8d35257ce43fa317fdb934832f22ad6` | 51 | 229 paths; packages/api 66; client/src 57; packages/data-provider 45 | none registered | mixed historical contributors; tip unproven | mixed / preserve |
| `codex/voice-playback-turn-correlation` / `3f17d72445cd41423c130aecea51866ba092151e` | 1 | 2 paths; client/src 2 | C:/Users/LIN SHIH WEI/.codex/worktrees/voice-latency-investigation/LibreChat (0 / 1) | no direct tip-owner evidence | duplicate patch of batch-recovery; owner unproven |
| `codex/voice-startup-timing-20261021` / `b0c205c0e9268a9d5502bb2991588400ad21d306` | 2 | 11 paths; api/server 8; packages/api 3 | C:/Users/LIN SHIH WEI/.codex/worktrees/voice-startup-timing/LibreChat (6573 / 19) | no direct tip-owner evidence | dirty worktree / preserve |
| `codex/whatsapp-composer-action-20261022` / `d7816358e8d1435c863259b114817dac4c618546` | 1 | 6 paths; client/src 6 | C:/Users/LIN SHIH WEI/.codex/worktrees/enter-send-ui/LibreChat (0 / 0) | D5: d7816358e8 direct | owner assessment pending |

Dirty count includes tracked and ordinary untracked Git status entries. Ignored count is `git status --ignored=matching` top-level entries, **not** a count of files beneath ignored directories. The 6,573-entry voice-startup worktree and 12-entry client-primitives worktree must not be cleaned or cherry-picked as-is. Unregistered branches have no currently registered Git worktree; historical attachments may exist.

## Exact branch-to-commit mapping

Every ID below has a full SHA, subject, and changed-path listing in the commit catalog. Shared IDs recur in multiple refs and must not be assigned to each ref's tip owner.

- `codex/action-log-crs-v1-20261022` (+1; 0 shared IDs): `79b608dd91`
- `codex/agent-startup-readiness` (+4; 0 shared IDs): `147aa29807` `ab8dc9d3d2` `9f1fae7afb` `d604a87d80`
- `codex/archive-whatsapp-paired-candidate-20261016` (+22; 0 shared IDs): `da23bc95f8` `8b192c3576` `4cc9d41bfe` `5f8f026e87` `8b7aac9677` `d051427caf` `0d83d0f311` `a7ebaaddc2` `02c78c60d1` `96b68f33f3` `0a2f5044f0` `9607219c75` `166535c8c5` `dfcd7b85b7` `6fb144df96` `b13c369490` `b2e1710adf` `5c9d2b243b` `247fcee418` `40e18f5a43` `99bcad24d7` `1b0788f427`
- `codex/batch-integration-recovery-20261021` (+1; 0 shared IDs): `60cdcdff68`
- `codex/client-primitives-unified-20261019` (+6; 6 shared IDs): `b07d89ced7` `85181da862` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5`
- `codex/composer-diagnostic-candidate-526f33e1` (+51; 50 shared IDs): `b07d89ced7` `85181da862` `39e28e70eb` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `89ef3e60b6` `994c31861a` `399a817ddf` `a510de9450` `a7c2ddda24` `a0e80ffbec` `b8ba5076da` `5ed0b43106` `bf81c4f447` `ca2b34fb48` `ca9afa1ca7` `eb788901bb` `6b6345c06e` `142829f1d1` `659acf8ba3` `abe70b8173` `3622e02177` `cd2a2e530e` `a7b198392c` `35c80c7e1b` `8622c04cee` `c329116d7d` `529d3d1553` `1aa67761ac` `cc9a248dde` `e183106ead` `5945892cd4` `377d3009e8` `d2f6428323` `a2288bc757` `ef3a63332e` `65e6c92e28` `e3c34bb42c` `5e36062ff3` `c8f030e2c8` `9d1ee7c00b` `5270c4d0f2` `3abfb83679` `95dc9cc571` `184fb964ea` `60520bfa96` `12e2eb45bd` `5c57734d7a` `23e5dc323b`
- `codex/composer-diagnostics-20261020` (+2; 0 shared IDs): `f81dbd1cef` `6955b3257b`
- `codex/composer-protection` (+5; 0 shared IDs): `4fd03b4887` `e37f409f7f` `28b44aaaea` `e8a1278dac` `912ce61066`
- `codex/context-evidence-20261020` (+57; 50 shared IDs): `b07d89ced7` `85181da862` `39e28e70eb` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `89ef3e60b6` `994c31861a` `399a817ddf` `a510de9450` `a7c2ddda24` `a0e80ffbec` `b8ba5076da` `5ed0b43106` `bf81c4f447` `ca2b34fb48` `ca9afa1ca7` `eb788901bb` `6b6345c06e` `142829f1d1` `659acf8ba3` `abe70b8173` `3622e02177` `cd2a2e530e` `a7b198392c` `35c80c7e1b` `8622c04cee` `c329116d7d` `529d3d1553` `1aa67761ac` `cc9a248dde` `e183106ead` `5945892cd4` `377d3009e8` `d2f6428323` `a2288bc757` `ef3a63332e` `65e6c92e28` `e3c34bb42c` `5e36062ff3` `c8f030e2c8` `9d1ee7c00b` `5270c4d0f2` `3abfb83679` `95dc9cc571` `184fb964ea` `60520bfa96` `12e2eb45bd` `5c57734d7a` `c477fd2894` `63817ac651` `7ea3beb57a` `486c2baa9f` `f9d174cfac` `1f8127396b` `0f29c55fd6`
- `codex/leaf-mainline-reconciliation-20261018` (+7; 0 shared IDs): `063677c722` `266d6dc470` `0bc5f1767e` `246ee28067` `8662584fc6` `4d5b13c2b6` `2e639a18a6`
- `codex/leaf-sidebar-icons` (+13; 13 shared IDs): `b07d89ced7` `85181da862` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `a7c2ddda24` `a0e80ffbec` `b8ba5076da` `5ed0b43106` `bf81c4f447` `ca2b34fb48` `ca9afa1ca7`
- `codex/leaf-unified-main-integration-20261018` (+38; 38 shared IDs): `b07d89ced7` `85181da862` `39e28e70eb` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `89ef3e60b6` `994c31861a` `399a817ddf` `a510de9450` `a7c2ddda24` `a0e80ffbec` `b8ba5076da` `5ed0b43106` `bf81c4f447` `ca2b34fb48` `ca9afa1ca7` `eb788901bb` `6b6345c06e` `142829f1d1` `659acf8ba3` `abe70b8173` `3622e02177` `cd2a2e530e` `a7b198392c` `35c80c7e1b` `8622c04cee` `c329116d7d` `529d3d1553` `1aa67761ac` `cc9a248dde` `e183106ead` `5945892cd4` `377d3009e8` `d2f6428323` `a2288bc757` `ef3a63332e`
- `codex/native-mic-stt-fix` (+1; 0 shared IDs): `c705e9eb74`
- `codex/notebook-todo-data-schemas-20261019` (+8; 6 shared IDs): `b07d89ced7` `85181da862` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `4d6f3f2881` `8797cb1941`
- `codex/p2-chat-cache-window` (+1; 0 shared IDs): `e519d2eac3`
- `codex/p2-latest-page-followup` (+1; 0 shared IDs): `fbc70cfd35`
- `codex/runtime-release-operations-20261019` (+50; 50 shared IDs): `b07d89ced7` `85181da862` `39e28e70eb` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `89ef3e60b6` `994c31861a` `399a817ddf` `a510de9450` `a7c2ddda24` `a0e80ffbec` `b8ba5076da` `5ed0b43106` `bf81c4f447` `ca2b34fb48` `ca9afa1ca7` `eb788901bb` `6b6345c06e` `142829f1d1` `659acf8ba3` `abe70b8173` `3622e02177` `cd2a2e530e` `a7b198392c` `35c80c7e1b` `8622c04cee` `c329116d7d` `529d3d1553` `1aa67761ac` `cc9a248dde` `e183106ead` `5945892cd4` `377d3009e8` `d2f6428323` `a2288bc757` `ef3a63332e` `65e6c92e28` `e3c34bb42c` `5e36062ff3` `c8f030e2c8` `9d1ee7c00b` `5270c4d0f2` `3abfb83679` `95dc9cc571` `184fb964ea` `60520bfa96` `12e2eb45bd` `5c57734d7a`
- `codex/schedules-api-batch-20261019` (+7; 6 shared IDs): `b07d89ced7` `85181da862` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `414e6aaa6a`
- `codex/sop-wiki-docs-independent-20261019` (+12; 11 shared IDs): `b07d89ced7` `85181da862` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `a7c2ddda24` `a0e80ffbec` `b8ba5076da` `5ed0b43106` `bf81c4f447` `2762254a50`
- `codex/task-editor-qc-fix-20261022` (+2; 0 shared IDs): `2288cc8770` `e51a809f90`
- `codex/task-editor-qc-8048-20261022` (+1; 0 shared IDs): `f2570f3e70`
- `codex/task-runtime-release-candidate-20261020` (+51; 50 shared IDs): `b07d89ced7` `85181da862` `39e28e70eb` `948ee63ec6` `dc892cb5a2` `e5782f63d4` `48cf65a4a5` `89ef3e60b6` `994c31861a` `399a817ddf` `a510de9450` `a7c2ddda24` `a0e80ffbec` `b8ba5076da` `5ed0b43106` `bf81c4f447` `ca2b34fb48` `ca9afa1ca7` `eb788901bb` `6b6345c06e` `142829f1d1` `659acf8ba3` `abe70b8173` `3622e02177` `cd2a2e530e` `a7b198392c` `35c80c7e1b` `8622c04cee` `c329116d7d` `529d3d1553` `1aa67761ac` `cc9a248dde` `e183106ead` `5945892cd4` `377d3009e8` `d2f6428323` `a2288bc757` `ef3a63332e` `65e6c92e28` `e3c34bb42c` `5e36062ff3` `c8f030e2c8` `9d1ee7c00b` `5270c4d0f2` `3abfb83679` `95dc9cc571` `184fb964ea` `60520bfa96` `12e2eb45bd` `5c57734d7a` `890237ceb8`
- `codex/voice-playback-turn-correlation` (+1; 0 shared IDs): `3f17d72445`
- `codex/voice-startup-timing-20261021` (+2; 0 shared IDs): `74b3069640` `9f4fe50424`
- `codex/whatsapp-composer-action-20261022` (+1; 0 shared IDs): `d7816358e8`

## Commit catalog and path scope

The companion [exact path ledger](branch-owner-commit-paths-20261022.tsv) lists every changed path for each SHA. Subjects below are Git data, not instructions. `owner` appears only for direct rollout evidence. Path count refers to this commit, not branch union.

| Full commit SHA | Subject | Paths | Direct owner evidence |
|---|---|---:|---|
| `79b608dd915c3a77b8b78edb918d53d3455ec0ba` | feat: add Action Log and CRS policy governance | 39 | WA rollout line 74658 |
| `147aa29807523686db05aaaffac12a75d1fc5946` | 🛋️ feat: Open Subagents Directly from Background Tasks (#17020) | 24 |  |
| `ab8dc9d3d2b8dfa2e750f7a5b9c6a88dbf9bb43e` | 🕶️ fix: Keep Temporary Chats Out of Langfuse (#17202) | 25 |  |
| `9f1fae7afbe84e45c3511a2b3943dfec760706d4` | 🗑️ test: Run useIsActiveItem Spec Under jsdom So GC Cannot Drop the Observer (#17199) | 1 |  |
| `d604a87d8084e1674b4c7b0543f0a1d498ef0e6d` | "perf-instrument-agent-startup-subphases" | 5 | F rollout line 177118 |
| `da23bc95f8dcac63f22858bcc65d1c1809edaee4` | fix(runtime): add explicit local cooperative shutdown mode | 3 |  |
| `8b192c35761ba5231daada6052e46ad318ad06ca` | fix(runtime): observe exact-container cooperative stops without force | 2 |  |
| `4cc9d41bfe7044c159c04de9addf6669c77eef6d` | fix(runtime): require explicit TERM and reject empty stop subsets | 2 |  |
| `5f8f026e87e6e17e5333d1235172573adbcd1b89` | test(release): snapshot missing API source modules for clean build | 84 |  |
| `8b7aac9677ed2cc67086eccdda5217c3cc32348b` | test(release): include missing voice modules for build trial | 9 |  |
| `d051427caf28970ff9c266307cc69fb6aebdf5c5` | test(release): include missing data-provider modules for build trial | 10 |  |
| `0d83d0f3112f9652aabf3447218d4c7213f09655` | fix(runtime): verify clean container exit before marking stop complete | 2 |  |
| `a7ebaaddc23dbe4bce293339c57ca2a6e6aca158` | fix(release): include native conversation compensation required by runtime | 1 |  |
| `02c78c60d11302193c852feae0eb70aa0e05b664` | test(release): include editor modules for clean frontend build trial | 4 |  |
| `96b68f33f356e22395b63483aa78b5bf1d431509` | test(release): include editor refresh lifecycle for build trial | 1 |  |
| `0a2f5044f000cc6e08c3ec4b0f1def02b672369b` | test(release): export auth lifetime used by editor session | 2 |  |
| `9607219c7501f0bc34f82df62d1ce73800e25c5a` | feat(whatsapp): add offline inventory and source fingerprint receipts | 8 |  |
| `166535c8c58419121de48f79a6eede89896345c2` | feat(whatsapp): freeze typed company-line host integration | 4 | WA rollout line 653 |
| `dfcd7b85b78571032afa7ca030b0da2a590028d7` | fix(whatsapp): retain PostgreSQL driver in production image | 2 | WA rollout line 789 |
| `6fb144df9600307a7bcf0c97764143ada315110c` | fix(build): restore deployed shared source contracts in candidate | 20 | WA rollout line 961 |
| `b13c36949073260a8167fb23e4734d1ce559c544` | fix(build): close deployed legacy route dependencies and guard test reports | 5 | WA rollout line 1004 |
| `b2e1710adf73db93977fd41c6869c7a0ccb4a951` | fix(api): retain deployed ajv runtime dependency | 2 | WA rollout line 1192 |
| `5c9d2b243b0678cc50e8daf97222bc05ca653e34` | fix(build): reject cancelled retries and gate candidate admission | 4 | WA rollout line 1467 |
| `247fcee418fa5e68d7b154c02c794f595d443666` | fix(build): fail cancelled retries with explicit review evidence | 3 | WA rollout line 1510 |
| `40e18f5a43567bb313359c23a096d945c028160e` | fix(build): integrate local refusal and remote source reservation | 6 | WA rollout line 1610 |
| `99bcad24d76ad8229317c3072e008d1f86749c5c` | fix(build): verify portable archives without assuming exporter digest | 4 | WA rollout line 1671 |
| `1b0788f427abd2284216aaf3caa17ec4c497f90c` | fix(ci): isolate private candidate from legacy image builders | 10 | WA rollout line 2077 |
| `60cdcdff680a968b77e9acf95d613a109b5e27ce` | Correlate voice playback events to turns | 2 |  |
| `b07d89ced7cc4cd6b86c4cfadb6057ab79bbadaf` | feat(data-provider): add LEAF data services | 44 |  |
| `85181da86244f21758f4895b1048f7aebcbb3793` | chore(client): normalize UI type imports | 2 |  |
| `948ee63ec6fcc936facd049c8bc3a5bc11e536b1` | test: guard JUnit output paths | 2 |  |
| `dc892cb5a251e343182c72a04943a0eed9a47447` | fix: keep login independent from profile refresh | 4 |  |
| `e5782f63d449cd70d87c48293ef585341672b46c` | fix: preserve membership cache invalidation semantics | 9 |  |
| `48cf65a4a5ef6d5f3a50f38ef40f62e69d684d62` | Revert "fix: preserve membership cache invalidation semantics" | 9 |  |
| `39e28e70eb3671f5424d26f5a9e41579cc2593c4` | assets(client): add verified LEAF logo | 2 |  |
| `89ef3e60b6f762489ac845b8c2ae6324813856e8` | feat(leaf): add access foundation control plane | 14 |  |
| `994c31861afb49478998f3a0899999ac09cdc78a` | fix(leaf): reject blank access identities | 2 |  |
| `399a817ddf752dcefe5f888236b4fd9003620767` | fix(leaf): fail closed on malformed permission requests | 2 |  |
| `a510de945058ff6517fdd629a53f95a6b4e37d57` | fix(ci): fail cancelled Docker retries without restarting builds | 2 |  |
| `a7c2ddda24aaeccf451fa406a36c23efde574f8c` | feat(data-schemas): add Notebook and To-Do persistence schema foundation | 11 |  |
| `a0e80ffbec84dcc382fe3f14379d55f832440fcf` | fix(data-schemas): align Notebook and To-Do record contracts | 2 |  |
| `b8ba5076daa08356819ff521688fd6bc64f6247e` | chore(data-schemas): align registry export ordering | 2 |  |
| `5ed0b43106ee6393b4a7e55fc26e8d462131565e` | fix(data-schemas): validate daily-log provenance | 2 |  |
| `bf81c4f447d263f43b425ca62d188984b6ae545d` | fix(leaf): preserve access on profile-only login | 5 |  |
| `ca2b34fb488390bad4307af5232028ab5ecb1521` | docs: submit LEAF login and PMS work-order notes | 2 |  |
| `ca9afa1ca7126a9dc1901715a9be0d6a08d1b1ef` | Add WhatsApp source dependency files | 7 |  |
| `eb788901bbc71f9e1ab99e311155116b7b803f80` | feat(client): brand sidebar model icons with LEAF | 10 | G rollout line 33012 |
| `6b6345c06e2d7de773606cdd872a062ea10ac97d` | docs: preserve RiverChat module notes in unified tree | 13 |  |
| `142829f1d1d7b4feaae8090a989e9af955810758` | test(voice): align cancellation harness with application providers | 1 |  |
| `659acf8ba3ec0fb900e02644d869d39837d998e8` | fix(types): reconcile provider imports and cache test contracts | 4 |  |
| `abe70b817337c62bd27b3187100cd4252c58da61` | fix(integration): reconcile typed boundaries and startup test isolation | 7 |  |
| `3622e0217780cdc897648618af7b03fc90164414` | fix(whatsapp): require canonical claimed sources and valid message identities | 12 |  |
| `cd2a2e530ec4b2ef7667e61af44d3a4af230516a` | test(startup): await readiness and drain initialization before teardown | 1 |  |
| `a7b198392ce30927ce68a1adfaa029e720263c0c` | test(admin): supply current auth configuration dependencies | 1 |  |
| `35c80c7e1b838a292795df8067e7cfba5f8f6f65` | fix(chat): align submission fixtures and explicit steering return paths | 5 |  |
| `8622c04cee19915ca0b8380de66888f971561c83` | fix(chat): preserve generation identity on missing-stream completion | 3 |  |
| `c329116d7d64a4668ce58c1b8797bd433ae42959` | test(whatsapp): isolate persistent send state | 1 |  |
| `529d3d1553760c7dc68dc29d83ad8ea49a18890b` | fix(chat): fence SSE refresh to its originating login lifetime | 3 |  |
| `1aa67761accec999555a6ed5bad512311cb129bb` | fix(chat): retire only replaced voice turns and verify resumable SSE contracts | 2 |  |
| `cc9a248ddeb9f007cf7326b968a1f2f348711687` | test(chat): complete required fields in retained voice-turn fixture | 1 |  |
| `e183106eadf1002ccad02669bd6db20ecc2177d3` | fix(runtime): isolate optional voice startup and trace clean release builds | 9 |  |
| `5945892cd4ef73687091a2426256c38f25b1d0cf` | fix(whatsapp): preserve explicit summary opt-in during startup | 2 |  |
| `377d3009e8122c7678d82c08b624b4f1d0fee6b5` | fix(agents): accept string provider membership checks without narrowing custom names | 1 |  |
| `d2f6428323f4cc14209676c78b1a1b4c1747e8a6` | test(whatsapp): align real postgres fixtures with source JID and chat ordering contracts | 1 |  |
| `a2288bc757e00dfaa7cb6077cf616c1c20809937` | fix(runtime): initialize launcher state for strict maintenance callers | 2 |  |
| `ef3a63332ee339c4a24623f6f326647665c8e3ac` | fix(runtime): treat absent optional compose mounts as an empty set | 2 |  |
| `65e6c92e28031971a98c00df194efa7f3f30ea88` | fix(backup): recognize exact reviewed Codex runtime provenance without relaxing writer fencing | 3 |  |
| `e3c34bb42ca75305208c5e2b2da3925393ce4ca0` | fix(runtime): safely reuse verified image pin backups | 2 |  |
| `5e36062ff3b33b3bc4c9bb980bd63b34d7d07c84` | fix(chat): preserve authorized composer state through startup and navigation | 11 |  |
| `c8f030e2c83dd97e13c9a4f9e4532cb491e0262f` | test(chat): infer the actual WebCrypto key type in startup regression | 1 |  |
| `9d1ee7c00b92b627d5032caf10d2eee166159702` | fix(auth): preserve verified user identity in refresh responses | 2 |  |
| `5270c4d0f260c08a8ca5e779f2c07b98ffdbe7c7` | fix(voice): restore discoverable settings in active composer | 4 |  |
| `3abfb836797c56d8a2c03706c0b2e50e801c9697` | Restore compact attachment and voice tools menus | 6 |  |
| `95dc9cc571dfdec90ecc5b7da2f067aec0b01a21` | Fix voice submission ownership and cleanup retries; clarify WhatsApp sync failures | 15 |  |
| `184fb964ead5f39ced66a67392e6d2726c2af19b` | fix(whatsapp): accept outgoing group history sender | 4 |  |
| `60520bfa968a3388568ca1455d764b19c0f1ac3d` | fix: restore composer recovery and relocate WhatsApp approval history | 15 |  |
| `12e2eb45bd226b5f18808c244107444b9033881b` | fix: remove voice overlays and canonicalize source device senders | 4 |  |
| `5c57734d7acb7356c3b6ff11d75ad711eae1c641` | feat: record bounded microphone sender diagnostics | 4 |  |
| `23e5dc323b9bfe5d7a82e5637dc68c34b2cb7a28` | Add composer gating diagnostics | 2 |  |
| `f81dbd1cefb47fa3ee57337318c26485ffea3633` | fix(chat): expose bounded composer diagnostics | 2 |  |
| `6955b3257b66f741ff90ecd04b026d8b40a5a1d9` | test(chat): model missing user key in composer diagnostics | 1 |  |
| `4fd03b4887cf6c4fe958b59dabdc075784531f45` | fix: restore account-bound composer recovery and draft guards | 8 |  |
| `e37f409f7fdbec1cb6975643ad8d053852df2ce5` | test: align composer fixtures with submission and file contracts | 2 |  |
| `28b44aaaea2cb97cd14aa4044bd151f478a9642d` | style: sort composer test type imports | 1 |  |
| `e8a1278dacbebda7cce3010c3a48a7e3c96d6140` | fix(chat): expose retained composer conflict recovery in chat | 2 |  |
| `912ce6106693ace45d2ebc9fe582ad168596be00` | fix(chat): preserve conflicted drafts during new-chat navigation | 7 | C rollout line 17684 |
| `c477fd2894875a43cb28a2fc586f8480bed482b3` | docs(context): record source chain and executable live acceptance gates | 1 | C rollout line 9862 |
| `63817ac651d05940e5558df33dbb29fc6eeae0b4` | test(agents): type existing discovery definition against SDK contract | 1 | C rollout line 10482 |
| `7ea3beb57aab72f8957555966b67cdc89baa6773` | chore(context): preserve current formal WhatsApp source in integration | 5 |  |
| `486c2baa9f861c7bf5b6c35f70f48a8b55c3ac2d` | docs(context): pin latest overlay and behavioral acceptance gates | 2 | C rollout line 11213 |
| `f9d174cfac1133496da9a5246de62d883c6578ff` | docs(context): record immutable candidate and preserved integration evidence | 6 | C rollout line 11308 |
| `1f8127396b94fe3c10d4f87f828b276b219aaec1` | docs: record partial live continuity acceptance and blockers | 1 | C rollout line 11999 |
| `0f29c55fd6410c53d280530f1fb5a572674b12d1` | docs: record Task-only release chat and WhatsApp smoke checks | 1 | C rollout line 12256 |
| `063677c722702287083836489dcbf87966097c4c` | docs: finalize runtime and E2E integration batch | 9 |  |
| `266d6dc470fbf1381c8706ad535fb24cbfe2bde9` | fix: validate work order requests and auth lifecycle | 4 |  |
| `0bc5f1767e123ed72d062b42dd4c79b34e36b730` | fix: preserve membership cache invalidation semantics | 9 |  |
| `246ee28067d212f44dbd2059dc669cb5ed047a89` | fix: keep login independent from profile refresh | 4 |  |
| `8662584fc6f05b693976e2dc65ccc9eb58475c39` | feat: integrate LEAF platform API modules | 126 |  |
| `4d5b13c2b6907e8aadd386533f9750b293db1d5b` | test: guard JUnit output paths | 2 |  |
| `2e639a18a64fb90e48c55b5fc2fe550ecd128508` | fix: support monthly schedule cadence | 6 |  |
| `c705e9eb746f0cd067facaccf4df0d347c031ab4` | Keep composer usable during voice capture | 21 |  |
| `4d6f3f2881057e3892519b4bc0ea2a75b04e26d7` | feat(data-schemas): add Notebook and To-Do persistence schema foundation | 11 |  |
| `8797cb1941692cbdf45ba3c7a56d17c95032d02c` | fix(data-schemas): align Notebook and To-Do record contracts | 2 |  |
| `e519d2eac37edd5aeddd38ba47ed932340ce64e0` | feat(chat): add return to latest message page | 8 | F rollout line 173438/173504 |
| `fbc70cfd358d4132dd613389f07465bc6ff66937` | feat(chat): return to latest message page | 8 | F rollout line 173668 |
| `414e6aaa6ad773b346f82ee284927266dd86a52a` | fix(schedules): support monthly cadence and await shutdown | 14 |  |
| `2762254a50b3346308eced2423ce5899ca7f28ec` | docs: submit LEAF login and PMS work-order notes | 2 |  |
| `2288cc87707773ce5edeb05e437623459e7b8175` | feat(leaf): add work editor translations | 1 | D5 rollout line 9802 |
| `e51a809f907d1528c3726ba5207afb2f2ad52ae8` | test(leaf): fix work editor interaction fixtures | 1 | D5 rollout line 15306 |
| `f2570f3e70f58f65212e8b2853edd1c7ca09a648` | test(leaf): fix work editor interaction fixtures | 1 | D5 current owner worktree; direct rollout receipt pending |
| `890237ceb8d35257ce43fa317fdb934832f22ad6` | fix(leaf): refresh task source in runtime candidate | 10 |  |
| `3f17d72445cd41423c130aecea51866ba092151e` | Correlate voice playback events to turns | 2 |  |
| `74b306964098099da25106c3807a624b2d7fc99c` | perf(agents): skip disabled memory permission lookup | 2 |  |
| `9f4fe50424b8f2d6ae332534194ba75165a22487` | perf(agents): overlap independent startup work | 10 |  |
| `d7816358e8d1435c863259b114817dac4c618546` | Improve WhatsApp composer actions | 6 | D5 rollout line 695 |

## Cross-branch interpretation and next gate

- The three `agent-startup-readiness` ancestors `147aa29807`, `ab8dc9d3d2`, and `9f1fae7afb` are upstream LibreChat PR commits (#17020, #17202, #17199); do not assign them to F or count them as LEAF work.
- `60cdcdff68` and `3f17d72445` have identical stable patch IDs; the two refs are one patch candidate, not two features. Original submitting owner remains unproven.
- `e519d2eac3` and `fbc70cfd35` are overlapping P2 implementations. F must select the needed version against the current candidate before any integration.
- G reviewed `eb788901bb` (a source commit in other retired carriers): candidate `73cba10e402364c3e5108e0040ff80993a82b1da` is an ancestor of 8048 and carries the equivalent icon behavior; G reports only five test-description line differences across the source commit's ten paths. No duplicate submission is needed. This does **not** classify or retire `codex/leaf-sidebar-icons` / `ca9afa1ca7`.
- Mixed carrier refs contain imported/shared commits. Only directly proven owner commits were routed back to WA, F, C, G, and D5; the rest remain preserved. No branch was marked fully owned merely because its tip was proven.
- For each delivered small batch require exact SHA/parent/paths, clean source status, focused test and typecheck receipts, and an explicit no-submit reason for superseded/non-owned content. Integration, recovery-ref creation, alias retirement, and managed archive belong to the coordinator after verification; none were done here.

## Owner contact / response ledger

| Original window | Request on candidate 8048 | Response at refresh | Next gate |
|---|---|---|---|
| WA `01a14051-e0af-7ab1-8c62-02e93a68a834` | 79b608dd91 and 10 direct archive commits; split by feature, exact SHA/parent/paths/tests or no-submit reason | Responded about a separate WhatsApp candidate; **no explicit acceptance or test receipts for action-log/archive split** | pending owner answer; preserve carriers |
| F `01a11773-3e6b-7d81-bb08-cc816894abb3` | d604a87d80; select one P2 version e519d2eac3/fbc70cfd35; exclude three upstream commits | no branch-specific accept/decline receipt yet | pending owner answer |
| C `01a1151f-5224-7573-9969-c813a5fd3f3f` | 912ce61066 and six direct context commits; split only owned functionality | P3/P4 batch completed separately; old composer/context split not yet accepted | pending owner answer |
| G `01a115b0-1a05-7f41-b277-0463c0494639` | eb788901bb icon source; determine need against 8048 | declined duplicate submit: candidate ancestor 73cba10e4 has equivalent feature; did not audit ca9afa1 carrier | no-submit for eb; ca9afa1 remains unowned/preserved |
| D5 `01a15f18-728d-79f0-9036-7b91b8bc8c32` | e51a809f90/2288cc8770 editor fixtures/translation and d7816358e8 WhatsApp composer | no-submit for WhatsApp composer: candidate already has equivalent Send/microphone/Enter behavior. Editor fixture rebase is f2570f3e70, parent 8048, one test path, clean; `git show --check` passes. Focused Jest not run because candidate lacks packages/chat/dist/index.cjs; tsc not run (spec is excluded by packages/client config). D5 reported limitation directly to BB. | BB to decide integration/test runner; no old whole-branch cherry-pick |

Sent requests are **not** owner acceptance. No branch alias or source worktree was retired by this inventory task.
