# 部署與驗收證據帳本

更新日期：2026-10-20（Asia/Singapore）。此帳本記錄收到的有界證據，補充各模組2026-10-17的源碼盤點。**局部驗收通過不等於整個模組已驗收。** 本窗口只讀Git/協調窗口回報，沒有操作Docker、服務、正式DB、模型、麥克風或真實消息。

後續更新：2026-10-21，見E06。下列E01–E05的映像/測試/同步均保留為當時快照，不當作目前正式服務已重新核實。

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

## E06 新統籌交接：整合候選不是正式部署

2026-10-21由新統籌「BB Liver Chat 總管 - NEW」（chat ID `01a15e2f-9143-7170-87bb-dc52b4eef68b`）直接提供有界回報。本窗口只唯讀核對Git，不執行候選程式或正式服務操作。

| 層次 | 已確認事項 | 仍未確認事項 |
|---|---|---|
| 整合候選 | `codex/batch-integration-recovery-20261021`在回報時到`613ac81f4420a928b72cde08d894b0e26f3b0a58`；本窗口核對commit存在及be303是其祖先 | 分支後續可能移動；不能以此SHA或其parent聲稱已部署 |
| 正式版本 | 新統籌表示最近使用者/舊窗口回報仍為`be303f9941ddd7589a0fbdbc0e648406e0128212` | 本輪未獨立驗證正式source、API/web/admin digest、啟用時間或健康；不是新的production receipt |
| 部署/使用者驗收 | 新統籌明確表示本輪候選尚未部署、未切正式服務、未做使用者功能驗收 | 需正式版本與操作收據後才可更動部署驗收狀態 |

候選新增內容如下，僅確認Git及統籌報告中的交付範圍；不把commit主旨當作行為已驗收：

| 來源commit | 交付範圍 | 狀態與限制 |
|---|---|---|
| `c530505ed` | Voice live caption overlay removal | 已在該候選；不是正式語音體驗驗收 |
| `be2eab1c1` | request-memory cache按user分區；候選有merge `a50acec0d` | 已在候選；不是跨使用者隔離已通過正式驗收 |
| `ea2b44f98` | Tencent isolation/deletion gate證據文件 | 新統籌記錄source validation為blocked release gate；沒有連接私人資料，不代表Tencent整合已完成 |
| `cdf35a427` | OpenID snapshot重新讀取失敗時fail-closed | 已在候選；本輪沒有重跑測試、登入或拒絕情境 |

### 目前缺項與阻塞分類

- **部署證據待補**：新API/web/admin及相關元件digest、source/overlay/shared/frontend manifest、啟用時間與rollback point；E01舊快照不補足這些缺項。
- **資料時效待補**：Tasks指定項刷新及目前同步ledger的runId/時間/total/captured/failed/sourceCompleteness。10/19的425 Tasks/120工單快照不升級為10/21最新結果。
- **授權實測待補**：AccessRight刷新、Group/角色失權拒絕，以及MCP工具註冊/調用/批准的live證據。本輪無新可引用production測試。
- **候選release gate仍阻擋**：Tencent來源驗證/隔離刪除gate依新統籌仍blocked；不自行連接私人資料或將測試文件存在改寫成通過。
- **其他場景維持原標籤**：Voice連續對話/掛斷重連、WhatsApp發送/備份及各模組使用者驗收，沒有新收據就不升級。既有測試阻塞也不憑新commit自動清除。

此更新在以`613ac81f4`為基準的文檔專用臨時worktree完成，僅修改本帳本。Typecheck與功能測試不適用此次純文檔差異；文檔檢查不等於上述候選已可部署。正式服務與跨owner程式仍由新統籌安排。

## E07 WhatsApp備份候選交付：尚未部署或還原驗收

2026-10-21新統籌（來源同E06）直接回報：E06文檔已納入更新後候選`c702e0a55ed95771d35058e1e1c1cc9b2914d13c`，其中新增WhatsApp backup交付。**這是候選整合證據，不是正式部署收據**；E06的`613ac81f4`保留為當時歷史快照。

### 提交與路徑

本窗口唯讀Git確認backup來源commit `ef5615902da13e14f26b5f6e22cbda86a685be78`存在，parent為`613ac81f4420a928b72cde08d894b0e26f3b0a58`，且是上述`c702e0a55`候選的祖先。該交付僅四檔：

- `infrastructure/runtime/whatsapp-backup.md`
- `scripts/backup-whatsapp-runtime.test.cjs`
- `scripts/native-whatsapp-backup.cjs`
- `scripts/native-whatsapp-backup.ps1`

交付說明為原子發布WhatsApp備份資料：兩份來源樹一起staging、驗證後以目錄rename發布；未完整run沒有有效manifest，不應還原。此處只核對Git範圍與交付說明，不宣稱本窗口已驗證檔案系統中斷、writer排他或還原行為。

### 驗證來源歸屬

| 證據提供者 | 回報結果 | 本窗口的核對／限制 |
|---|---|---|
| Backup owner，經新統籌轉述 | 三套focused測試56/56；ESLint、Prettier、PowerShell AST、JS syntax、diff check通過 | 本窗口未重跑；未收到三套命令、逐套結果收據與hash，不把56加到既有測試計數 |
| 新統籌整合端 | 整合後diff check與node syntax通過 | 僅候選整合檢查，不是正式運行或使用者驗收 |
| 本文檔窗口 | 唯讀確認commit、parent、四檔範圍、候選包含backup提交及E06文字 | 此批只更新帳本，沒有執行備份、鎖定writer、建立/啟動容器或還原資料 |

