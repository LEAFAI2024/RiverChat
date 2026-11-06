# RiverChat 現有功能更新盤點（2026-11-07）

本頁集中記錄本次可核對的功能更新，並區分共享提交版本、未提交工作樹候選與部署驗收證據。範圍只涵蓋 `docs/riverchat/` 的文件更新；程式、服務、資料庫與部署均未修改。

## 目前版本與證據範圍

| 證據層 | 本次核對 | 能證明什麼 |
|---|---|---|
| 共享 checkout Git 基線 | `codex/leaf-access-foundation`，HEAD `83b5ade605137285d5394968ef78ceb401b148a1`；最後提交日期 2026-10-20 | 可閱讀的已提交原始碼基線；不等於部署版本 |
| 本機 API 最新回報 | 統籌於 2026-11-07 後續回報：33090 API image `sha256:9aa40afebcde2003dd330dabfa395b53b11fae56007bc998722523dfebc62366`，來源 revision `fe0a9f928549492e8d93299d01fabf5fa8f2767a`，parent `0596be3b74d3d4aa7c29d5ed44e00d87001254b3`；啟動器 `RUNTIME_READY`、API healthy；`/login`、`/email`、`/work-orders` 回 200 | 只證明此 33090 本機快照的服務/路由狀態；不證明正式生產部署或整體功能驗收 |
| 共享工作樹 | 2026-11-07 本次盤點開始時，`git status` 可見逾 500 個 tracked/untracked 路徑，跨越 client、API、資料層、runtime、OpenSpec 與文件；`docs/riverchat/modules/notebook.md` 已有其他窗口修改 | 工作樹同時包含多個未提交候選；路徑變更不等於完成的功能、測試通過或可部署交付。本次保留既有修改，不覆蓋 Notebook 文件 |
| 生產／使用者驗收 | 本次未取得可識別生產版本及同版操作證據 | 不把本機 API 狀態升格為生產已部署或功能已驗收 |

截至本次盤點，過去文件的詳細源碼複查仍集中於 2026-10-17，部署證據帳本的舊版基準為 2026-10-20。以下只補充本次能指向的更新與候選，不代表已完成 18 個模組全呼叫圖的逐項重審。

## 已提交基線中可確認的更新

以下更新可在共享 HEAD 的提交歷史中追溯。它們表示程式碼曾進入此 checkout 的提交歷史，不能單獨證明已部署或通過最新版本驗收。

| 模組 | 更新內容 | 主要程式位置 |
|---|---|---|
| M01 AI Chat | SSE 不完整結束狀態有防護；steering/recovery retry 結果有明確處理；composer 草稿保留帳號範圍與來源 | [Chat handlers](../../packages/api/src/agents)、[Chat hooks](../../client/src/hooks/Chat) |
| M03 登入與 Group | 登入不再因背景 Access refresh 暫時失敗而整體不可用；登入身份校驗、登出撤銷結果及角色權限快取重試有修正 | [LEAF login](../../packages/api/src/leaf/login)、[Access client](../../client/src/data-provider/Leaf) |
| M04 Tasks | 可按需刷新本地工作查詢；未解析的選填 LEAF 關聯 ID 可為 0，頁面按 Work Order 權限控制引用呈現 | [Work provider](../../client/src/data-provider/Leaf/work.ts)、[Work service](../../packages/api/src/leaf/work) |
| M08 WhatsApp | 公司號碼指派可在 Workspace/Settings 呈現，連線交接保留指派；verified self text send、receiver 遇無法解密訊息時的存活處理，以及較安全的啟動/歸檔失敗回報 | [WhatsApp UI](../../client/src/components/Leaf/WhatsApp)、[WhatsApp API](../../packages/api/src/leaf/whatsapp)、[公司號碼](../../packages/api/src/leaf/whatsapp-company-lines) |
| M09 Contact List | 公司聯絡人入口掛入 Contacts 頁；公司聊天連結按精確來源識別解析 | [Contacts UI](../../client/src/components/Leaf/Contacts)、[Contacts API](../../packages/api/src/leaf/contacts) |
| M10 Voice | 關閉 admission 前會排空診斷事件；語音 session 關閉失敗有重試清理處理 | [Voice API](../../packages/api/src/voice)、[Voice UI](../../client/src/voice) |

## 工作樹中的未提交候選

這些是 2026-11-07 共享工作樹可見的修改或新檔，仍需各模組 owner 確認範圍、提交、檢查及整合。此表不把它們標成已部署或已驗收。

