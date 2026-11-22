# M07 Notebook

複查：2026-10-17；未讀用戶筆記或生成真實Daily Log。流程見 [W18](../workflows/knowledge-follow-up.md)。

| 子模組 | 頁面/能力 | 實作／接通狀態 | 驗收 |
|---|---|---|---|
| S01 筆記 | /notebook My Notes；列表/預覽/全文、搜尋、建立/編輯、來源 | UI→query→API→Mongo handler已接線 | 待驗收 |
| S02 分類 | categoryPath、階層導覽、Unfiled與子分類搜尋 | 個人分類庫與category API；不是另一套獨立資料夾權限 | 待驗收 |
| S03 歸檔/刪除 | active/archived、archive/restore、確認刪除 | owner/tenant及revision，刪除筆記不刪來源聊天 | 待驗收 |
| S04 Daily Log | 獨立tab、伺服器每日自動生成、可選手動快照、來源結果狀態 | 背景排程→依 Notebook 角色權限逐用戶生成前一日快照；POST /api/notebook/daily仍供手動補存 | 排程/權限/失敗重試需部署後驗收 |
| S05 AI互動 | leaf_save_note、leaf_search_notes | 伺服器綁user/conversation與authorizer；未存聊天不裝配 | 待驗收 |

## Daily Log來源與限制

daily.ts選取本地日期內更新的未歸檔筆記，以及當日建立、目前仍由本人擁有、非臨時/過期對話的已完成文字消息。排除附件、工具和structured-only消息；筆記與對話消息各自最多100條，內容上限50,000個JavaScript字串單位（UTF-16 code units），不是無界掃所有資料。來源時間/ID/hash及覆蓋說明隨紀錄保存。

這是有來源的日誌快照，不是模型重新推定正式工作狀態。assistant文字標為未驗證主張，不因出現在Daily Log就升為真實業務事實。伺服器預設每天Asia/Singapore 00:05執行前一日快照，僅處理未過期、未處於刪除流程，且目前角色允許Notebook USE/READ/CREATE的帳號；`notebook.dailyLog`可配置時間、時區、批次與失敗重試。服務未重啟期間會先重試未完成日期；重啟後執行最新前一日，多日停機期間的歷史補跑游標尚未持久化。唯一日誌ID使重跑不會重複建立。多個 API 副本都會啟動排程，部署時應指定單一執行副本，避免重複讀取與工作；每日 ID 會確保已存日誌冪等。UI上的手動保存只作即時快照/補存，不是每日執行前提。

## 撤回與混合版本部署

Conversation 刪除、單則訊息刪除與部分寫入後的對話匯入回滾，會先寫 owner/tenant 範圍的 Daily Log 撤回標記，再清除衍生日誌與來源資料。單則訊息刪除會先用 owner、conversation、message 三欄確認來源存在；撤回或清除失敗時不刪除來源訊息。標記待清除時，新版讀取會隱藏該日誌；舊版讀取不檢查標記，仍可能回傳快照內容。

部署含撤回寫入的版本前，先暫停 Conversation DELETE、DELETE /api/messages/:conversationId/:messageId 和 POST /api/convos/import，並排空所有不讀取撤回標記的 API 副本；確認舊副本不再服務後才恢復這些操作。已有撤回標記時不可回退到忽略標記的 Daily Log reader；若需回退，先停用 Daily Log 讀取，直到恢復相容版本。詳細發布門檻見 [Notebook API rollout gate](../../../packages/api/src/notebook/README.md)。

2026-11-15 source-currentness follow-up: the data-schemas archive/restore update path now requires a caller-injected current-source verifier before writing and checks again before returning the Daily Log. A source already reported stale is not updated; if it becomes stale during the write, the row is removed. Successful chat-message text and content-part edits also remove cached Daily Logs for that exact owner/conversation/message and invalidate the Daily Log query.

2026-11-15 read-fence follow-up: `currentDailyLogIds` now reads the owner/tenant revocation markers after reading the source messages and conversations. A marker written during source validation blocks that snapshot from being returned. If the final marker check completes before a concurrent revocation starts, the read is ordered before the revocation; content already returned to a caller cannot be retracted.

This does not cancel a response already past that read fence. The legacy single-message `DELETE /api/messages/:conversationId/:messageId` route has no current client call site; it now revokes matching Daily Logs before deleting an existing message, and fails closed if revocation fails. Physical cleanup of history-only legacy references is not verified. Do not treat these batches as completion of P4-3.

## AI與權限

save/search工具要求有效用戶ID及已保存conversation；執行時requireTenant、當前身份匹配與LEAF_NOTEBOOK CREATE/READ。沒有authorizer明確拒絕，不接受模型指定其他owner。保存筆記不會自動轉Task/To-Do、發送消息或變更權限。

## API與檔案

前綴/api/notebook：GET /、GET /categories、POST /、POST /daily、PATCH /:id、DELETE /:id。舊部署缺handler/分類/daily能力回明確503，不冒充成功空資料。

- [Notebook UI](../../../client/src/components/Leaf/Notebook.tsx)、[Categories](../../../client/src/components/Leaf/NotebookCategories.tsx)、[queries](../../../client/src/data-provider/Notebook/queries.ts)。
- [route](../../../api/server/routes/notebook.js)、[handlers](../../../packages/api/src/notebook/handlers.ts)、[daily](../../../packages/api/src/notebook/daily.ts)、[tools](../../../packages/api/src/notebook/tools.ts)。
- [shared contract](../../../packages/data-provider/src/notebook.ts)、[model](../../../packages/data-schemas/src/models/notebook.ts)。
- [foundation](../../../openspec/changes/leaf-notebook-foundation)、[organization](../../../openspec/changes/leaf-notebook-organization)：意圖/歷史記錄，以當前程式為準。

待驗收：跨用戶/tenant拒絕、舊revision衝突、分類/搜尋分頁、歸檔/刪除、AI工具裝配、日期時區、超限來源、日誌來源hash、舊部署失敗。2026-10-17 工作樹快照包含並行中的 Notebook UI 未提交修改；部署驗收前需重核同一構建，這不是目前窗口分工狀態。本輪不改該UI。
