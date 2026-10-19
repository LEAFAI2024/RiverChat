# RiverChat resource-cap investigation and read-only receipt

Date: 2026-10-15 (Asia/Singapore)
Scope: verify MongoDB WiredTiger cache sizing and API Node old-space setting; trace the source of the startup resource gate; check for approved per-service allocations. No service was stopped, restarted, or recreated for this investigation.

> Historical point-in-time receipt. References below to the “current” image, memory, or system state mean the environment observed on 2026-10-15 (with any explicitly dated addendum), not the present runtime. The measurements do not establish today's service health or memory use.

## MongoDB read-only query

The command ran inside the existing `riverchat-mongodb-1` container. It executed only MongoDB `serverStatus` and `hostInfo` admin commands and printed only the requested numbers. No database contents or credentials were read or printed, and no authentication configuration was changed.

```powershell
docker exec riverchat-mongodb-1 mongosh --quiet --eval 'try { const s = db.adminCommand({serverStatus:1}); if (!s.ok) { print(JSON.stringify({stage:"serverStatus", code:s.code, codeName:s.codeName, errmsg:s.errmsg})); quit(1); } const h = db.adminCommand({hostInfo:1}); if (!h.ok) { print(JSON.stringify({stage:"hostInfo", code:h.code, codeName:h.codeName, errmsg:h.errmsg})); quit(1); } const c = s.wiredTiger && s.wiredTiger.cache; print(JSON.stringify({maximumBytesConfigured:String(c["maximum bytes configured"]), bytesCurrentlyInCache:String(c["bytes currently in the cache"]), memLimitMB:String(h.system.memLimitMB)})); } catch (e) { print(e.name + ": " + e.message); quit(1); }'
```

Exit code: `0`. Restricted stdout:

```json
{"maximumBytesConfigured":"16139681792","bytesCurrentlyInCache":"6916790","memLimitMB":"31809"}
```

The configured WiredTiger cache maximum is 16,139,681,792 bytes (about 15.03 GiB); its current cache use at query time was 6,916,790 bytes (about 6.60 MiB). This current cache value is not the total MongoDB container memory use. `memLimitMB=31809` is MongoDB's observed memory limit input. The uncapped container can therefore configure a much larger WiredTiger cache than the service should receive under a future approved per-service budget.

## API Node option

`infrastructure/runtime/compose.yaml` sets `NODE_OPTIONS: --max-old-space-size=4096`. The live `riverchat-api-1` container config was inspected and filtered to that single key; restricted output was:

```text
--max-old-space-size=4096
```

This sets Node's V8 old-space limit to 4 GiB. It is not a total process RSS limit or a container memory cap.

## Why the startup guard admitted uncapped containers

- `infrastructure/runtime/compose.yaml` defines five services (`api`, `web`, `admin-panel`, `mongodb`, `leaf-postgres`) with `restart: "no"`, but contains no service `mem_limit`, `cpus`, or `deploy.resources.limits` fields.
- The running containers inspected on 2026-10-15 reported `HostConfig.Memory=0` and `HostConfig.NanoCpus=0`; the root diagnostic's cgroup snapshot reported `memory.max=max` for all five.
- `scripts/start-native-runtime.ps1`'s `Assert-RuntimeResourceBudget` checks host capacity only: Docker `MemTotal >= 8320 MiB`, Docker `NCPU >= 7`, and Windows free physical memory `>= 10368 MiB`. It does not derive or apply per-container caps or check existing containers for effective limits.
- The old log text `RUNTIME_BUDGET projectMemoryMiB=8320 projectCpus=6.25` was misleading. `6.25` was only printed and was not used by the gate. Passing the gate meant total host capacity met those admission checks; it did not mean container caps were applied.
- The 10/15 startup started the existing container IDs created on 10/14; it did not recreate them. Their restart policy `no` prevents automatic restart, but does not limit memory or CPU.

## Approved allocation search

A scoped search across RiverChat resource records, runtime documentation, Compose files, and the startup helper found no approved per-service memory/CPU allocation matrix. The only 8,320 MiB / 6.25 CPU reference was the legacy startup log label; the housekeeping record describes the thresholds as inherited from an old candidate and not verified by current workload measurements. The previous runtime README claim that Compose caps the project at those values was false and has been corrected.

Therefore no per-service caps or MongoDB cache cap were invented or applied. The current WiredTiger maximum is evidence of a real configuration exposure, not an approved limit.

