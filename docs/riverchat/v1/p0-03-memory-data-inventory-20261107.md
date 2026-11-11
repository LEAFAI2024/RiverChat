# P0-3 memory data inventory and migration boundary — 2026-11-07

> **Scope correction (2026-11-10):** The user confirmed that the current work uses local synthetic/test data only; no production/customer corpus exists for this phase. Real-data inventory and migration are deferred and are not blockers for the local foundation or AWS test-candidate preparation. The source-specific backup findings below are a historical snapshot of LibreChat `0845b232` and MemoryCore `65db736`; do not apply those implementation findings to the newer MemoryCore source without checking its current tests.

## Source verification snapshot — 2026-11-10

- MemoryCore source commit `c93ef5e622eefdd5f66f8e632fc8f4a5bcde8e31`: `src/gateway/runtime-backup.test.ts` and `src/utils/backup.test.ts` passed **31/31** in the isolated offline runner `riverchat-memorycore-test:6cc711c`.
- The tests cover recursive directory content, SQLite database/WAL backup and restore, synthetic L0/L1 data, profile/scene data, status reporting, degraded-state gates, and restored-content hash equality. Source was mounted read-only; the runner had no network and no persistent volume.
- This is current-source test evidence only. It does not prove Redis queue recovery, volatile worker/session state recovery, cross-host recovery, an AWS restore, or live service data recovery. The live synthetic gateway snapshot remains `degraded` with `volatile_local_state_not_in_snapshot`.
- The current local scope has synthetic data only. No production data was inspected, copied, or migrated; no real-data migration design is required to close this local-data sub-scope.

## Result

**Source-level inventory and safe migration procedure: documented. P0-3 overall: not closed.** No production or customer database was queried, exported, copied, migrated, or deleted. Live record counts, actual service data-directory contents, backup freshness, and a restore rehearsal remain unverified; they are required before any real-data migration.

The historical inventory is based on the selected RiverChat tree at `0845b2322232d78e2fd57ed7709bca868b5298cc` and the read-only Tencent MemoryCore checkout at `65db736`. It describes code contracts, not a live tenant's records or configuration. The dated current-source verification above supersedes the old MemoryCore `BackupManager` implementation observations where they differ.

## Data ownership and disposition

| Existing data | Current owner and source | Lifecycle and migration disposition |
|---|---|---|
| LibreChat native Memory | Mongo `MemoryEntry`; `userId`, optional `tenantId`, optional `agentId`, key/value. | User-owned preference/profile memory. Existing rows have no source reference or revision history in this schema. Keep the existing collection as source of truth; do not bulk-copy into MemoryCore until each row can be safely classified and the owner scope is confirmed. Per-user deletion exists. |
| My Notes | Mongo `Notebook`; `user`, optional `tenantId`, `kind=note`, manual/chat source reference, category path, edit history. | User-owned authored content. Archive is reversible; explicit delete physically removes the selected record. Keep in Notebook; MemoryCore may reference only when a separately authorized integration defines source and revocation behavior. |
| Daily Log | Same `Notebook` collection, `kind=daily_log`, activity source with validated provenance; generated from eligible source records. | Derived daily record, not an independent source of truth. Keep source references and verify them on read/rebuild. Do not duplicate the entire log into MemoryCore; a source withdrawal must invalidate any derived content that includes it. |
| To-Do | Mongo `leaf_todos`; `user`/tenant, status, schedule, source reference, optional Group/Task/Subtask/Work Order links. | Operational work/action, not personal long-term memory. Keep in To-Do and its linked work system; exclude from memory migration. A memory may point to a To-Do but must not replace its status or schedule. |
| Chat history | Mongo Conversation/Message records, owner and tenant scoped. | Original conversation source. MemoryCore capture metadata stores source message IDs, content hash, idempotency and queue state; the worker re-reads eligible source messages before sending them. The MemoryCore service stores L0 raw conversation files and derived L1–L3 records/profile data separately. Keep chat history as the source; do not move or delete it as part of memory migration. |
| MemoryCore identity and capture metadata | RiverChat Mongo `MemoryCoreOwner`, `MemoryCoreCapture`, and `MemoryCoreBudget`; scoped by deployment, tenant, user and generation. | Control/queue metadata, not the remote memory corpus. It is not a substitute for remote backup or deletion verification. |
| Shared project/work context | Existing Task/Work Order and Group systems. Current RiverChat MemoryCore namespace maps tenant + user + generation to a private agent identity. | Shared work remains in the authorized work system. The inspected namespace is per-user; do not infer a shared-project memory mapping or migrate shared records into a private namespace. |

## Retention, correction, deletion, and backups

