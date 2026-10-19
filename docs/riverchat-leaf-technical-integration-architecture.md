# River Chat × LEAF Technical Integration Architecture

## 文件狀態

- 文件類型：River Chat 技術整合與改造建議
- 文件範圍：River Chat 如何配合 LEAF 的登入、資料、MCP、plugin、Agent、Memory、Schedule、離線與升級
- 產品需求來源：[LEAF AI Assistant Product Requirements](leaf-ai-assistant-product-requirements.md)
- 狀態：整體技術架構提案（原碼狀態複核：2026-10-18）。目前原碼已有部分 LEAF 登入／Group 權限基礎及獨立的 Task／Work Order 系統同步路徑（見 [LEAF login runtime](../packages/api/src/leaf/login/runtime.ts)、[LEAF foundation](../packages/api/src/leaf/foundation/README.md) 與 [工作同步說明](../packages/api/src/leaf/work/README.md)）。這些局部元件不表示本文的完整目標架構已實作或部署；本文各階段與架構仍屬提案及驗收目標。

---

## 1. 技術目標

River Chat 不應被改造成 LEAF PMS 的第二套核心系統。最小變動且可升級的目標是：

```text
LEAF = 身分、正式資料、權限、同步、執行與稽核
River Chat = 對話、Agent、報告、提醒與使用者互動
Adapter / Plugin = LEAF 與 River Chat 之間的版本化邊界
Local cache / Local LLM = 離線工作能力
```

### 1.1 主要約束

- LEAF 登入是主要業務身分，River Chat 是下游工作入口。
- 不取代 River Chat 核心登入流程。
- 不把 LEAF session token 放在 URL、瀏覽器 localStorage 或模型上下文。
- 不讓模型自行決定或偽造 `group_id`、role 或 access right。
- 不讓 River Chat 直接依賴 LEAF 內部資料庫 model。
- LEAF 特定行為放在外部 adapter、plugin 或 control plane。
- 新增 River Chat backend 行為時，`/api` 只做 wiring，邏輯放在 `/packages/api`。
- 重要寫入與正式提交要經過 LEAF 的 approval、execution 與 audit boundary。

---

## 2. Phase 0：LEAF Identity & Access Foundation

這是整個整合的第一個里程碑。在這一層完成前，不開放 task、SOP、report、notification 或任何有副作用的 MCP。

### 2.1 目的

建立一個可驗證、可保存、可供後續工具使用的本地基準：

```text
這個人是誰
    ↓
屬於哪些 LEAF Group（Group ID 是 LEAF 專案／資料範圍 key）
    ↓
在每個 group 是什麼 role / position
    ↓
每個 group 可以讀什麼、分析什麼、執行什麼
    ↓
哪些文件、模組、工具與 action 可以使用
```

### 2.2 正確順序

```text
1. LEAF Login API 驗證帳號
2. 將 LEAF session token 放入 server-side encrypted locker
3. 用 token 取得 LEAF user profile 與 group membership
4. 建立 leaf_user_id ↔ River Chat user binding
5. 取得每個 group 的 role / position / access right
6. 呼叫 Access Right MCP 的 list_modules / get_user_access
7. 將結果正規化成 local access snapshot
8. 使用者選擇目前 group 或 multi-group scope
9. 建立 server-side authenticated scope context
10. 後續所有 MCP / SOP / API 都只能使用這個 context
```

River Chat 的 binding 是身分連接，不是權限來源。LEAF user、group 與 Access Right 資料才是權限判斷的基礎。

### 2.3 Local locker 與 snapshot

本地必須保存兩種不同資料：

#### Token locker

- 加密保存 LEAF session token。
- 只由 Control Plane 讀取。
- 不進 River Chat prompt、Memory、Project 或一般資料表。
- 不進 URL、localStorage、log 或 MCP payload。
- 支援 token expiry、reset、logout 與 revoke。

#### Access snapshot

保存後續工具調用所需的權限基準：

```text
leaf_user_id
leaf_group_id
role / position
allowed_modules
allowed_tools
allowed_documents
allowed_actions
effective_from
effective_to
source_updated_at
snapshot_version
captured_at
freshness_status
```

Access snapshot 是本地查詢基準，但不是取代 LEAF 的正式權限來源。LEAF 仍是 authority；本地 snapshot 負責降低每次工具調用的遠端查詢負擔。

### 2.4 先完成的最小資料集合

