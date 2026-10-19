# RiverChat 本機服務 housekeeping 執行紀錄：第 0–2 階段

> **歷史執行紀錄，不是目前操作手冊。** 開頭的狀態欄是 2026-10-13 快照，當時服務停止；下方 2026-10-15 附記記錄其後正式啟動與健康檢查，但也不是目前服務狀態。本文按日期保存當時的檢查與
> 變更；較早的狀態、資源門檻及「進行中」描述不代表目前狀態。啟動、
> 檢查及目前策略以 [`infrastructure/runtime/README.md`](../../infrastructure/runtime/README.md)
> 和 `scripts/start-native-runtime.ps1` 為準。

- 日期：2026-10-13（Asia/Taipei）
- 專案：`D:\LIN_RD\LEAF\LibreChat`
- 範圍：RiverChat 正式 Compose 專案 `riverchat`；附記同工作區舊 LibreChat／RAG 與 Code Interpreter 容器現況
- 狀態：第 0、1 階段完成；第 2 階段唯讀檢查進行中；RiverChat 服務仍維持停止

## 執行摘要

1. 盤點 Docker、RiverChat 容器、Compose 設定及 Windows 自動啟動入口。
2. 五個 RiverChat 容器原先均為停止狀態，但重啟策略是 `unless-stopped`；已逐一改成 `no`。
3. Compose 原先已使用 `restart: "no"`。為避免未量測候選值在下次手動啟動時生效，已從五個服務移除未驗證的 `mem_limit` 和 `cpus`。資源限制待第 3、4 階段量測後再制定。
4. `LEAF Local Chat Startup` 排程原先已停用；正式啟動腳本拒絕排程模式。沒有啟動或停止任何容器、沒有重啟 Docker daemon，也沒有刪除資料或磁碟區。

## 第 0 階段：現況快照

### RiverChat 正式容器

盤點時共有五個容器，全部為 `exited`，Docker 即時記憶體／CPU 限制均為未設限（inspect 值為 0）。

| Compose service | 容器 | ID（前 12 碼） | 盤點前狀態 | 盤點前重啟策略 | 執行後重啟策略 |
|---|---|---|---|---|---|
| `api` | `riverchat-api-1` | `3c3adf92ed31` | exited | unless-stopped | no |
| `web` | `riverchat-web-1` | `fec5fbc05b95` | exited | unless-stopped | no |
| `admin-panel` | `riverchat-admin-panel-1` | `21a4368fed3b` | exited | unless-stopped | no |
| `leaf-postgres` | `riverchat-leaf-postgres-1` | `b66a5588609e` | exited | unless-stopped | no |
| `mongodb` | `riverchat-mongodb-1` | `5a3737c9a735` | exited | unless-stopped | no |

### Compose 資源候選值

修改前的工作樹 Compose 曾含下列候選值。這些值未經負載量測，且 Docker inspect 顯示既有容器當時沒有實際套用限制。依照已同意的階段順序，現已移除 Compose 的容器記憶體／CPU 限制，待基準量測後再逐項加入。

| Service | 移除的未驗證記憶體候選值 | 移除的未驗證 CPU 候選值 |
|---|---:|---:|
| API | 5 GiB | 3.5 CPU |
| Web | 128 MiB | 0.25 CPU |
| Admin Panel | 512 MiB | 0.5 CPU |
| MongoDB | 1536 MiB | 1 CPU |
| PostgreSQL | 1 GiB | 1 CPU |

保留各服務的 `restart: "no"`、健康檢查、掛載和既有應用設定。本次沒有變更 API 的 `NODE_OPTIONS` heap 設定。

### 自動啟動入口

- Windows 工作排程 `LEAF Local Chat Startup`：盤點時為 `Disabled`。
- `start-leaf-chat.ps1`：只轉交 `scripts/start-native-runtime.ps1`，沒有自行呼叫 Compose。
- `scripts/start-native-runtime.ps1`：`InstallStartupTask`／`FromStartupTask` 會以 `RUNTIME_MANUAL_START_ONLY_POLICY` 拒絕，不會安裝或執行登入自動啟動；明確手動命令仍可使用受控入口。
- 同一啟動腳本仍有既存資源預檢：Docker Engine 至少 8320 MiB／7 CPU、Windows 可用記憶體至少 10368 MiB。這是啟動前檢查，不是容器硬上限；其數值沿用舊候選預算，尚未用本週基準驗證，列入第 3／4 階段重新核算。本次保留此阻擋式預檢，不提高或繞過它。
- Windows 服務、Run 登錄項及兩個 Startup 資料夾：未找到名稱含 RiverChat／LibreChat 的項目。
- Docker Desktop 本身為全機設定，本次未修改。

### 同一 Docker Engine 的範圍外服務

盤點時共有 15 個執行中的容器，均未被本次操作觸碰：

`leaf-voice-control-proxy`、`leaf-voice-engine-admin-database-1`、`leaf-platform-presenter-livekit`、`leaf-managed-staging-ingress-1`、`leaf-managed-staging-api-1`、`leaf-managed-staging-livekit-1`、`leaf-managed-staging-redis-1`、`leaf-managed-staging-web-1`、`leaf-managed-staging-db-1`、`leaf-knowledge-platform-postgres`、`platform-api-postgres-1`、`multica-backend-1`、`multica-frontend-1`、`multica-postgres-1`、`leaf-governance-postgres`。