- Native Memory has per-user/key deletion but no source-version or retention policy in the inspected schema. Do not invent a retention period.
- Notebook records are owner-scoped; edited values are appended to a history array (the inspected schema does not establish a size bound). Archive hides a note; delete removes the record. Daily Log source validation is separate from physical deletion of its source.
- To-Do records have lifecycle statuses and explicit user deletion; no automatic retention period was established in this source review.
- MemoryCore L0/L1 cleanup is disabled by default when `capture.l0l1RetentionDays` is absent/zero; a value under 3 days is ignored unless aggressive cleanup is enabled. The config exposes persona/scene backup counts (defaults 3 and 10) and the repository includes a rolling backup utility. These code defaults do **not** prove the deployed service has cleanup enabled, backups running, or recoverable backup files.
- The inspected `BackupManager` is not a whole-service or database backup. Its call sites back up only one persona file and the regular files directly inside `scene_blocks/`; nested directories are skipped. Both local backup call sites are bypassed when the `StorageAdapter`/COS service mode is active, where source comments assign snapshots to the storage backend, but this source review found no evidence of an implemented or verified backend snapshot/restore path.
- If the persona source-file access or scene source-directory listing fails, the backup utility returns without creating a backup and without returning a status to its caller; a call to the utility therefore does not prove that a backup was produced. Errors during later copy/write steps can still throw.
- On local scene-extraction failure, `restoreLatestDirectory` recursively removes the destination `scene_blocks/` directory before copying back regular files from the latest backup. That backup itself is shallow. A restore failure is logged as non-fatal and the original LLM failure is returned; this preserves the original failure signal, but does not establish that data was recovered. Persona generation has a pre-run single-file backup, but this source review found no corresponding persona restore call.
- Actual MemoryCore service data path, active retention values, backup files/timestamps/checksums, a non-destructive isolated restore rehearsal, and post-restore withdrawal reapplication were not inspected. No rollback or recoverability claim is made.

## Safe migration procedure (not executed)

1. Keep each existing source system authoritative. Do not bulk import chat, Notes, Daily Logs, To-Dos, Tasks or Work Orders into MemoryCore.
2. Before any real-data operation, use an approved read-only inventory to count records by tenant/user/source/kind/status only; do not export content. Identify missing owner, tenant, source, and generation fields separately. Quarantine ambiguous rows; never assign them to a guessed user or global scope.
3. Verify complete, access-controlled snapshots of the RiverChat database and the full MemoryCore data store (including SQLite/vector data, raw L0/L1 files, derived profiles, metadata, queues/checkpoints, and applicable object storage); record checksums and timestamps; rehearse restore in an isolated environment without invoking the destructive scene-directory restore against live data. Confirm deletion/withdrawal markers are reapplied before restored data is searchable.
4. Validate the mapping with synthetic users and synthetic records first. For any later approved migration, use an idempotent, per-owner batch with before/after counts and source references; keep source data intact and allow rollback by disabling the new read path and restoring the previous generation/configuration.
5. Only after explicit data-scope approval and passing isolation, deletion, retry, backup-restore, and cost gates may private MemoryCore reads/writes be enabled for a limited test scope. This document does not grant that approval.

## Remaining P0-3 evidence

- **Deferred:** production/customer row-count inventory and migration mapping. The user confirmed there is no production corpus for this phase; do not block the local foundation on data that does not exist.
- For the local synthetic scope: the 2026-11-07 isolated Mongo snapshot found `conversations` 1 record/1 user scope, `messages` 12 records/1 user scope, and `memoryentries`, `notebooks`, `leaf_todos`, `memorycoreowners`, `memorycorecaptures`, and `memorycorebudgets` each 0 records. Counts only; this is not an inventory of a remote MemoryCore corpus.
- **Still open for AWS runtime readiness:** verify the selected MemoryCore deployment's actual SQLite path/config and prove the complete runtime state backup/restore boundary, including queue/worker state. The current source tests do not satisfy this runtime check.
- Confirmation of current retention/cleanup settings and deletion/withdrawal behavior across native, derived, queue, and restored data.

The 33100 Compose stack is an isolated RiverChat test stack and its API image revision is `5b3f05e97328e7b12f7d515f3427e6e28905ca96`, not the candidate source revision. In the sampled API container, a name-only environment-variable check found no Memory/Tencent/retention/COS/storage keys; a local Docker inventory found no active MemoryCore/Tencent service container and no volume name matching `memory`, `tdai`, `tencent`, or `core`. BB2 separately checked the currently running local Docker containers and shared module registry and found no approved isolated MemoryCore service or owner recorded there. The MemoryCore deployment README says the SQLite store is held in a Docker named volume, but the local volume-name check cannot rule out a custom-named volume or remote deployment. These limited local/registry observations do not identify the actual MemoryCore deployment or its data path. The Mongo bind-mounted data was not modified. The stack has not been replaced or restarted because BB2 has not confirmed that all windows have released it.

A local search of MemoryCore deployment configuration found a checked-in `.env.example`, deployment scripts, and `MemoryCore/docker-compose.local-mongo.yaml`. That Compose file is explicitly a local Mongo configuration (`STORE_MODE=mongodb`), not the selected SQLite deployment, and is not evidence that it is running or contains the deployed memory corpus. Its example volumes must not be treated as the actual SQLite path or backup.