- `leaf_identity`：LEAF 使用者與 River Chat binding。
- `leaf_session_locker`：加密 token 狀態，不保存明文於一般資料層。
- `leaf_group_membership`：使用者可加入的 group 與有效日期。
- `leaf_group_role`：使用者在每個 group 的 role / position。
- `leaf_access_snapshot`：module、tool、document、action access。
- `leaf_scope_context`：目前選定的單一或 multi-group scope。
- `leaf_access_audit`：登入、同步、scope 切換與拒絕原因。

### 2.5 Foundation 的 fail-closed 規則

以下任一條件不成立，就不能呼叫後續業務工具：

- 沒有有效 LEAF 身分。
- token 已過期或無法驗證。
- 找不到 group membership。
- 沒有有效 role / position。
- 沒有可用 access snapshot。
- scope 不包含目標 group。
- 要求的 module、document 或 action 不在 snapshot。
- 高風險 action 使用過期 snapshot。

### 2.6 Foundation 驗收條件

- LEAF 登入成功後，可以建立唯一 user binding。
- 無效 token 不會建立 assistant context。
- 一個使用者的多個 group 可以正確列出。
- 每個 group 的 role 與 access 可以分開保存。
- 使用者切換 group 後，context 會改變且有 audit record。
- Agent 沒有合法 context 時，不能呼叫 task、SOP 或寫入工具。
- Access snapshot 有版本、來源時間與 freshness 狀態。
- token 不會出現在 prompt、URL、localStorage 或一般 log。

---

## 3. 目前 River Chat 可使用的擴充面

目前程式結構可對應如下：

| 位置／能力 | 技術用途 | 整合原則 |
|---|---|---|
| Agent | Technician、Manager、HQ 等角色模板 | 不為每人建立永久 Agent |
| MCP / plugin MCP | 連接 LEAF 穩定能力介面 | 由 adapter 加 scope 與 audit context |
| `api/server/services/initializeMCPs.js` | 啟動 plugin MCP server | plugin 不取代 operator 設定 |
| `packages/api/src/plugins/mcp.ts` | 驗證 plugin MCP 設定 | 使用受支援的 transport |
| Memory | 個人偏好與穩定事實 | 不取代正式 profile 與 KPI |
| Project | River Chat 原生案場、會議、主題工作上下文 | 不取代 LEAF Group；LEAF 專案／資料 scope 由 Group ID 表示 |
| Schedule | 每日摘要、固定提醒 | 不取代可靠 SLA / event engine |
| `packages/data-provider` | 若需要 River Chat UI/API 型別 | 只放 adapter-facing contract |
| `packages/data-schemas` | 若要保存 River Chat 本地綁定資料 | 使用 plain typed contract，不洩漏 DB 型別 |

LEAF 的專案與資料 scope 直接以 Group ID（`id_group`）表示；不在多個 Group 上方建立 company／tenant 層。River Chat 的 `tenantId` 若有使用，只代表 River Chat 平台租戶，與 LEAF Group ID 是不同識別；LEAF scope 以已驗證的 `id_group` 為準。

---

## 4. 建議目標架構

```text
使用者
  │
  ▼
LEAF Login / Session
  │  id_user, session_token, user roles, groups
  ▼
LEAF Assistant Control Plane
  ├─ Identity Binding
  ├─ Scope Resolver
  ├─ Permission Snapshot
  ├─ Profile / Skill Adapter
  ├─ Task / Work Order Cache
  ├─ Offline Outbox
  ├─ Approval / Audit Ledger
  └─ LEAF API / MCP Clients
  │
  ▼
River Chat Adapter Plugin
  ├─ authenticated context
  ├─ current group / multi-group scope
  ├─ filtered capability tools
  └─ profile and assistant context
  │
  ▼
River Chat
  ├─ Agent
  ├─ conversation
  ├─ Memory
  ├─ Project
  ├─ Schedule
  └─ optional scope selector UI
```

River Chat 只接收已整理、已過濾、具備 scope 的資料，不直接收到 LEAF 原始 token 或未過濾的跨 group 資料。

---

## 5. River Chat 需要修改多少

### 4.1 Level 0：外部 adapter + remote MCP（首選 Demo）

River Chat 核心程式不修改，使用：

- 外部 LEAF Assistant Control Plane。
- Remote streamable HTTP 或 SSE MCP server。
- River Chat plugin / MCP server 設定。
- 一個或數個共用 Agent template。
- River Chat 原生 Memory 與 Schedule 的既有能力。

這一層可以先驗證：登入綁定、資料讀取、個人助理回覆、任務摘要與權限範圍。

### 4.2 Level 1：小型隔離的 context UI

如果需要在 River Chat 頁面顯示：

- 目前使用者。
- 目前 group。
- multi-group scope。
- snapshot 時間。
- offline / online 狀態。