## 10/15 source-only correction made

The startup helper now logs `RUNTIME_HOST_CAPACITY_CHECK` with the actual Docker memory, Docker CPU, and Windows free-memory requirements and observations. This changes only the wording and fields in the gate output; it does not change the gate thresholds, apply container caps, restart services, or validate resource allocations.

The runtime README and the earlier startup record now distinguish host-capacity admission from per-container limits. The original files were backed up before editing at:

- `D:\LIN_RD\_backups\LibreChat\20261015-resource-cap-investigation\start-native-runtime.ps1.before`
- `D:\LIN_RD\_backups\LibreChat\20261015-resource-cap-investigation\runtime-README.md.before`
- `D:\LIN_RD\_backups\LibreChat\20261015-resource-cap-investigation\housekeeping-record.md.before`

## Maintenance order for actual caps

1. Keep the current services running; do not apply guessed values to the live stack.
2. Measure each service's normal and peak memory/CPU under its approved work, including the WhatsApp sync worker and representative voice integration load where needed. Keep API, MongoDB, PostgreSQL, web, and admin-panel measurements separate.
3. Obtain an explicit per-service allocation and total project budget. Include MongoDB's non-cache overhead; set WiredTiger's configured cache maximum below the approved MongoDB container limit with measured headroom.
4. Back up the Compose and startup-helper sources. Add explicit Compose per-service limits and update the startup preflight to fail closed if limits are absent, exceed the approved sum, or differ from the existing containers' effective Docker settings.
5. Schedule a maintenance window. Recreate only RiverChat services whose configuration changes require it, preserving all named database volumes. Verify `docker inspect` resource fields and cgroup limits after recreation, then rerun health/readiness checks and representative workload measurements.

No source build, database write, service restart, container recreation, volume operation, or authentication change was performed for this receipt.

## 2026-10-16 on-demand startup and admission-gate correction

The user explicitly requested that RiverChat be started for further testing. Docker Desktop was started visibly. Before the project start, `docker ps -a` showed all RiverChat and non-RiverChat containers stopped; starting Docker did not automatically start any container.

The official `start-leaf-chat.ps1` initially stopped at `RUNTIME_RESOURCE_BUDGET_INSUFFICIENT`: it required Docker memory of 8320 MiB and 7 CPUs even though the current engine reported 3915 MiB and 16 CPUs, and Windows reported 32528 MiB free. The 8320/7/10368 thresholds had no approved workload or capacity evidence. A backup of `scripts/start-native-runtime.ps1` was created at `D:\LIN_RD\_backups\LibreChat\20261016-riverchat-start\start-native-runtime.ps1.before` (SHA256 `FB195C2631F518BE95FF8F22B71AF76F8F821394F9BD9EC1B09F7CE55AAD1BEC`). The helper now records observed host capacity and fails only when required capacity readings are unavailable; it does not invent a project budget or apply container limits.

The official startup completed successfully (`RUNTIME_READY`). At the post-start snapshot, all five RiverChat containers were running with restart policy `no`; API, admin, MongoDB and PostgreSQL reported healthy, and web returned HTTP 200. API `/readyz`, web `/`, and admin `/health` all returned HTTP 200. Docker reported approximately 1.13 GiB total across the five containers in this short post-start sample; this is an initial observation, not a measured peak. `HostConfig.Memory=0` and `HostConfig.NanoCpus=0` remain in effect for the five containers, so no per-container hard limit has been applied. No non-RiverChat containers were running after startup. No database contents or volumes were deleted or recreated.

## 根因追查補充：重啟後的即時記憶體分層快照

取樣時間：2026-10-15 22:28（Asia/Singapore）。這是重啟後、服務已運行約兩小時的當下快照；不能代替故障當時的歷史資料。

### 實際量到的數字

