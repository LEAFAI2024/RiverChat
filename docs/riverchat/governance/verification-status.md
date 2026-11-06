# 部署與驗收證據帳本

> 最新本機版本回報見文末 2026-11-07 更新。下方 2026-10-20 證據保留為歷史快照，不代表目前部署。

歷史主體：2026-10-20（Asia/Singapore）；最近追加：2026-11-07。此帳本記錄收到的有界證據，補充各模組源碼盤點。**局部驗收通過不等於整個模組已驗收。** 本窗口只讀Git/協調窗口回報，沒有操作Docker、服務、正式DB、模型、麥克風或真實消息。

## 證據來源與分類

| 編號 | 來源 | 可證明與限制 |
|---|---|---|
| E01 | 統籌「BB Liver Chat 總管」，chat ID `01a0e253-78d8-70d3-9e22-dc53a400a946`，2026-10-20直接回覆 | 統籌表示已唯讀核對正式image/健康及下列局部驗收；本窗口未獨立重測 |
| E02 | Task owner「盤點 River Chat 現有結構 2」，ID `01a12d20-592f-79a0-915b-facf81cbc439`，讀取最近完成回報 | Task同步數量層次、實測摘要、提交與測試限制；原始Chrome截圖/HTTP/ledger收據路徑尚未提供 |
| E03 | WhatsApp owner「WhatsApp 公司號碼與資料延續交付」，ID `01a14051-e0af-7ab1-8c62-02e93a68a834`，讀取最近完成回報 | 修正提交及focused test結果；不等於全部提交已部署 |
| E04 | 本窗口2026-10-20唯讀Git | 本地存在90adad267、3ee61fb41等提交；讀取時HEAD=2353becd7。HEAD不是運行image來源證明 |
| E05 | 統籌補交Task來源收據；本窗口唯讀核對Git與本機兩份建置文件 | a12df7ae3的parent/diff、兩文件SHA256、manifest的390項與asset宣告可獨立核對；未重建390檔或檢查正式image。provenance部署敘述已更正，區分未直接部署的standalone candidate與後續正式overlay；仍缺overlay部署收據 |

分類：**局部已驗收（轉述）**＝負責窗口在指定部署上報告已實測；**程式/測試已驗證**＝局部測試或提交證據，不是部署驗收；**已知阻塞**＝有明確失敗或依賴缺失；**待補證據**＝無足夠證據，不猜成功或失敗。後續每筆證據須補實測時間、版本、來源檔/收據與實測範圍；聊天回報目前是可追溯來源但非原始測試附件。

## 正式部署識別（E01）

以下為統籌2026-10-20核對時快照，非持續監控。UTC轉新加坡時間加8小時；建立時間不是部署完成或驗收時間。

| 元件 | 映像digest | 容器建立時間（SGT） | 回報狀態 |
|---|---|---|---|
| API | `sha256:22335bd1a99a09655bb1ea30ab900cdacfed90836bd1bc70375e2335af72c848` | 2026-10-20 06:14:17（原2026-10-19 22:14:17 UTC） | healthy |
| web | `sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236` | 2026-10-20 04:54:48（原2026-10-19 20:54:48 UTC） | running；不等同功能全部正常 |
| admin | `sha256:1091806036f9489d12e5ea0ab63432fff4c1b62d55fe46d00c409a94f4af1f99` | 2026-10-20 01:32:38（原2026-10-19 17:32:38 UTC） | healthy；未有後台操作新驗收 |

- release.env CAS SHA256：`77fc49ef9c6d706e8732c55e7c948dbada64763b31637a2a30cd030af4f25584`。只記版本fence，不收錄檔案內容或秘密。
- API label revision：`5c57734d7acb7356c3b6ff11d75ad711eae1c641`；**僅基底來源標記，不代表全部overlay**。完整source/image manifest仍待補。
- Task前端資產：`assets/index.CBO2malA.js`，SHA256 `f6418089e904c52fb49258390bead1c3a463f0953d351db2209b0b31a829657c`。
- 候選074060曾失敗；正式回到修正版22335。不能把其他候選、最新Git HEAD或後續小提交自動當作該正式image內容。

## 局部已驗收（E01/E02轉述）

| 項目 | 已報告觀察 | 可以下的結論 | 不包含 |
|---|---|---|---|
| Tasks列表 | Hillcrest /tasks顯示100 captured；API33080 /readyz=200，web /tasks=200 | 指定部署的此登入範圍列表可開 | 全部Group/角色、完整Group庫存、全系統驗收 |
| Tasks搜尋/詳情 | 搜尋Task #2032；詳情A-4-2、3個Subtasks與工單引用WO1111 | 該記錄的搜尋/詳情/引用呈現通過 | WO1111完整詳情或寫入權、全部Task |
| Tasks刷新 | Refresh成功，Chrome console空 | 該次UI刷新通過 | 新全Group同步完成、所有錯誤情境 |
| WhatsApp讀取/連線 | 正式22335上Chrome聊天清單/本人chat載入；PG phase=connected且有效lease；API startup/request錯誤0 | 此部署、該次讀取與lease狀態有正向證據 | 實際self-send、附件、轉發、交接/公司資料遷移、長時間穩定 |

