# M07 Notebook

複查：2026-10-17；未讀用戶筆記或生成真實Daily Log。流程見 [W18](../workflows/knowledge-follow-up.md)。

| 子模組 | 頁面/能力 | 實作／接通狀態 | 驗收 |
|---|---|---|---|
| S01 筆記 | /notebook My Notes；列表/預覽/全文、搜尋、建立/編輯、來源 | UI→query→API→Mongo handler已接線 | 待驗收 |
| S02 分類 | categoryPath、階層導覽、Unfiled與子分類搜尋 | 個人分類庫與category API；不是另一套獨立資料夾權限 | 待驗收 |
| S03 歸檔/刪除 | active/archived、archive/restore、確認刪除 | owner/tenant及revision，刪除筆記不刪來源聊天 | 待驗收 |
| S04 Daily Log | 獨立tab、日期/時區與手動產生/保存、來源結果狀態 | POST /api/notebook/daily→generateDailyLog；有來源驗證與界限 | 手動生成待驗收；自動每日觸發未確認 |
| S05 AI互動 | leaf_save_note、leaf_search_notes | 伺服器綁user/conversation與authorizer；未存聊天不裝配 | 待驗收 |

## Daily Log來源與限制

daily.ts選取本地日期內更新的未歸檔筆記，以及當日建立、目前仍由本人擁有、非臨時/過期對話的已完成文字消息。排除附件、工具和structured-only消息；筆記與對話消息各自最多100條，內容上限50,000個JavaScript字串單位（UTF-16 code units），不是無界掃所有資料。來源時間/ID/hash及覆蓋說明隨紀錄保存。

這是有來源的日誌快照，不是模型重新推定正式工作狀態。assistant文字標為未驗證主張，不因出現在Daily Log就升為真實業務事實。沒有找到自動每日觸發的證據，不把POST生成端點寫成已在每日運行。UI的日期/時區必須與來源選取一致。

## AI與權限

save/search工具要求有效用戶ID及已保存conversation；執行時requireTenant、當前身份匹配與LEAF_NOTEBOOK CREATE/READ。沒有authorizer明確拒絕，不接受模型指定其他owner。保存筆記不會自動轉Task/To-Do、發送消息或變更權限。

## API與檔案

前綴/api/notebook：GET /、GET /categories、POST /、POST /daily、PATCH /:id、DELETE /:id。舊部署缺handler/分類/daily能力回明確503，不冒充成功空資料。

- [Notebook UI](../../../client/src/components/Leaf/Notebook.tsx)、[Categories](../../../client/src/components/Leaf/NotebookCategories.tsx)、[queries](../../../client/src/data-provider/Notebook/queries.ts)。
- [route](../../../api/server/routes/notebook.js)、[handlers](../../../packages/api/src/notebook/handlers.ts)、[daily](../../../packages/api/src/notebook/daily.ts)、[tools](../../../packages/api/src/notebook/tools.ts)。
- [shared contract](../../../packages/data-provider/src/notebook.ts)、[model](../../../packages/data-schemas/src/models/notebook.ts)。
- [foundation](../../../openspec/changes/leaf-notebook-foundation)、[organization](../../../openspec/changes/leaf-notebook-organization)：意圖/歷史記錄，以當前程式為準。

待驗收：跨用戶/tenant拒絕、舊revision衝突、分類/搜尋分頁、歸檔/刪除、AI工具裝配、日期時區、超限來源、日誌來源hash、舊部署失敗。2026-10-17 工作樹快照包含並行中的 Notebook UI 未提交修改；部署驗收前需重核同一構建，這不是目前窗口分工狀態。本輪不改該UI。