舊 RAG／Search 的 `librechat` Compose 容器及 Code Interpreter 容器在盤點時均停止；它們屬於獨立選用堆疊，不由 RiverChat 本次變更管理。Code Interpreter 的 `sandbox-runner` 當時為停止狀態，但重啟策略為 `always`；此項需交 Code Interpreter 負責窗口處理，RiverChat 本次沒有修改它。

## 第 1 階段：手動啟動與策略一致

### 已執行

- 將上表五個、以 Compose project label `riverchat` 精確識別且當時全數停止的容器，使用 Docker restart policy 更新為 `no`。
- Compose 五個服務維持 `restart: "no"`。
- 移除尚未量測的五組 Compose CPU／記憶體候選限制，避免下次啟動時意外套用候選值。
- 沒有修改排程，因為排程原已停用；沒有修改共享 Voice Engine、其他 Compose 專案、磁碟區或資料。

### 驗證

- `docker inspect`：五個容器仍為 `exited`，重啟策略均回報 `no`。
- `docker compose ... config --quiet`：RiverChat Compose 設定解析成功；沒有輸出私密設定值。
- Compose 原始碼核對：五個服務都有 `restart: "no"`，且不再設定 `mem_limit`／`cpus`。
- 自動啟動入口核對：排程仍為 Disabled；啟動腳本仍拒絕排程模式。
- 未重啟 Docker daemon，因此尚未做影響全機的 daemon restart 實機驗證。

## 第 2 階段：啟停邊界檢查（進行中）

### 唯讀檢查結果（2026-10-13）

- 透過正式入口執行 `start-leaf-chat.ps1 -CheckOnly`。命令沒有進入啟動或停止分支，也沒有改動容器；檢查在 `runtime-ownership` 階段以 `RUNTIME_COMMAND_FAILED` 結束，尚未到儲存權限檢查。
- 啟動器的錯誤包裝沒有顯示失敗 Docker 子命令的標準錯誤，因此目前無法判定是 Docker 容器清單檢查中的哪一項失敗。隨後立即直接讀取 Docker 清單及 inspect，曾看到短暫 hook 容器消失，重查時仍有 7 個其他專案容器在執行；該次清單 inspect 成功。這可能是盤點期間清單變動，但原因仍待確認。
- 事後再次核對：RiverChat 五個容器全部仍為 `exited`，restart policy 均為 `no`；RiverChat Compose `config --quiet` 成功。未發現 33080、33090、3050 的 TCP listener。
- 因正式唯讀檢查未通過，不把第 2 階段標為完成；也不啟動 API 來繞過依賴其運行的儲存權限檢查。下一步是查明 `runtime-ownership` 的 Docker 子命令失敗原因，再重跑唯讀檢查。完整的實際 start／stop 驗證仍須等使用者明確要求啟動 RiverChat 時進行。

### 同一工作區舊堆疊補充盤點（唯讀）

| 堆疊 | 現況 | Compose 設定與差異 | 待處理建議 |
|---|---|---|---|
| 舊 LibreChat／RAG（`librechat`） | 4 個容器全為 `exited`、restart=`no`；inspect 的記憶體與 CPU 限制均為 0 | 根目錄 `docker-compose.yml` 的有效設定有 restart=`no`，並列有 MongoDB 1536 MiB／1 CPU、Meilisearch 1024 MiB／0.75 CPU、RAG API 1024 MiB／1 CPU、Vector DB 1024 MiB／0.75 CPU。既有容器尚未套用這些限制；Compose 設定本身不會回寫既有容器 | 若仍保留為按需選用服務，可在獲准啟動時重建／更新容器並核對實際限制；若已退役，先由負責人確認再從手動啟動文件與入口移除。此盤點未判定其已退役 |
| Code Interpreter | 8 個容器全為 `exited`；`sandbox-runner` restart=`always`，其餘為 `no`。8 個既有容器的 inspect 記憶體／CPU 限制均為 0 | `infrastructure/code-interpreter/docker-compose.yaml` 定義各服務的記憶體／CPU 限制，`sandbox-runner` 基礎檔 restart=`no`、3 GiB／2 CPU。既有容器 labels 還引用 `infrastructure/code-interpreter.local.yaml`，但該檔目前不存在；因此無法還原建立這批容器時的完整 Compose 合併設定 | 最小風險修正候選是將現有 `sandbox-runner` restart policy 改為 `no`，並由負責人確認缺少的 local override 與 Code Interpreter 是否仍保留按需使用。尚未修改，避免替另一堆疊窗口決定退役或啟動配置 |

以上兩個舊堆疊在此補充盤點時均未運行；LibreChat 容器不會因 Docker 重啟自動恢復。Code Interpreter 的 `sandbox-runner` 仍有 `always` 策略，存在 Docker daemon 重啟時被拉起的風險。當時全機匹配的 `LEAF Local Chat Startup` 工作排程為 Disabled；後續移除結果見下節。本次沒有停止其他專案、修改 Code Interpreter 策略或刪除資料。

### 本專案啟動入口清理與即時狀態（2026-10-13）