| 模組／子模組 | 可見更新方向 | 當前限制與狀態 |
|---|---|---|
| M01 AI Chat／工具發現 | 新增 `discoverLeafTools`，可把 LEAF 工具延遲載入並由 `tool_search` 發現；有 `leafToolDiscovery` 設定及 Agent assembly 接線 | 設定預設 `false`；須啟用支援 deferred tools 的設定才進入此路徑。未在本次執行測試或真實 Agent 呼叫。候選檔：`packages/api/src/agents/leafDiscovery.ts`；設定在 [config schema](../../packages/data-provider/src/config.ts) |
| M06 To-Do／定時喚醒 | 新增帶 revision、tenant/user scope、到期時間與持久 delivery envelope 的 wake adapter；檢查編輯/刪除後的 stale delivery | `notify_user` 明確拒絕；可準備 `resume_work`/`prepare_content` delivery。尚未找到接入正式 worker/source 的完整路徑；不得說一次性提醒已上線。候選檔：`packages/api/src/todo/wake.ts` |
| M07 Notebook／Daily Log | 新增伺服器端排程、授權使用者分頁、按使用者/tenant 執行快照、失敗重試與 shutdown 收尾；`api/server/index.js` 和 assigned background worker 有候選啟動接線 | 程式/接線候選在髒工作樹中；須 owner 確認設定、正式部署 worker 數、時區與停機行為。未執行排程或讀取任何使用者筆記。候選檔：`packages/api/src/notebook/scheduler.ts`、`api/server/services/notebookDaily.js` |
| M10 Voice／診斷與可靠性 | 客戶端 room 增加 reconnect/timeout/播放關聯事件、benchmark 輸出關聯及重複 disconnect 合併；server admission/journal close 行為也有候選變更 | 僅工作樹程式與測試檔差異；未連接 Engine、未錄音、未驗證硬體資源實際釋放。對照 [room.ts](../../client/src/voice/room.ts) 與 [admissions.ts](../../packages/api/src/voice/admissions.ts) |
| M16 管理後台／觀測 | 新增 admin usage/context metrics 與 diagnostics 服務及路由候選 | 端點掛載、角色授權、資料來源、可見 UI 及數值準確性均需 owner/同版環境確認；未呼叫端點。候選檔：`packages/api/src/admin/usage.ts`、`packages/api/src/admin/diagnostics.ts` |
| M17 Runtime／備份 | 可見 runtime preflight/備份保留/啟動策略候選；包括 no-reversion 與 WhatsApp 備份腳本 | 檔案存在不等於主機排程、保留政策或備份還原已執行；不得執行這些腳本來補文件證據。見 [runtime docs and scripts](../../infrastructure/runtime) 與 [runtime scripts](../../scripts) |
| M08 WhatsApp／M09 Contacts | 相關 UI、API、provider 有大量候選狀態與回歸測試調整，涉及 media、audio、search、forward、read position、contact references、sync/session | 目前 diff 同時包含測試與程式、跨窗口未提交內容；需依登記 owner 分批核對行為和交付 SHA，不能只由路徑數推論新增能力 |

其他已修改區域包含 Skills、MCP settings/tools、Auth/Group、Work Orders、Admin UI、聊天訊息呈現、檔案流程與 runtime Compose。因為共享變更未按單一 owner/提交封裝，本次不將各區域的髒差異改寫成穩定功能契約；先由模組 owner 收斂並附來源/檢查證據。

## 驗收與下一步

| 狀態 | 目前可列項目 |
|---|---|
| 已確認（有限範圍） | 共享 checkout HEAD 與路徑狀態；統籌回報的本機 33090 image/revision、健康狀態及三個 HTTP 200 回應 |
| 局部已驗證 | K 在統籌指定的 33090 對 Hillcrest 指定日期執行工單查詢並取得結果；首次查詢回 `INVALID_WORK_SQL`，重試成功。這只驗證一次指定查詢的重試結果 |
| 仍阻塞 | `INVALID_WORK_SQL` 的首次失敗原因待 K 查明；P0 正式頁面驗收尚未完成；Email 私人 Memory/MCP 尚未完成；Hub 試點仍未完成。上述為統籌 2026-11-07 後續回報 |
| 待補證據 | `fe0a9f` Hub 工單探索之失敗根因、不同篩選條件/邊界案例及正式頁面流程；各候選模組的 owner/正式主線 SHA、同版測試結果、前後端/API image 對應及使用者驗收 |
| 本次未做 | 未跑測試或 typecheck；未操作瀏覽器、模型、MCP/PMS、WhatsApp、Voice、資料庫、Docker 或部署；未修改 `docs/riverchat/modules/notebook.md` |

### 建議的文件整理順序

1. 先依模組登記表逐一確認 owner、正式分支/主樹、交付 base/head 和哪些工作樹差異屬於該模組。
2. 每個 owner 提交可獨立核對的候選後，再更新對應模組詳情及 Workflow；未提交候選維持在本盤點的候選欄。
3. 取得同一版本部署證據後更新 [部署與驗收證據帳本](governance/verification-status.md)，分開寫「服務健康」「路由回應」「功能實測」與「使用者驗收」。
4. 先更新 [Module Catalog](module-catalog.md) 與 [Capability Matrix](capability-matrix.md) 的摘要，再回鏈到模組詳情，避免摘要和專篇各自漂移。

統籌版本回報來源：BB NEW 2，2026-11-07；本窗口未對 image 做獨立 registry 核對或重新操作 API。工作樹統計於 2026-11-07 本機 `git status --short` 讀取；未提交修改歸屬由各模組窗口確認。