Tasks舊故障根因由統籌確認為前端拒絕合法house_id=0/complaint_id=0；修正源bee150224，回報55個focused pass。零關聯ID不是損壞資料。這是故障修正/局部恢復證據，不宣稱無其他問題。

## 歷史同步快照與數量口徑（E01/E02）

| 資料層 | 回報數量／時間 | 解釋 |
|---|---|---|
| work_system_tasks / Group 764 | active Tasks 425；同步425/425 | AI SQL的Group系統庫存，不是舊UI account capture |
| 系統Work Orders | 120/120，失敗0 | 只對該次完整同步快照成立 |
| 最後回報完整同步 | 2026-10-19 01:34:08–01:34:49 SGT，completed | 2026-10-20是否已有更新未確認；不可稱現在最新 |
| work_task_captures | 200 rows去重後100個Task；UI每頁25 | 不是425同步漏成100；兩條資料路徑 |
| SQL列數 | 單次結果最多100列 | 不是Group只有100筆；COUNT可對授權快照計算，仍須核對完整性與日期 |

不得把歷史completed或一次Refresh成功當成今日完整同步。需提供當前runId/Group/來源total/captured/failed/時間/failures及sourceCompleteness原始摘要，才能升級freshness狀態。

## 程式與測試證據，不等於部署

| 範圍 | 回報成果 | 限制 |
|---|---|---|
| Task零關聯ID修正 | 可解析來源為a12df7ae3；55 focused pass見E01及E05建置文件轉述 | 原bee150224物件目前不可得，不能獨立核對cherry-pick等價；未重跑測試、不與其他測試相加 |
| Task後續 | 90adad267（11個work/login paths）、3ee61fb41（2個runtime scope修正）；owner回報Prettier/ESLint/diff通過 | 後續提交未據此證明已部署；完整overlay manifest待補 |
| Task Jest/TS | owner最近回報Jest因缺packages/chat/dist/index.cjs阻擋；TS127個工作區錯誤，修改Task檔未見錯誤 | 不是整體typecheck通過；不能用55 focused取代這次阻塞 |
| WhatsApp | 2d4b98a63修SQL參數；4a28cdfab接收器處理undecryptable_message，111/111 pass；2353becd7補PoolClient type | owner回報sendHistory 2/2 pass，sendPostgres33需PG而skipped；沒有因此部署或真實發送證據 |

## 仍阻塞與待補證據

| 分類 | 項目 | 下一份必要證據／協調歸屬 |
|---|---|---|
| 已知測試阻塞 | Task Jest缺chat dist；TS工作區127錯誤 | 統籌安排Task/共享包owner提供同版本建置產物與focused重跑；本窗口不build或修程式 |
| 待確認時效 | 同步最新仍停在10/19回報 | 統籌/Task/runtime owner提供當前ledger與失敗摘要；不自行觸發同步 |
| 待補版本 | API基底label不能覆蓋overlay | 統籌提供目前不可變image→source/前端/共享包manifest與切換時間 |
| 待補安全驗收 | AccessRight刷新、角色/Group拒絕、高風險刷新、撤銷/過期 | 統籌表示無新可引用證據；需owner的版本/場景/sanitized回應與時間，不記密鑰 |
| 待補工具驗收 | MCP註冊、Schema、實際調用、批准/拒絕、execute/resource/actor、Wiki動作/Token | 目前無新實測，保留未確認；程式中的明確gate不等同測試通過 |
| 未驗收 | WhatsApp self-send及附件/轉發 | WA owner與唯一部署owner按授權測試對象/內容安排；讀取成功不算送達 |
| 待補 | Notebook每日排程、一次性To-Do、Memory/Skill、Voice、Contacts、後台等 | 仍以模組文件的實作/條件/阻塞記錄為準；新Notebook描述由原owner核對，不覆蓋其改動 |

此處沒有把缺證據寫成服務故障，也沒有要求重啟/切版。服務動作由統籌唯一安排；本窗口只接收可引用收據並更新docs/riverchat/。

## E05 Task來源／建置補充：不是部署收據

2026-10-20收到統籌補充並完成以下唯讀核對：

- 可解析來源commit：`a12df7ae3b07b6f92731a0c6e74433b30a310cfa`，parent `5c57734d7acb7356c3b6ff11d75ad711eae1c641`。
- diff只涉及 `client/src/data-provider/Leaf/work.ts` 及 `work.spec.tsx`。選填house_id/complaint_id及Subtask work_order_id的驗證由正整數放寬為非負整數；記錄ID本身仍需正整數。零表示未解析/無關聯，不是有效關聯。
- 新增回歸案例名稱：`Task list and detail accept zero-valued optional LEAF reference IDs`。本窗口核對案例存在，沒有執行案例。
- 原`bee150224`物件目前不可得。文件寫cherry-picked不等於本窗口已證明兩者patch一致；維持來源等價待補。