### 仍阻塞／待補證據

1. 候選仍未部署、未切正式服務、未做live writer fence／restore／使用者驗收；不能將`c702e0a55`或`ef5615902`稱為正式運行版本。
2. 仍需唯一服務owner提供已授權的正式writer fence證據、對應run/manifest/hash、隔離還原結果與使用者驗收；此帳本不觸發這些操作。
3. 需要候選測試命令與原始結果、實際部署時的source/image manifest、啟用時間及rollback點，才能補足版本與驗收鏈；E01舊image與E05前端來源不能代替。
4. E06其餘缺項不因backup候選合入自動解除：AccessRight/MCP live、Task同步時效、Tencent gate、Voice與其他模組驗收仍維持原有未確認／阻塞標籤。

本批在精確`c702e0a55`基準的任務專用臨時worktree只追加E07；純文檔typecheck/功能測試不適用。本窗口交付提交不代表候選已發布。

## E08 2026-11-07 33090 最新 API 与 Hub 工单探索（BB NEW 2）

本节补充比 2026-11-07 0596be3 快照更新的本机 API 回报；E01–E07 均保留各自时间点，不以本节覆盖历史。

| 项目 | 最新回报 | 可证明范围 |
|---|---|---|
| API image | sha256:9aa40afebcde2003dd330dabfa395b53b11fae56007bc998722523dfebc62366 | 统筹指定的本机 33090 快照 |
| Source revision | fe0a9f928549492e8d93299d01fabf5fa8f2767a，parent 0596be3b74d3d4aa7c29d5ed44e00d87001254b3 | 含 Hub 工单探索及公司 WhatsApp Agent 只读工具；本窗口核对了 WhatsApp source，但未独立核验 image provenance |
| Runtime/API/路由 | 启动器 RUNTIME_READY，API healthy；/login、/email、/work-orders HTTP 200 | 证明服务健康与路由可响应，不证明各页面/功能通过 |
| Hub 日期工单查询 | K 在 Hillcrest 指定日期查询取得结果；首次 SQL 返回 INVALID_WORK_SQL，重试成功 | 一次查询路径取得结果；不代表其它日期/筛选条件或 Hub 试点完整验收 |
| 已知故障 | 单一 SELECT 末尾分号被包入子查询，SQLite 因该 SQL 结构拒绝 | K 回报 D3 正在修复；修正版尚未上线，故障根因/修复不作为已验收功能 |
| 仍待验收 | P0 正式页面、Email 私人 Memory/MCP、Hub 试点 | 均未完成对应功能与使用者验收 |

此前 0596be3 的 API image sha256:b1ded761f8086f0a4357b8860371dd0048fa5d9645e093468d8c97adf5652340 是前一时间点，不再标为最新。以上均为 BB NEW 2 转报，本窗口未操作 33090、浏览器、数据库、模型或服务。


## E09 2026-11-07 更正：公司 WhatsApp Agent 只读工具

统筹补充 33090 对应 source revision `fe0a9f928549492e8d93299d01fabf5fa8f2767a` 的 WhatsApp 工具定义与注册位置。此前旧盘点把“Agent 无 WhatsApp 查询工具”写成当前结论，现由本节更正；E08 其余部署、Hub 与待验收边界保持不变。

### 源码确认

- `packages/api/src/leaf/whatsapp/assistant-tools.ts` 定义 `leaf_company_whatsapp_lines`、`leaf_company_whatsapp_chats`、`leaf_company_whatsapp_messages`。直接只读工具只访问分配给当前用户的已验证公司号码及已捕获数据；messages 支持搜索、时间窗口和 cursor 分页，不提供发送/回复操作。
- `packages/api/src/leaf/login/runtime.ts` 仅在 `LEAF_WHATSAPP_COMPANY_LINES_ENABLED=true` 且当前认证 scope 有有效 Group 时装配 read port；执行时再检查 `LEAF_WHATSAPP READ`、runtime ready 及请求 Group 属于当前对话 scope。`packages/api/src/leaf/whatsapp/runtime.ts` 进一步限制为当前用户在该 Group 已获指派、公司号码身份已验证且接收政策启用的号码。
- `packages/api/src/agents/initialize.ts` 按 action/read port 选择注册路径。普通 read port 注册只读工具；action port 存在时走治理工具路径，并要求 `endpoints.agents.toolApproval.enabled=true`。
- 同提交还包含初始化与运行范围测试用例，但本窗口未运行测试。source 中存在代码/测试不证明 33090 image 实际包含该提交，也不证明真实帐号可成功读取。

### 状态与待补证据

| 维度 | 状态 | 证据边界 |
|---|---|---|
| 实现 | 已确认（source） | `fe0a9f9` 有三个 company-line 工具定义与 read/action 注册分支；仅限公司 line，不是个人 WhatsApp 通用查询 |
| 接通 | 源码链路已确认；运行部署待核 | READ 权限、当前对话 Group、用户指派、验证身份与接收政策都参与限制；未独立核对 image/source manifest |
| 测试 | 测试用例存在，未执行 | 初始化用例覆盖注册条件；runtime 用例覆盖越权 Group 拒绝；不能登记为本窗口通过 |
| 验收 | 待验收 | 需同一部署版本中检查 Agent 实际工具清单；用获授权公司账号验证列号→聊天→消息分页读取，并验证无权 Group/未指派号码失败及撤权生效 |

仅修正 Agent 查询能力的描述；WhatsApp 页面、摘要、音讯转录、发送审批、provider 连接及其它模块的原验收状态不随本节升级。
