# Skills、Memory、To-Do與Notebook Workflow

複查：2026-10-17。來源為當前程式；真實操作皆待驗收。模組：[Skills](../modules/skills.md)、[Memory](../modules/memory.md)、[To-Do](../modules/todos.md)、[Notebook](../modules/notebook.md)。

## W15 Skill載入與使用

部署skill或使用者匯入/建立→驗證路徑/格式/資源權→列表/分享/啟用狀態→Agent按accessibleSkillIds解析手動及always-apply選擇→注入目錄/指令→依Agent工具及本回合Skill宣告的工具形成有效工具集合，再受執行期註冊與授權檢查→產生結果。

完成判據不是“有SKILL.md”，而是指定構建載入且該回合可見並實際採用。缺工具/權限時回報來源缺口；Skill提及排程不構成已註冊喚醒。

## W16 Memory管理與模型使用

用戶開Memories→角色/本人範圍讀取→按共享或Agent分區新增/編輯/刪除→檢查token上限→保存。Opt-out走preferences。Agent初始化另判功能/設定/許可，符合才裝配工具與上下文；不能因CRUD成功推斷模型已使用或Opt-out效果已生效。

權限或分區錯誤、token超限或寫入服務失敗不可回報寫入成功；上下文讀取失敗會記錄錯誤並以空內容繼續，不能因此宣稱記憶已載入。記憶內容不是當前PMS狀態的權威。

## W17 待辦與持續執行

| 路徑 | 步驟 | 真實終點 |
|---|---|---|
| 一次性待辦 | 用戶輸入時間/目的→LEAF_TODOS gate→Schema/owner/revision→保存或完成/取消 | 保存個人紀錄；沒有通知/Agent dispatch保證 |
| Recurring | 切Recurring→SchedulePanel→指定Agent/指令/頻率/時區→Schedule API→既有引擎→durable trigger→執行記錄 | 實際occurrence結果才證明該次執行 |
| 一次性wake adapter | prepareTodoWake/source guard程式存在 | 缺production source/enqueue/worker/completion，保持blocked/unactivated |

```mermaid
flowchart TD
 A[To-Do頁面] --> B[One-time紀錄]
 A --> C[Recurring Schedule]
 B --> D[保存/編輯/完成/取消]
 D --> E[通知派送未接通]
 C --> F[Schedule引擎]
 F --> G[Durable Agent trigger]
 G --> H[當次授權執行與結果]
```

不能用Schedule成功代替leaf_todos通知驗收；不能將notify_user改解釋為執行工作。取消/改期與dispatch必須有真正跨副本原子admission，現有一次性adapter未具備正式接線。

## W18 Notebook與Daily Log

手動筆記：輸入→角色/owner/tenant檢查→revision-safe保存→列表/分類更新。AI保存/搜尋：已保存聊天→伺服器安裝工具→逐次authorizer/身份檢查→筆記持久化/來源回傳。

Daily Log：用戶選日期，使用瀏覽器時區→POST daily→選取有限本人筆記/完成文字消息→驗證來源與hash→保存/回傳結果→查看來源。它不是自動排程，也不發送外部消息。歸檔/恢復/刪除只變更Notebook，不刪原始對話或修改Task。

## 驗收證據

記錄構建、登入身份範圍、實際入口、存取/拒絕結果、來源時間與執行記錄。優先檢查Skill ACL/啟用、Memory分區/Opt-out、To-Do儲存與未派送區別、Schedule occurrence、Notebook來源/日期與revision衝突。此次未運行測試、建立排程、喚醒Agent或寫入個人資料。