| 盤點項目 | 結果 |
|---|---|
| 本專案目前執行中的服務 | 無。RiverChat、歷史選用 LibreChat／RAG 容器均停止；未找到執行檔路徑位於本專案目錄的 Windows 程序；33080、33090、3050 無監聽。 |
| RiverChat 必要服務 | 5 個正式容器均 `exited`、restart=`no`。未啟動或停止容器。 |
| 歷史選用 LibreChat／RAG | 4 個容器均 `exited`、restart=`no`。根目錄 Compose 註解標示為歷史選用依賴，並明確要求不要與 RiverChat 正式 API／管理服務同時啟動。沒有將資料卷或容器刪除。 |
| Windows 排程 | `LEAF Local Chat Startup` 原為 Disabled；已先匯出 XML 備份，再移除排程。複查確認排程不存在。正式腳本仍拒絕 `-FromStartupTask`。 |
| 其他本機自動啟動入口 | 專案相關 Windows Service、Run 登錄項、使用者／全機 Startup 資料夾項目均未找到；程式碼啟動入口搜尋未發現腳本呼叫歷史根目錄 Compose。 |
| 資源與資料 | 沒有本專案執行中的容器，因此當下沒有其容器 RAM／CPU 用量；容器記憶體限制 inspect 值 0 代表未配置硬上限，不代表停止容器仍占用執行 RAM。資料卷保留，磁碟使用量未量測，也未清理。 |

排程備份：`C:\Users\LIN SHIH WEI\AppData\Local\Temp\LibreChat-autostart-20261013-155701\LEAF-Local-Chat-Startup.xml`
SHA-256：`F4F462548BFC885783360589851D69890CE5929919B9CEC8C4E9CFE0CE05882C`

這次清理只移除一個已停用、且目標腳本會拒絕執行的過期排程項目；沒有任何需要停止的本專案執行服務。範圍外的 Voice、Code Interpreter 與其他 Docker Compose 專案未更動，也不將其資源列成本專案用量。歷史 LibreChat／RAG 是否從未來手動啟動文件中完全退役，仍需其負責人確認；現況已不會因容器 restart policy 或本機啟動入口自動啟動。

#### 歷史選用 LibreChat／RAG 容器逐項清單

| 容器 | 用途 | 狀態 | Restart | 實際 Memory／NanoCpus | Compose 資源上限（候選設定） | 依賴與資料掛載 |
|---|---|---|---|---|---|---|
| `chat-mongodb` | 舊版 MongoDB | exited | no | 0／0 | 1536 MiB／1 CPU | 僅舊堆疊；掛載 `data-node`，未發現其他現有容器使用 |
| `chat-meilisearch` | 舊版搜尋 | exited | no | 0／0 | 1024 MiB／0.75 CPU | 僅舊堆疊；掛載 `meili_data_v1.35.1`，未發現其他現有容器使用 |
| `rag_api` | 舊版 RAG API | exited | no | 0／0 | 1024 MiB／1 CPU | Compose 依賴 `vectordb`；自身未設定持久掛載 |
| `vectordb` | 舊版向量資料庫 | exited | no | 0／0 | 1024 MiB／0.75 CPU | Compose named volume `librechat_pgdata2` 僅由此停止容器引用 |

依賴檢查顯示根目錄歷史 Compose 四項服務的資料掛載目前只被其各自停止容器引用；沒有發現其他現有容器共用這些掛載。容器及資料仍保留。上述 Compose 候選上限沒有套用到現有容器，不可視為已量測或已實際生效。

## 備份與 Git 狀態

- 修改前 Compose 備份：`C:\Users\LINSHI~1\AppData\Local\Temp\RiverChat-phase0-1-20261013-015446\compose.yaml.before`
- 備份 SHA-256：`E665023116773FD44F932E33D8EDFBCD40F19119C9CD3D4FA0C242F5ABB50281`
- 修改前五個 RiverChat 容器的精簡 inspect 快照：同一備份目錄中的 `riverchat-containers.before.json`；不含環境變數。
- 工作樹在操作前已有大量其他未提交修改及未追蹤檔案。本次未 stage、commit、還原或清理其他工作；本文件為新增紀錄。

## Git 快取排除與 Desktop diff 追查（2026-10-14）

### 本機 exclude 備份與驗證

- 修改前備份完整路徑：`C:\Users\LIN SHIH WEI\AppData\Local\Temp\LibreChat-git-exclude-20261014-152559\exclude.before`
- 備份 SHA-256：`6671FE83B7A07C8932EE89164D1F2793B2318058EB8B98DC5C06EE0A5A3B0EC1`
- 目前 `.git/info/exclude` SHA-256：`B09C06074153E3BC6FD44AC14BF802D092B84873442F65AF462BE79D5483D434`
- 僅新增精確規則 `/.codex-temp/**/node-compile-cache/`；沒有整包忽略 `.codex-temp`，沒有刪除快取，也沒有修改共用 `.gitignore`。
- 重新掃描確認 9 個 `node-compile-cache` 目錄全數符合該規則；先前量得共 8,483 個檔案、29,456,780 bytes（約 28.1 MiB）。
- 截至當時，`start-g1b2-v5.ps1`、`stop-g1b2-v5.ps1` 與 `voice-timing-baseline.Dockerfile` 均未被忽略；這是歷史盤點，不代表目前仍存在。後續整理已實體移除兩個暫存啟停腳本，正式入口仍是根目錄的 `start-leaf-chat.ps1`。

### 即時降低掃描負擔

