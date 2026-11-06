# C 模組能力清單：Memory

盤點基準：`codex/p0-02-landing-ac5352b-20261106` · `b3b32d5fa9`
盤點日期：2026-11-07
範圍：LibreChat 原生個人 Memory、Tencent MemoryCore private history。此清單只記程式契約；部署與入口驗收另附證據。

## 能力登記

| 能力 ID / 版本 | 負責窗口與實際工具/API | 來源契約、權限與副作用 | 普通聊天／Master／Special Agent、證據與缺口 |
|---|---|---|---|
| `rc.memory.native.context.read` / v1 | C 窗口；內部 `buildInlineMemoryContext`，無獨立 MCP/API 工具。程式：`packages/api/src/agents/memory.ts`。 | 來源契約：登入者的原生個人 Memory；依既有 Memory 權限讀取，增加模型上下文 tokens。 | 普通聊天接線程式已存在；Master／Special Agent、部署及實際 token 用量未驗。Hub 尚未登記。 |
| `rc.memory.native.entry.write` / v1 | C 窗口；Agent 工具 `set_memory`，實作於 `registerMemoryTools`。 | 來源契約：目前登入者與既有 Memory store；建立／更新個人記憶，依既有可用性與角色權限。 | 普通聊天工具註冊程式已存在；Master／Special Agent、部署及入口驗收未核。Hub 尚未登記。 |
| `rc.memory.native.entry.delete` / v1 | C 窗口；Agent 工具 `delete_memory`，實作於 `registerMemoryTools`。 | 來源契約：目前登入者與既有 Memory store；刪除指定記憶，依既有 Memory 權限。 | 普通聊天工具註冊程式已存在；Master／Special Agent、部署及刪除範圍測試未核。Hub 尚未登記。 |
| `rc.memory.tencent.private-history.search` / v1 | C 窗口；工具 `search_memory` (`packages/api/src/memory/tencent/tools.ts`)，由 `packages/api/src/agents/initialize.ts` 註冊，request runtime 於 `api/server/services/Endpoints/agents/initialize.js` 建立。 | 來源契約：Tencent MemoryCore v3 `/v3/atomic/search`；host 重驗 owner、tenant、同意及權限，namespace 按 deployment／tenant／owner／generation；核對 team／agent／user。每輪呼叫與注入上限由設定決定，預設 2 次／768 tokens。 | 普通聊天路徑已接線；Master／Special Agent 可見性待驗。**搜尋尚未綁 project／conversation；本主樹沒有私人 scope binding 的接線。** Hub 登記、候選版部署及服務隔離測試待核。 |
| `rc.memory.tencent.private-history.capture` / v1 | C 窗口；非模型工具的完成回合背景 capture：`api/server/controllers/agents/request.js`、`resume.js` → `packages/api/src/memory/tencent/completion.ts`。 | 來源契約：已持久化的原始對話訊息；依 owner、tenant、同意與寫入權限，來源核驗並使用 idempotency key。排程入列不是成功完成。 | 前台聊天完成路徑已接線；Master／Special Agent、實際 worker、provider 用量／成本未驗。這是背景 job，不是 Hub 可直接呼叫工具；Hub 狀態待登記。 |

## 首次私人 Memory 搜尋的 scope 條件

- Owner、tenant、conversation ID 必須來自已驗證的伺服器請求與持久化對話；瀏覽器或模型參數不得指定。
- Request handler 會先建立 server-side conversation ID 並解析授權後的 project context。首次對話尚未持久化時，僅能依 server admission context 驗證；保存後須再核對持久化 owner／tenant／project／conversation。
- 本主樹沒有 project／conversation 私人 scope binding helper；不可把其他候選分支的 helper 當成本主樹已有程式。
- 在分類與 scope validator 可核對前，不得把目前 per-user Tencent search 宣稱為完整的 project/conversation-private Memory，也不得擴大私人資料接入。

## 成本與驗收

- 搜尋呼叫上限和注入 token 上限可設定，預設為每輪 2 次與 768 tokens；這不是前景及背景模型呼叫的總成本上限。
- 驗收要分開記錄普通聊天／Master／Special Agent 的工具可見性、允許／拒絕的 owner／tenant／project／conversation 組合、前景與背景模型呼叫數、實際 token 及供應商回報費用。未回報費用記為未知，不當作零。
- 本文件是程式與路徑盤點；沒有連正式服務、讀寫 Memory 資料或重跑整合測試。