- Windows 實體記憶體約 64,957 MiB，可用約 22,479 MiB。`vmmemWSL` 工作集約 6,767 MiB。
- Docker Desktop Linux 來賓的 `MemAvailable` 約 28.2 GiB；`MemFree` 約 25.5 GiB。整體 memory PSI 的 `some`／`full` 皆為 0，API cgroup 的 `oom`／`oom_kill` 皆為 0。
- Linux 根 cgroup `memory.current` 約 4.19 GiB，分類為 anonymous 約 1.08 GiB、file cache 約 2.57 GiB、kernel 約 0.52 GiB。Docker 子樹約 2.56 GiB。
- `riverchat-api-1` cgroup 約 1.10 GiB：anonymous 約 0.50 GiB、file 約 0.25 GiB、kernel 約 0.35 GiB；其中 `slab_reclaimable` 約 346 MiB。Node 主程序 RSS 約 531 MiB，`wacli` 約 35 MiB。
- MongoDB cgroup 約 554 MiB；Docker 另有一個 `leaf-map-contract-tests-20261015-retry-55492` 測試 PostgreSQL 容器，約 164 MiB。它是另一個測試容器，沒有停止或修改。

### 根因判斷與界線

這次快照已排除「RiverChat API 的 Node 程序本身正在吃掉 5–6 GiB」：Node RSS 約 0.52 GiB，整個 API cgroup 約 1.10 GiB。`vmmemWSL` 是整個 WSL 2 VM 的 Windows 工作集，不等於 API 使用量；Linux 來賓的 file cache 和 kernel/slab 也不是 Node heap。API cgroup 的 346 MiB 可回收 slab 是一項需要追蹤的具體差額，但目前沒有資料能把它歸到特定 API 操作或檔案。

快照顯示目前沒有全機記憶體壓力或 OOM。它能解釋「Windows 看見 WSL 約 6.7 GiB、但 API 約 1.1 GiB」的口徑差異；不能證明先前電腦卡住／重啟的歷史根因，也不能證明記憶體峰值何時、由哪個工作建立。該次重啟前沒有留存同一組 WSL、各 cgroup 與程序的時間序列，因此歷史因果目前無法回溯確認。

已檢查現行 image：API 啟動時會呼叫 `startExpiredFileSweep`。此工作按小批次查詢已過期的 File 記錄並逐筆刪除，不是遞迴掃描專案或 `.codex-temp`；過去兩小時 API 日誌沒有 sweep 成功／失敗訊息，但零筆刪除時它本來就不會輸出該訊息。因此它的啟動生命週期值得修正，卻沒有證據可判定它造成了上述 5–6 GiB 或本次 slab。

`NODE_OPTIONS=--max-old-space-size=4096` 是 V8 old-space 可用上限，不代表程序已使用 4 GiB；先前 MongoDB 查詢的 WiredTiger cache 已配置最大值約 15.03 GiB，但當時實際 cache 約 6.6 MiB。兩者是未使用容量可能上升的條件，不能冒充本次實際用量或歷史根因。這一輪沒有新增或套用任何記憶體／CPU 上限，也沒有重啟服務。

### MongoDB healthcheck 與暫時性 mongosh

補查 Docker metadata（沒有啟動 `mongosh`，也沒有讀取資料庫）：MongoDB healthcheck 每 10 秒啟動一次 `mongosh --quiet --eval ... ping`，timeout 為 5 秒。最近五次 healthcheck 各約 0.4–0.7 秒完成，全部 exit code 0。於 22:32 的程序取樣中，容器只看到 `mongod`，沒有常駐 `mongosh`。

因此，若某個瞬間的容器快照剛好包含短暫 `mongosh`，它可能使 MongoDB 當下 RSS／cgroup 數字短暫升高；目前證據只證明 healthcheck 會短暫產生 `mongosh`，沒有同一時間的 healthcheck 與可疑 PID 對時資料，不能把任何單次 `mongosh` 記憶體增量直接歸給 healthcheck，也不能據此判定 MongoDB 有持續性洩漏。

另以唯讀 Docker events 查詢 2026-10-15 14:28:25–14:28:50 UTC 的 MongoDB container 事件，沒有取得事件列。這項結果不能證明該期間沒有 exec，只表示 Docker 目前未提供可用來對時的事件紀錄；可疑 PID 是否為 healthcheck 或其他診斷工作仍未確認。

### 下一步需要的根因證據

要分辨下一次峰值來自 Node heap、Mongo WiredTiger、PostgreSQL、Docker 檔案快取、API kernel slab 或其他容器，需在不改資源上限、不重啟服務的前提下，持續保存同一時間點的 Windows `vmmemWSL`／可用實體記憶體、WSL `MemAvailable`／`Cached`／`Slab`、每個 container cgroup 的 `anon`／`file`／`kernel`／`slab_reclaimable`／OOM counters，以及各程序 RSS。僅有峰值總數或重啟後單一快照不足以辨認產生者。