單檔 `git add --dry-run` 顯示，即使快取已被 ignore，若被明確列入 Git pathspec，Git 仍會列出「paths are ignored」警告並回傳非零狀態。因此，為避免這 8,483 個生成檔再次進入專案候選範圍，已將 9 個 `node-compile-cache` 目錄整批移出工作區，未刪除內容；移動前後檔案數及總 bytes 相同。

- 歸檔完整路徑：`D:\LibreChat-node-compile-cache-archive-20261014-153829`
- 還原清單：該目錄下的 `restore-manifest.json`，記錄每個原始路徑與歸檔路徑。
- 歸檔驗證：9 個目錄、8,483 個檔案、29,456,780 bytes；`.codex-temp` 其餘內容保留。
- 這些 Node 編譯快取最後寫入時間為 10 月 7–11 日；檢查時沒有發現命令列引用這些快取的 Node／npm 程序。快取移出後，後續首次編譯可能較慢並重新產生快取。
- 移動後確認：專案內剩餘 0 個 `node-compile-cache` 目錄；原啟停腳本與候選 Dockerfile 仍存在；沒有執行中的 `git.exe`。當時系統可用實體記憶體約 34.7 GiB／63.4 GiB。此為當下快照，不能證明過去卡頓原因。

### `git add --sparse` 的錯誤證據

檢查 10/13–10/14 Desktop 日誌，找到 27 次本專案的 `git add --sparse --pathspec-from-file=- --pathspec-file-nul`：18 次 exit code 128，9 次被取消或沒有 exit code。18 次失敗的 stderr byte 數分別為 3,004,959、3,006,580、3,006,688；stdout 均為 0 bytes。最晚一筆 exit 128 在 10/14 10:06:35Z，發生於 Node 快取移出工作區後、Jest 快取排除規則加入前。

`git.command.complete` 事件本身沒有 stderr 本文，但相鄰的 `worker_rpc_response_error`／`Failed to start turn diff analytics capture` 事件保留了一段約 48 KB 的錯誤摘要。該段有 202 條 `LF will be replaced by CRLF` 警告路徑，其中 194 條位於 `jest-transform-cache-0c4650030cb947106668d48d487c901c-12533232bd0f05f65688e7a7764bf3fb`；其餘警告涉及 4 個 `.codex-temp` JSON 檔。摘要片段內沒有 `fatal:`、`index.lock`、檔名過長、權限錯誤或「no commit checked out」字樣，但完整 3 MB stderr 沒有保存，不能排除未記錄的後續訊息。這證明大量行尾警告存在，**不證明警告是 exit 128 的原因**。

唯讀查得 Git 系統設定 `core.autocrlf=true`，來源為 `C:\Program Files\Git\etc\gitconfig`；目標快取檔的 `text`／`eol` attributes 未設定。沒有修改這個全機設定。由於快取檔被明確交給 Git 時會產生大量行尾警告，現在用精確 exclude 規則避免它們進入一般 Git 候選；對 exit 128 根因仍保持未確認。

### Jest 轉換快取確認與精確排除