| 文件 | 本窗口實算SHA256 | 唯讀核對內容 |
|---|---|---|
| `D:\LIN_RD\_tmp\LibreChat\task-ui-house-id-zero-20261020\build-provenance.md` | `870afe02997ae61f6853cc679ffbdf2c34cbfe4d7e5cd41a16534ad535f5fc84` | 來源、recipe、歷史測試與更正後部署邊界 |
| `D:\LIN_RD\_tmp\LibreChat\task-ui-house-id-zero-20261020\frontend-dist-manifest.json` | `d120608526f9a60bf1495adfefb72f1e85d0bc116974694cfa936b5fcd2fd010` | files陣列390項；含下列asset記錄 |

manifest宣告`assets/index.CBO2malA.js`的SHA256為`f6418089e904c52fb49258390bead1c3a463f0953d351db2209b0b31a829657c`，與E01統籌回報的正式asset一致。這是manifest宣告值比對，不是本窗口重新hash所有bundle或檢查image內asset。

2026-10-20來源owner已更正provenance部署段落，本窗口重新實算上述新hash並讀取更正內容。現在明確區分：standalone Task candidate `1f82998c...`未直接部署；依統籌回報，後續正式`22335bd1...`是繼承此Task dist的另一個overlay。該證據目錄沒有後續overlay的image/release pin/啟用時間，**仍不能作正式部署證明**。更正前資料依owner回報保留於provenance-history；本窗口未另核歷史副本。此次是來源文件修正，不是部署或測試重新通過，也未重建/逐檔核390份bundle，bee150等價限制不變。正式image及Chrome結果仍以E01/E02有界運行回報為準；完整正式overlay manifest、原始Chrome/HTTP/ledger收據仍待統籌補齊。

## 2026-11-07 本機 API 版本歷史回報（BB NEW 2）

統籌於 2026-11-07 回報以下唯讀狀態；本窗口未自行連線或重測：

| 項目 | 回報值 | 證據邊界 |
|---|---|---|
| API image | `sha256:b1ded761f8086f0a4357b8860371dd0048fa5d9645e093468d8c97adf5652340` | 本機 33090 的先前快照；後續已被下方 revision 取代，不是正式生產版本識別 |
| Source revision | `0596be3b74d3d4aa7c29d5ed44e00d87001254b3`，parent `aef6693e` | 統籌稱僅額外加入 P0 快取四檔；本窗口未獨立核對 image provenance 或 diff |
| 服務狀態 | API healthy | 僅服務健康 |
| 路由 | `/login`、`/email`、`/work-orders` 回應 200 | 只證明路由可回應；未驗證登入、私人信箱、工單操作或 UI 同版本行為 |
| P0 Chrome | 尚未完成 | 待補使用者可見流程及對應版本證據 |
| Email Private Memory/MCP | 尚未完成 | 待 owner 提交同版功能及權限隔離證據 |
| Hub 試點 | 當時候選 `fe0a9f` 尚未上線 | 這是初次回報快照；以下後續回報已更新 33090 image revision，但 Hub 試點仍未完成驗收 |

以上是統籌當時回報，隨後於 2026-11-07 更新 33090 快照如下；本窗口沒有執行 API、瀏覽器、資料庫、模型或服務操作。

### 2026-11-07 後續快照：Hub 工單探索（BB NEW 2）

| 項目 | 最新回報 | 證據邊界 |
|---|---|---|
| API image | `sha256:9aa40afebcde2003dd330dabfa395b53b11fae56007bc998722523dfebc62366` | 本機 33090 最新回報 |
| Source revision | `fe0a9f928549492e8d93299d01fabf5fa8f2767a`，parent `0596be3b74d3d4aa7c29d5ed44e00d87001254b3` | 統籌稱只加 K 的 Hub 工單探索；本窗口未獨立核對 image provenance 或 diff |
| 啟動/健康/路由 | 正式啟動器 `RUNTIME_READY`、API healthy；`/login`、`/email`、`/work-orders` 回 200 | 只證明此本機版本服務健康及路由可回應，不代表功能完整驗收 |
| 工單日期查詢 | K 在正式 33090 查 Hillcrest 指定日期並取得結果；首次 SQL 回 `INVALID_WORK_SQL`，重試成功 | 一個帶重試的查詢有結果；首次失敗原因待 K 查明，其它日期/條件、正式頁面及使用者驗收仍待補 |
| 未完成 | P0 正式頁面驗收；Email 私人 Memory/MCP；Hub 試點完整驗收 | 仍是阻塞/待補項，不因 API revision 已更新而視為完成 |

此更新把 `0596be3` 保留為歷史快照、將 `fe0a9f` 記為 33090 最新回報版本。它不更新 2026-10-20 歷史 image，也不代表正式生產部署。本窗口未重測上述操作。