可以增加一個隔離的 LEAF context panel 或狹窄的前端 integration layer。它只負責顯示與送出 scope request，不自行判斷權限。

如果目前版本沒有穩定的 plugin UI extension point，Demo 可以先使用外部 LEAF context layer，不要為了 dropdown 大幅修改 River Chat shell。

### 4.3 Level 2：必要時的 River Chat thin adapter

只有在 Level 0 / Level 1 不足時，才考慮在 River Chat 增加很薄的 adapter：

- `/packages/data-provider`：型別、endpoint、query。
- `/packages/api`：session bridge、scope context 或 callback wiring。
- `/client`：context panel、狀態與錯誤顯示。
- `/api`：只保留 route registration 與呼叫 wiring。

所有 LEAF 業務邏輯仍留在外部 control plane，不放進 River Chat core。

---

## 6. 登入與使用者綁定

### 5.1 建議登入流程

```text
1. 使用者先在 LEAF 登入
2. LEAF 驗證帳密並取得 session_token
3. Control Plane 驗證 LEAF session
4. 建立 leaf_user_id ↔ river_chat_user_id 綁定
5. River Chat 建立自己的 session
6. Adapter 以 server-side context 呼叫 LEAF
7. River Chat 只取得已過濾的 profile / scope / data
```

LEAF Login API 目前是 opaque session token 形式，不是標準 OIDC/OAuth authorize、callback、refresh-token 流程。因此不應假設可以直接把 LEAF login URL 塞入 River Chat OAuth 設定。

### 5.2 Session 安全要求

- LEAF token 只留在 server-side encrypted session 或 credential store。
- 不放 query string、chat message、model prompt 或 browser localStorage。
- River Chat 使用自己的 session cookie。
- logout、token reset、expiry 與重新綁定要清除相關 cache。
- 每個 adapter request 都從 authenticated server context 取得 user identity。

### 5.3 綁定資料

```text
leaf_user_id
river_chat_user_id
assistant_profile_id
river_chat_tenant_id
binding_status
last_verified_at
created_at
updated_at
```

---

## 7. group、role 與 access scope

### 6.1 不把 group 當成普通 prompt 參數

錯誤做法：

```text
模型決定 group_id = 123，然後直接呼叫 MCP
```

正確做法：

```text
已登入的 LEAF user
    ↓
Scope Resolver 驗證可用 group
    ↓
建立 signed / server-side scope context
    ↓
MCP adapter 使用此 context 查詢資料
```

### 6.2 group / role 資料模型

```text
leaf_user_id
leaf_group_id
role_id / position_id
module_access
tool_access
effective_from
effective_to
snapshot_version
source_updated_at
```

同一個使用者在不同 group 可以有不同 role，但 role 不應被硬編碼在 River Chat Agent 裡。

### 6.3 Snapshot 策略

使用者之前決定的方向是不要每次 MCP call 都遠端查權限，而是保存本地表或 snapshot：

- 每日固定更新，例如 05:00。
- 保留 snapshot version 與來源時間。
- 讀取工作可以使用最後有效 snapshot。
- 寫入、批准、提交與高風險 action 要檢查 snapshot freshness。
- 權限變更後要能失效舊 snapshot。
- 未來如果 LEAF 能提供通知，再增加事件更新，但不依賴通知才能正確運作。

---

## 8. MCP / Plugin adapter 設計

MCP 工具不應直接暴露所有 LEAF API，而應暴露穩定、業務導向且已加 scope 的能力。

### 7.1 身分與 scope 能力

- `get_current_leaf_profile`
- `list_available_scopes`
- `get_current_scope`
- `request_scope_change`
- `get_scope_snapshot_status`

### 7.2 工作能力

- `get_my_tasks`
- `get_my_work_orders`
- `get_task_details`
- `get_required_evidence`
- `get_daily_work_summary`
- `get_manager_progress_summary`

### 7.3 人員與技能能力

- `get_my_capability_profile`
- `search_people_by_capability`
- `get_site_skill_demand`
- `get_workforce_gap_summary`
- `get_staffing_recommendation`
- `get_recruiting_profile_draft`

### 7.4 動作能力

- `save_draft`
- `create_reminder`
- `prepare_escalation`
- `submit_for_approval`
- `get_action_status`

真正的 `submit`、`approve`、`assign`、`escalate` 或對外聯絡能力，應分成明確 action，不能混在一般 read tool 中。

每個 adapter request 應帶有或由 server-side 注入：

```text
authenticated_user
river_chat_tenant
current_scope
role
snapshot_version
data_freshness
audit_context
```