Until those are available, the classification and procedure are ready, but the current real-data corpus is **not** certified as mapped or recoverable. P0-3 remains open. This review made no P1–P4 implementation changes.

## Current synthetic runtime check — 2026-11-11

- The shared `riverchat-memorycore-test` service is configured `deployMode=standalone` and `stateBackend=local`. Its Docker volume persists files, but `LocalStateBackend` keeps tasks, pending work, timers, buffers, and session state in process memory and clears them on shutdown. The file snapshot therefore does not recover those runtime items.
- The running container has no `TDAI_RUNTIME_BACKUP_ROOT` or `TDAI_RUNTIME_BACKUP_MAX_KEEP` environment setting, and the mounted config has no backup path/retention setting; the tested shutdown snapshot helper is not enabled for this service.
- Its Compose file contains only MemoryCore; no Redis service is configured. Redis state snapshots are explicitly unsupported by `resolveRuntimeBackupConfig`. BB1/BB2 are checking ownership, use, and whether the agreed Redis Standalone test service can be integrated. No shared container or volume was changed or read for contents.
- Current checkout `2905ac765c695973f69de80b1c1b45a888d86e30`: `npm exec vitest run src/gateway/runtime-backup.test.ts` passed **12/12**. Combined backup suites passed **28/31**; the remaining 3 symlink tests failed at setup with Windows `EPERM` creating symlinks. WSL did not start (service timeout), so those platform-specific checks remain unverified here.
- **P0-3 remains open.** Synthetic file/SQLite backup and restore are covered; queue/worker/timer/buffer recovery, actual enabled backup output and restore rehearsal, and post-restore withdrawal enforcement are not proven. No production/customer data was accessed or changed.

## 2026-11-11 outbound connectivity probe

- Read-only command from the existing synthetic test container: `docker exec riverchat-memorycore-test sh -lc 'curl -sS -o /dev/null --connect-timeout 4 --max-time 6 -w "http=%{http_code} remote=%{remote_ip}\n" https://example.com'` returned HTTP 200; `remote_ip=172.66.147.243` is the resolved destination IP, not the container egress IP.
- This proves HTTPS reachability to `example.com` at probe time; it does not prove MemoryCore API, backup, or restore behavior. No credentials or application data were sent. No service/network configuration was changed.
- Compose sets bridge `enable_ip_masquerade=false`, but Docker Desktop handles outbound traffic through host-side networking; the observed result means this setting alone does not provide the README's required egress-denied condition. BB2 was asked to coordinate a host-owner decision on supported controls. Until then, this environment is not certified as egress-isolated and P0-3 remains open.
## 2026-11-11 focused source test rerun

- In the existing MemoryCore repository at `D:\LIN_RD\LEAF\Skill_Routing_Lab\TencentDB-Agent-Memory`, HEAD `f471c4268865225338a0b3d6e0767bbf67152c08`, ran `npm exec vitest run src/gateway/runtime-backup.test.ts` from `MemoryCore/`.
- Result: **1 file, 18/18 tests passed** (Vitest 4.1.11, duration 867 ms). SQLite emitted Node's experimental warning. This is a source-level focused test only; it does not prove the shared service has backup configured, nor queue/timer recovery or service-level restore.
- The repository already had untracked `MemoryCore/leaf-lab.ts` before the test; it was preserved. No source files were changed by the test. No provider call, shared volume write, service restart, or production data access occurred.

- 2026-11-11｜P0-3 Gateway 整合驗證重跑：MemoryCore HEAD `f471c4268865225338a0b3d6e0767bbf67152c08` 執行 `npm exec vitest run src/gateway/runtime-backup.test.ts src/gateway/riverchat-http.test.ts` — 2 files／25 tests 全通過，14.50s。涵蓋合成向量與 metadata 同時寫入、排空與關閉後快照、隔離目錄還原、重啟後讀回及退化快照標記。這只證明本機程式整合閉環；不證明標準容器 egress 隔離、持久 queue/timer 還原或正式服務備份已啟用。未改 MemoryCore 程式、未呼叫模型、未寫共用 volume；既有未追蹤 `MemoryCore/leaf-lab.ts` 保留。

- 2026-11-11｜P0-1 建置前檢查：未建置或拉取映像。C: 可用 22,172,852,928 bytes；Docker data VHDX 為 101,550,391,296 bytes，超過 helper 的 60 GiB 監測目標（程式只記錄 targetExceeded，不會單靠此值停止）。真正的停止預算是 min(8 GiB, C: free−20 GiB)，目前約 698 MB；兩個鎖定 base image（Node 24.16 Alpine、uv 0.9.5 Python 3.12 Alpine）本機均不存在。未清理 Docker store、未碰容器。已請 BB2 核實是否有核准的專用建置主機／儲存路徑；需先確認可用建置位置再跑。