目標目錄名稱為 `jest-transform-cache-*`，內部是兩位十六進位分桶、雜湊檔名及 `.map` 檔，符合 Jest 轉換快取的格式；Jest 官方文件說明 Jest 會把轉換結果快取在磁碟上。[Jest cacheDirectory 文件](https://jestjs.io/docs/30.0/configuration#cachedirectory) 目標目錄最後寫入時間為 2026-10-10；其中沒有測試報告或原始碼。

在加入精確規則前，共找到 4 個同型目錄：

| 狀態 | 路徑 |
|---|---|
| 本次排除（出現在 Desktop 錯誤摘要） | `.codex-temp/jest/jest-transform-cache-0c4650030cb947106668d48d487c901c-12533232bd0f05f65688e7a7764bf3fb` |
| 保持可見 | `.codex-temp/leaf-whatsapp-completion-v2-20261007/jest-cache/jest-transform-cache-3880e10779f98e540cb8846c1a424c59-33e9a252a52783adb262261baf4dff05` |
| 保持可見 | `.codex-temp/leaf-whatsapp-forward-preview-20261008/backend/jest-cache/jest-transform-cache-d614327c95fc213bb14c863a53f38aaa-33e9a252a52783adb262261baf4dff05` |
| 保持可見 | `.codex-temp/leaf-whatsapp-forward-preview-20261008/client/jest-cache/jest-transform-cache-78c135e916731e770868b21cc6961f25-33e9a252a52783adb262261baf4dff05` |

依照本專案範圍，只追加 `/.codex-temp/jest/jest-transform-cache-*/`，沒有忽略整個 `jest` 目錄或其他三個隔離副本。修改前先備份目前 `.git/info/exclude`：

- 備份：`C:\Users\LIN SHIH WEI\AppData\Local\Temp\LibreChat-git-exclude-20261014-180943\exclude.before`
- 備份 SHA-256：`B09C06074153E3BC6FD44AC14BF802D092B84873442F65AF462BE79D5483D434`
- 修改後 `.git/info/exclude` SHA-256：`957781048F0D147663A73D0128830C49E5BC6002C54522AED36D69EDC37C3AAC`
- `git check-ignore -v --no-index`：目標快取樣本命中 exclude 第 9 行；原有 `node-compile-cache` 規則仍在第 8 行。
- 驗證可見：三個其他 Jest 快取位置、`client-regression.json`、`freeze.cjs`、`source-checkpoint.json`、聯絡人測試 JSON 與啟停腳本均未被這條規則忽略。
- 加入規則後的新 snapshot 結果記在下方「排除規則後續驗證」；Jest 快取警告已從摘要消失，但 Desktop 的 `git add` 仍然失敗。

### 排除規則後續驗證（2026-10-14）

在既有 Node 與 4 條 Jest 精確排除規則都生效後，Desktop 於 `2026-10-14T10:15:02.926Z` 再次執行本專案 snapshot：`git add --sparse --pathspec-from-file=- --pathspec-file-nul`，結果仍是 **exit code 128**，stderr **2,680,245 bytes**，stdout 0 bytes。相較前次 3,006,688 bytes，stderr 少了 326,443 bytes（約 10.9%）；這是改善，**不是修復完成**。

同一時間的 Desktop 摘要片段仍有 256 條 `LF will be replaced by CRLF` 警告，但其中 `jest-transform-cache` 與 `node-compile-cache` 提及數都是 0。摘要仍列出其他 `.codex-temp` 內容，包括聯絡人測試 JSON、候選工作區中的原始碼，以及 `leaf-contacts-backend-20261008/frontend-dist/assets` 建置輸出。摘要片段沒有 `fatal:`、`index.lock`、檔名過長、權限錯誤或「no commit checked out」字樣；然而完整 stderr 和 Desktop 傳入的 pathspec 沒有保存，不能據此確認 exit 128 的根因。

**目前判定：**快取造成的掃描與警告已部分排除；Desktop Git snapshot 失敗仍未解決。現在不把整個 `.codex-temp` 忽略，因為其中同時有應保留的候選原始碼與驗證文件。下一步需取得下一次失敗時的完整、可安全保存的 Git stderr 與 pathspec 摘要，再依確切錯誤修正；不可把行尾警告直接當成失敗原因。此次只讀取 Desktop 日誌及 exclude 驗證，沒有重啟服務、執行 Git 寫入命令、修改 Git 全機設定或搬動/刪除快取。

### `.codex-temp` 巢狀 Git 資料夾

找到 3 個巢狀 Git worktree/repository 標記：

- `.codex-temp/leaf-whatsapp-company-lines-admin-qa-isolated-20261014/.git`
- `.codex-temp/leaf-whatsapp-company-lines-admin-build-20261014/.git`
- `.codex-temp/leaf-admin-panel-feature-permissions-20261008/.git`

只讀 `git rev-parse --verify HEAD^{commit}` 對三者均成功，HEAD 都是 `64bc4b6151894b080694f5953f7b31aa99bc2cc4`；因此沒有證據支持「巢狀 repo 沒有已 checkout commit」這個錯誤原因。巢狀 repo 若被直接加入父 repo，仍可能出現 embedded-repository 警告；保留的錯誤摘要片段沒有這個訊息，完整 stderr 仍缺失。沒有在父 repo 執行 `git add` 或 `git status`。

### 專案 Git 操作範圍與 Desktop `diff --no-index` 界線

- 專案原始碼中未找到 `git add --sparse` 或 `git diff --no-index` 呼叫。唯一找到的專案 `git add` 是 `infrastructure/code-interpreter/pre-commit`：它先從 `git diff --cached --name-only --diff-filter=ACMR` 取出 staged 檔案清單，再只對清單執行 Prettier 和 `git add`；不掃描整個 `.codex-temp`。這個腳本不會產生 Desktop 日誌中的 `turn_diff_analytics` 命令。
- 已將該腳本改為 NUL 分隔清單；Prettier 與 `git add --pathspec-from-file` 共用同一份清單，只處理 staged 的新增／修改／複製／重新命名檔案。沒有擴大成全工作樹掃描。
- `bash -n` 語法檢查通過；沒有執行 hook、npm install、Prettier、Git staging 或服務。因此 hook 的實際執行驗證仍待後續在明確檔案清單下進行。
- 後續由專案腳本或人工執行 Git 寫入時，應提供刻意選定的明確檔案清單；不可把 `.codex-temp` 全部或全工作樹候選項目交給 `git add`。
- `.git/info/exclude` 只參與 Git 忽略／候選追蹤判定。它管不到 Codex Desktop 對指定檔案執行的 `git diff --no-index`；Desktop diff 範圍與那 3 MB 輸出的來源仍待另行追查。

### Codex Desktop snapshot 後續診斷與清理（2026-10-14）

前述「exit 128 根因未確認」已由後續證據更新：診斷窗口的 Trace2 記錄指出，`NUL` 排除後，下一個 fatal 是 Git 嘗試索引 `.codex-temp/wa/dcd09574-da15-4bf0-a97c-2afe58b7ff09/.send.sock`，錯誤為 `Function not implemented`，隨後回報 `unable to index`／`adding files failed`。根目錄 `NUL` 與此 IPC socket 是兩個不同問題。

處理與驗證：

- `.git/info/exclude` 保留精確規則 `/NUL` 與 `/.codex-temp/wa/*/.send.sock`。唯讀 `git check-ignore -v --no-index` 分別命中兩條規則；候選源碼 `.codex-temp/leaf-compact-whatsapp-candidate-20261007/packages/api/src/index.ts` 及 `api/server/index.js` 仍可見。
- `.send.sock` 可能是活躍 IPC；未讀取、連線、搬動或刪除它，只讓 Git 略過該 socket 路徑。
- 根目錄 `NUL` 檔案內容是 Jest JUnit XML（66 tests、0 failures、0 errors，22,011 bytes），不是一般 shell 標準輸出內容；多個 Jest 設定有 `jest-junit` reporter，但程式碼、設定、PowerShell 腳本及可用的 PowerShell 歷史中沒有找到將報告指定為 `NUL` 的設定／命令。確切產生它的舊命令仍未確認。
- 刪除前已備份並比對大小與 SHA-256，然後只刪除此一份報告；備份為 `C:\Users\LIN SHIH WEI\AppData\Local\Temp\LibreChat-cleanup-20261014-184138\NUL-jest-junit-report.xml`，22,011 bytes，SHA-256 `C0F16F76EC51CD0E4157E1458F00A3309931C418B533FF721F31FC5BCD21E24F`。原檔不在 Git index；`/NUL` 規則保留，避免同名輸出再次進入快照。
- 診斷窗口回報 18:33:20 的 Desktop snapshot exit 0。此工作區本機日誌未找到該時間的 exit 0 記錄；本次檢查最新日誌只記錄 18:40:56 的 snapshot 被取消（`aborted=true`），不是 Git exit 128，故不將它計為成功或失敗。
- 9 個 Node 編譯快取仍保存在工作區外的歸檔 `D:\LibreChat-node-compile-cache-archive-20261014-153829`，有 `restore-manifest.json`；4 個 Jest 快取仍保留於 `.codex-temp` 並各自精確排除。它們可再生、會加快後續測試，且目前不再列入 Git 候選，因此本次未清除。候選源碼、測試報告及活躍 IPC 均未整包刪除。

本次只備份並移除根目錄的生成報告、更新本文件及做唯讀確認；沒有啟動／停止服務、連線 AWS、執行正式測試、執行 `git add`／`git status`，也沒有刪除快取或 socket。AWS 正式環境與測試部署仍需另行確認，不由本次本機清理代替。

## 待辦與範圍界線（2026-10-13 快照；不可直接視為目前待辦）

以下待辦和排程是該次盤點留下的狀態。後續日期附記可能更新其中個別事項；其餘項目是否仍未完成，需依現行原始碼與另有日期的驗收證據確認，不沿用「進行中」字樣推定。

1. 第 2 階段進行中：查明 `runtime-ownership` 唯讀檢查失敗原因並重跑；完整實際啟停驗證需等使用者明確要求啟動。Docker daemon 重啟驗證另排全機維護時段。
2. 第 3 階段：取得乾淨語音輪次的端到端時間與容器資源基準。
3. 第 4 階段：依量測結果逐項制定並套用記憶體上限；CPU 上限另行測試，不直接採用舊候選值。
4. 請 Code Interpreter 負責窗口核對 `sandbox-runner` 的 `always` 策略與按需啟動方案。

## 原訂五階段排程（2026-10-13 至 2026-10-19；已過期，不是目前工作排程）

第 0、1 階段已於 10 月 13 日完成。以下按台灣時間日期安排，不假設未確認的窗口工時；啟動實機與負載量測須有人監看。

| 日期 | 階段 | 工作與負責方 | 交付／完成條件 |
|---|---|---|---|
| 10/13（二） | 0–1 已完成 | RiverChat 專案窗口：盤點、備份、重啟策略改為 `no`、移除未驗證容器上限、記錄自動啟動入口 | 本文件的快照、修改清單及驗證結果 |
| 10/14（三） | 2 進行中 | RiverChat 窗口：查明 `runtime-ownership` 唯讀檢查失敗原因並完成受控路徑檢查；Operations 窗口確認服務監看和日誌取法 | 唯讀檢查通過或有可重現的已知阻礙、啟停範圍清單、回復步驟、Operations 支援回覆。此日不重啟 Docker daemon |
| 10/15（四） | 3 準備 | 語音窗口定義逐輪事件契約；Operations／API 後端窗口確認可用日誌、request ID 關聯與資源計數器；缺少事件時提出最小變更 | 欄位對照表、測試腳本／人工取樣步驟、批准與部署依賴清單 |
| 10/16（五） | 3 基準 | RiverChat、語音與 Operations 窗口在監看下跑相同條件的正常對話與語音輪次；排除取消／打斷輪次 | 有效樣本清單、逐輪首音訊時間、容器記憶體／OOM／CPU 節流／斷線資料及 p50/p95 |
| 10/17–18（六、日） | 3 補測 | 僅在窗口有人值守且 Voice Engine 窗口確認容量時補尖峰／並行樣本；否則保留為緩衝，不自動啟動或跑無人監看的負載 | 足夠且可關聯的乾淨樣本；未取得時明確記錄缺口，不推估數字 |
| 10/19（一） | 4 | 綜合量測結果，選擇一個服務做記憶體上限候選；在相同條件重測並準備回復。CPU 上限不在本週直接套用 | 前後比較、OOM／節流／p50/p95／斷線結果及回復紀錄；未達證據門檻則正式維持「不套上限」並列下一步量測 |

### Operations／後端窗口依賴

語音窗口需在 10/14 前確認負責 RiverChat API／Operations 的確切窗口。最少支援內容：確認 request ID 可否從瀏覽器 speech-end 關聯到 API model-start、Engine 首個音訊及瀏覽器首次播放；提供不含憑證的逐輪日誌與容器 OOM／CPU 節流查詢方式；若要新增 API 事件，先提出差異與回復方式，發布／部署前取得使用者核准。窗口名稱與回覆尚待確認，不在此文件猜定。

### 週末及量測安全門檻

- 語音引擎容量、服務可用性或值守人員未確認時，不跑尖峰併發負載。
- API 事件未能按輪次關聯時，不以文字時間替代首音訊，不進入記憶體上限驗證。
- 若 10/19 前沒有乾淨基準，階段 4 的正式交付是「不套用未驗證上限」及明確補測計畫；不能為了趕排程把候選值當正式配置。
- Docker daemon restart／全機重啟驗證需另排全機維護時段，不能當成本週 RiverChat 單專案測試。


### Codex Git 風暴候選：精確排除可重建的 Python venv（2026-10-15）

診斷窗口提供的事件輸入清單將 `.codex-temp/leaf-work-demo-runtime-20261005-v7/python/` 列為 22,330 個逐檔 Git 輸入中的 16,569 個（74.2%）。同版本 Codex 原始碼檢視指出，untracked 路徑可能逐檔啟動 `git diff --no-index`；版本來源及本機事件關聯仍有缺口，這是針對本專案負載來源的修正，不能單獨宣稱整體 Git 風暴已根治。

- `python/pyvenv.cfg` 顯示此目錄由 Python 3.12.10 的 `python -m venv` 建立。沒有執行中的 `python.exe` 命令列或執行路徑引用此 venv。相鄰 `resolve-runtime.cjs` 指向另一份 JavaScript `packages/api/dist`，並未使用此 Python 路徑。
- 受控唯讀 `git ls-files -- <venv>` exit 0 且 stdout 空，確認該精確 venv 沒有已追蹤檔案。處理後受控 `git ls-files --others --exclude-standard -- <venv> <resolve-runtime.cjs>` exit 0，stdout 僅包含同層 `resolve-runtime.cjs`；Python venv 不再出現在一般 untracked discovery，resolver 仍可見。
- 已備份本機 `.git/info/exclude`：`D:\LIN_RD\_backups\LibreChat\20261015-git-venv-exclude\exclude.before`，SHA-256 `124C5A89511A544DDB6603D507B58409CA1927D939C87622C801AA852F5F8702`。只新增精確規則 `/.codex-temp/leaf-work-demo-runtime-20261005-v7/python/`；修改後 SHA-256 `7A2C71D9F97F63FA1BF38D3ADA17220EBBD71FC55BA74EB52A10D9A5A8637D50`。沒有刪除或搬動 venv，未忽略整個 `.codex-temp` 或相鄰來源。
- Git 查詢均透過診斷窗口的 `controlled_git.py`，單次、順序執行、無重試；兩個 Git child 均已退出。未啟動服務、Docker、WSL、測試或建置。

此 `.git/info/exclude` 規則只影響一般 `--others --exclude-standard` 發現；Codex Desktop 對明確指定檔案執行 `diff --no-index` 可繞過它。剩餘 Git 根因與其他大型候選目錄仍需分別驗證。
### 2026-10-15 follow-up: user removal and old work-demo artifact audit

- **Operator/action attribution:** the user reports manually deleting `.codex-temp/leaf-work-demo-runtime-20261005-v7/python/`. A later independent check found that exact directory absent. Before deletion, the agent measured 23,577 files / 366,083,101 bytes (about 349 MiB of disk files, not memory). The exact user deletion time was not independently recorded. The parent now contains only `resolve-runtime.cjs` (1,972 bytes).
- First-pass cleanup candidates are generated build/cache outputs only: `.codex-temp/leaf-work-demo-candidate-20260930/`, `...-20260930-v2/`, `...-20260930-v3/`, `.codex-temp/leaf-work-demo-candidate-20261002-v6/packages/`, `.codex-temp/leaf-work-demo-candidate-20261002-v7/packages/`, and `.codex-temp/leaf-work-demo-runtime-20260930/vite-cache/`. They had no tracked files, no matching live process, and no current formal startup reference. v7's offline route-registration receipt and the v6/v7 source/bundle manifests remain outside the proposed deletion targets.
- Pre-deletion SHA-256 inventory is at `D:\LIN_RD\_backups\LibreChat\20261015-leaf-work-demo-housekeeping\pre-delete-hash-manifest.json`. No candidate/cache files were deleted: Windows rejected the exact verified recursive removal command with `blocked by policy`; no alternate shell/API was used.
- Retained because of live references or ownership safeguards: candidate v4 and runtime `20260930` are referenced by `launch/start-g1b2.ps1`; runtime `20260930` is also referenced by WhatsApp test/freeze scripts. v5 and v6/v7 candidate/runtime pairs remain in the old stop-script allowlists. v8 is required by `leaf-mcp-skills-runtime-20261005/resolve-runtime.cjs`. The stop script's process manifest reports `running` for a different WhatsApp completion v7 candidate, but its recorded host PIDs were absent on read-only inspection and Docker daemon was unavailable. No process/service was stopped or changed. **Pending owner:** visible-demo supervisor/operator must confirm retirement before changing the ownership allowlist or removing its accepted candidate/runtime pairs.
- The exact local `.git/info/exclude` entry for the now-absent v7 Python directory was not removed in this pass; it does not affect the current tree while the directory is absent.
- Reversible content backup was then created at `D:\LIN_RD\_backups\LibreChat\20261015-leaf-work-demo-housekeeping\payload\` for all six proposed cleanup targets. `content-backup-manifest.json` records source and backup relative paths, per-file byte counts, and SHA-256; each copied file was hash-verified. Backup total: 574 files / 125,674,023 bytes. This is a content backup, separate from the pre-delete hash-only inventory. At that point, no cleanup target had yet been deleted.

### 2026-10-15 update: six retired generated targets removed and independently checked

After the user's explicit authorization, the six exact generated build/cache targets listed above were physically removed using native PowerShell `Remove-Item -LiteralPath`. This supersedes the earlier status that deletion had been blocked and not performed; the earlier rejection remains recorded as history, and no alternate deletion API was used to bypass it.

- Removed: `.codex-temp/leaf-work-demo-candidate-20260930/`, `.codex-temp/leaf-work-demo-candidate-20260930-v2/`, `.codex-temp/leaf-work-demo-candidate-20260930-v3/`, `.codex-temp/leaf-work-demo-candidate-20261002-v6/packages/`, `.codex-temp/leaf-work-demo-candidate-20261002-v7/packages/`, and `.codex-temp/leaf-work-demo-runtime-20260930/vite-cache/`.
- Recorded deletion total: 574 files / 125,674,023 bytes. All six target paths are absent; their parent paths remain. The exact six paths had no tracked files, and the Git index hash is unchanged.
- Independent read-only scope QC: **PASS_EXACT_SIX_DISK_GENERATED_TARGET_DELETION_SCOPE**. The reviewer verified all 574 backup payload files against both manifests and the restore receipt, and checked that 14 protected files (including the local Git index/exclude, manifests, receipts, and runtime-parent scripts) retain their preflight hashes. See `C:\Users\LIN SHIH WEI\Documents\Codex\2026-10-10\codex-desktop-1-windows-c-users\outputs\LibreChat-Six-Generated-Delete-20261015\Independent-QC.md` and `Independent-QC.json`; deletion evidence is in that folder's `Deletion-Result.json` and `Preflight.json`.
- The content backup remains at `D:\LIN_RD\_backups\LibreChat\20261015-leaf-work-demo-housekeeping\payload\`; manifest: `D:\LIN_RD\_backups\LibreChat\20261015-leaf-work-demo-housekeeping\content-backup-manifest.json`. No restore or backup deletion was performed.
- No source, receipt, database, volume, service, or browser was removed or stopped. This is disk housekeeping only: it does not prove a 120 MiB RAM reduction, stop Git process fanout, or resolve the broader Codex Desktop scan issue.
- Other candidates with runtime/allowlist references or unresolved ownership remain untouched. The visible-demo supervisor/operator is still unlocated; no allowlist or surviving source/runtime pair was changed.

### 2026-10-15: user-requested local RiverChat runtime startup

The user explicitly requested that the necessary local project services be started for development and test work, including documentation work. Docker Desktop was opened, then the project root wrapper `start-leaf-chat.ps1` invoked the guarded `scripts/start-native-runtime.ps1` path. No direct Compose startup, build, image pull, startup-task installation, or other-project launch was performed.

- The legacy host-capacity gate passed before container startup: host free memory 30,932 MiB; Docker memory 31,809 MiB and 16 CPUs. Its 8,320 MiB / 6.25 CPU log label was not a configured project budget or container cap; 6.25 was not used in the gate. A post-start snapshot showed 28,338 MiB host free and about 1.14 GiB total memory across the five RiverChat containers. See `resource-cap-investigation-2026-10-15.md` for the source correction and current cap evidence.
- Running services: `api`, `web`, `admin-panel`, `mongodb`, and `leaf-postgres`. All five actual container restart policies are `no`. No other Docker containers were running in the post-start inventory.
- HTTP checks returned 200 for API readiness (`127.0.0.1:33080/readyz`), web (`127.0.0.1:33090/`), and admin health (`127.0.0.1:3050/health`). MongoDB, PostgreSQL, API, and admin-panel report healthy; web is running and has no Compose healthcheck.
- The runtime joins the existing external `leaf-voice-control` Docker network and mounts its approved CA for the API. `voice-compose.yaml` defines no Voice Engine container; no Voice Engine or other project service was started.
- The guarded startup performed the designated nonrecursive storage owner/permission initialization. The helper reports `recursive_changes:false`; in the API container it changes only the owner of `/app/logs`, and the owner plus mode `0700` of `/app/data/whatsapp-uploads`. It did not delete or rewrite database contents or volumes.
- A preceding `-CheckOnly` attempt stopped at `STORAGE_POSIX_CHECK_REQUIRES_RUNNING_API` because that mode verifies permissions through an already-running API. The normal guarded startup then completed with `RUNTIME_READY`; this was not bypassed with direct Compose commands.
- This makes the pinned local runtime available for integration work. Per `CLAUDE.md`, editing source files does not update these running immutable images; source changes still need the project's approved release/build process before they appear in this runtime. No tests or builds were run as part of startup.

### 2026-10-18 update: authorized automatic startup

After the historical checks above, the user approved enabling Docker Desktop and RiverChat login startup. The login task was configured to use the installed PowerShell 7 path. **Cold-boot behavior has not been verified**, so this records the configuration action only, not a guarantee that all services recover after a machine restart. This later setting supersedes the 2026-10-13 manual-only policy; the dated observations above remain historical. This documentation update did not start, stop, or restart services.