模型不可自行填寫這些欄位來取得更大權限。

### 7.5 Access Right MCP 的位置

LEAF 文件描述 Access Right MCP 有 `get_user_access` 與 `check_module_access` 等能力。技術上可以由 Control Plane 在同步 snapshot 時使用，而不是讓每一次一般聊天都直接呼叫它。

目前正式部署的完整 request / response schema 與可用權限仍需要以實際環境驗證，不能只根據本地文件假定已經完成整合。

---

## 9. River Chat Agent、Memory、Project、Schedule 對應

### 8.1 Agent

建議先建立少數角色模板：

- Technician Assistant。
- Manager Assistant。
- Area Manager Assistant。
- HQ Assistant。
- Office Assistant。

實際使用者的技能、group、偏好與工作清單由外部 profile context 注入。不要為五千人複製五千個 River Chat Agent。

### 8.2 Memory

River Chat native Memory 適合：

- 使用者偏好的語氣。
- 使用者常用的報告格式。
- 提醒時間偏好。
- 穩定的個人工作習慣。

LEAF Profile Service 應保存：

- 技能與證據。
- 證照。
- 出勤與工作事實。
- group / role 歷史。
- 正式 KPI。
- 人才池資格與同意。

這樣可以避免聊天 memory 被誤當成正式人事資料。

### 8.3 Project

River Chat 原生 Project 可用於案場、會議或主題工作的對話上下文，但：

- River Chat Project 不等於 LEAF Group；LEAF 業務專案／資料 scope 直接以 Group ID（`id_group`）表示。
- Project 不等於 access right。
- 正式 task、work order、approval 與 KPI 不應只存在 Project chat 裡。

### 8.4 Schedule

River Chat Schedule 適合每日摘要、會議前提醒與固定 prompt。PMS event、SLA、離線 outbox、跨使用者協作與可靠重試應由 LEAF Control Plane 管理，再由 River Chat 顯示或通知。

---

## 10. 離線與 local LLM 整合邊界

### 9.1 離線資料流

```text
LEAF cloud canonical data
    ↓ scheduled sync
Encrypted local snapshot
    ↓
Local assistant / local LLM
    ↓ offline action
Encrypted outbox
    ↓ reconnect
Control Plane validates version, scope and action
    ↓
LEAF formal submit / audit
```

### 9.2 可以離線做的事

- 讀取最近已同步的工作。
- 排序與提醒。
- 產生報告、表單與訊息草稿。
- 記錄照片、表單與工作結果待同步。

### 9.3 必須保守處理的事

- 權限變更。
- 高風險工作批准。
- 正式對外承諾。
- 正式解案、付款、薪資或不可逆提交。
- snapshot 已過期且需要新資料的查詢。

---

## 11. River Chat 需要修改的模組與邊界

### 10.1 優先不修改的區域

- River Chat 核心 auth model。
- River Chat 原生 Organization / tenant permission 規則。
- River Chat Agent 核心執行流程。
- LEAF 業務資料直接寫入 River Chat Mongo model。
- 在 `/api` CJS 檔案中加入 LEAF 業務邏輯。

### 10.2 可能需要新增的區域

#### 外部 Control Plane

- LEAF login/session bridge。
- River Chat user binding。
- scope resolver。
- profile、task、permission snapshot。
- MCP adapter。
- offline outbox、approval、audit。

#### River Chat plugin / MCP 設定

- remote MCP server。
- LEAF capability allowlist。
- tool timeout、retry 與 transport 設定。
- Agent template 對應。

#### River Chat frontend（只有需要時）

- current scope 顯示。
- group / multi-group selector。
- online/offline 狀態。
- snapshot freshness。
- action approval card。

#### River Chat backend（只有薄 adapter）

- `/packages/api`：server-side context 或 session bridge。
- `/packages/data-provider`：型別、query、mutation 與 endpoint。
- `/packages/data-schemas`：只保存必要的 River Chat binding，不保存 LEAF 全部業務資料。
- `/api`：route registration 與 wiring，不放業務判斷。

---

## 12. 升級與相容性策略

### 11.1 契約隔離

River Chat 只依賴版本化的 adapter contract，例如：

```text
leaf-assistant-context.v1
leaf-capabilities.v1
leaf-action-approval.v1
leaf-profile-summary.v1
```

LEAF 內部 API 改變時，由 adapter 吸收，不讓 River Chat Agent prompt 或 UI 到處修改。

### 11.2 版本升級測試順序

