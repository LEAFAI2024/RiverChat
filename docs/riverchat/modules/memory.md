# M12 Memory

複查：2026-10-17；依程式說明，未讀私人記憶、DB數量或實際模型上下文。參見 [Workflow](../workflows/knowledge-follow-up.md)。

| 子模組 | 頁面/API與用途 | 實作／接通 | 驗收 |
|---|---|---|---|
| S01 個人共享 | Memories側欄；GET /api/memories | 有列表、排序、token使用量與設定回應 | 待驗收 |
| S02 Agent分區 | 記憶帶agentId，與共享pool分開 | GET列出本人所有分區；寫入/修改/刪除依agentId定位；顯示Agent名稱只查可VIEW資源 | 隔離與實際Agent注入待驗收 |
| S03 增改刪 | POST /、PATCH /:key、DELETE /:key | 驗證登入與角色、key/value及分區token限制 | 待驗收 |
| S04 Opt-out | PATCH /preferences與相關UI | 有toggleUserMemories路徑及OPT_OUT權限 | 偏好到模型執行效果待驗收 |
| S05 AI工具 | initialize註冊memory工具/usage guard | 須功能、配置、用戶許可及Agent執行路徑成立；不是所有Agent預設擁有 | 待實際聊天驗收 |

## 語意與權限

Memory是可更新的持續記憶，不是Notebook筆記，也不是PMS正式記錄。模型記住某個工單狀態不代表狀態仍最新，執行前仍應讀原始來源。

route分別使用MEMORIES USE+READ/CREATE/UPDATE/OPT_OUT。當前DELETE檢查使用UPDATE權限；文件照實記錄，不改稱獨立DELETE門禁。agentId沒有提供時是個人共享pool，不能當作所有Agent資料的無界存取。GET使用量計算共享pool，分區記憶不能混為同一分母。

## 檔案與驗收

- [memories route](../../../api/server/routes/memories.js)：CRUD、偏好、token及Agent名稱可見性。
- [Memories UI](../../../client/src/components/SidePanel/Memories)：列表、卡片與編輯。
- [agents memory](../../../packages/api/src/agents/memory.ts)、[initialize](../../../packages/api/src/agents/initialize.ts)：工具與執行條件。
- [memory config](../../../packages/api/src/memory/config.ts)、[schema config](../../../packages/data-schemas/src/app/memory.ts)、[model](../../../packages/data-schemas/src/models/memory.ts)：設定與持久化。

待驗收：個人/Agent分區、跨帳號拒絕、token上限、修改key、刪除、Opt-out後工具/注入、設定改變與當前構建一致。未執行記憶寫入、測試或讀取私人內容。