1. 驗證 LEAF login 與 token reset。
2. 驗證 user binding。
3. 驗證 group / role snapshot。
4. 驗證 read-only MCP tools。
5. 驗證個人 profile 與 Memory 邊界。
6. 驗證 Schedule 與 notification。
7. 驗證 approval、submit 與 audit。
8. 驗證 logout、token expiry、offline restore 與 retry。

### 11.3 兼容性原則

- River Chat 升級不能要求 LEAF 重建所有個人 Agent。
- Adapter 可以同時支援前一版與目前版 contract。
- 新增 capability 必須有明確 allowlist。
- 新增 timeout、limit、feature toggle 必須可配置。
- 舊有 River Chat 使用者、Memory、Project 與設定要保留。

---

## 13. 技術安全與錯誤處理

必須處理：

- LEAF session 過期。
- token reset 後舊 session 失效。
- group scope 不存在或已撤銷。
- permission snapshot 過期。
- MCP timeout、重試與部分成功。
- tool 回傳資料不完整。
- offline outbox 重複提交。
- River Chat session 與 LEAF user binding 不一致。
- 使用者沒有前端入口但 backend 卻暴露 action 的問題。

所有重要 action 要有：

- action ID。
- authenticated user。
- scope 與 snapshot version。
- request payload 摘要。
- approval 狀態。
- 執行結果。
- retry / failure history。
- 最終 LEAF response reference。

---

## 14. 建議落地順序

### Phase 0：Identity & Access Foundation

- 完成 LEAF Login API 驗證。
- 完成 server-side token locker。
- 完成 user binding。
- 完成 group / role / access snapshot。
- 完成 scope context 與 fail-closed gate。
- 尚未開放業務 MCP action。

### Phase 1：只讀登入與身分

- LEAF login bridge。
- River Chat user binding。
- current profile 與 group list。
- server-side token handling。

### Phase 2：只讀 scope 與 MCP

- permission snapshot。
- current scope context。
- read-only task、work order、profile tools。
- tool allowlist 與 audit context。

### Phase 3：River Chat 使用者體驗

- role-based Agent template。
- Memory / Project / Schedule 對應。
- scope selector 與 freshness indicator。
- loading、empty、error、retry、restored session。

### Phase 4：受控動作

- draft。
- approval。
- submit。
- escalation。
- audit 與重試。

### Phase 5：offline

- local encrypted snapshot。
- local LLM context。
- outbox。
- reconnect sync。
- conflict resolution。

---

## 15. 技術驗收條件

- River Chat 可以使用 LEAF 身分建立安全 binding。
- LEAF session token 不出現在 URL、prompt 或 localStorage。
- 使用者只看到自己目前 scope 允許的資料。
- group selector 不接受模型任意輸入的 group ID。
- role、skill、access 三者不會互相混用。
- Read-only MCP 工具可以在不修改 LEAF 資料的情況下驗證。
- Action 工具必須有批准、audit 與錯誤狀態。
- River Chat 升級不需要為每位員工重建 Agent。
- Memory 不會取代 LEAF 正式 profile、KPI 或 attendance。
- 離線資料可以恢復，重新連線不會重複提交。
- 使用者可以看到目前 group、snapshot 時間與 online/offline 狀態。
- backend 提供的每個能力都有對應的 frontend 入口或明確屬於內部 control-plane 能力。

---

## 16. 尚未驗證的技術事項

- 正式部署 Access Right MCP 的完整 request / response schema。
- LEAF API session token 與 LeafWeb web session 是否能直接互換。
- River Chat 目前版本可否以正式 plugin 提供自訂 group selector UI。
- PMS / BPMS 是否有事件推播，或需要固定 pull。
- local encrypted storage 與 local LLM runtime 的目標裝置。
- 需要由 River Chat 保存的最小 binding 資料集合。
- 正式環境的 MCP transport、TLS、network allowlist 與 secret 管理方式。

這些項目在進入 API contract 或程式實作前，需要以目前部署、實際 response、登入流程與可操作的 River Chat 版本驗證。

---

## 結論

River Chat 技術上應該是一個可替換的互動層，而不是 LEAF 的業務核心。最穩定的配合方式是：

```text
LEAF Login
    ↓
LEAF Assistant Control Plane
    ↓
版本化 Adapter / Remote MCP
    ↓
River Chat Agent / Memory / Project / Schedule
```

先以外部 adapter 與 read-only MCP 驗證整條路徑，再逐步增加 UI、action、approval 與 offline。這樣 River Chat 未來升級時，只需要重新驗證 adapter contract，不需要把 LEAF 人力、個人檔案與業務邏輯重新塞回 River Chat 核心。
