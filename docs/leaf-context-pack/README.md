# LEAF 任務中心上下文準備包

狀態：準備草稿，未安裝、未接入 RiverChat runtime。內部包版本 `2026-09-29.2`；工作契約另修訂至 `2026-09-29.3`。這些是內部文件版本，不是 LEAF 發布版本。

**時點界線：**本包內容與 `tasks.json`／`sync.json` 描述的是 2026-09-29 的研究及設計狀態，不是目前服務狀態。2026-10-17 原碼另已加入條件式 LEAF Group 工作庫同步（Task/Subtask/Work Order），見 [`packages/api/src/leaf/work/README.md`](../../packages/api/src/leaf/work/README.md)；這不代表任何 Group 已完成部署同步，也不等於本包的 Wiki／角色上下文同步、個人 profile 或 Agent context injection 已接通。

## 分工

PMS 負責工作流程分析與正式 Tasks／Subtasks／Work Orders；RiverChat 配合使用者的職掌與 Mindset，把可見工作整理為「我的待辦／我要追蹤／我要決定」，提供優先順序建議、提醒與跟進。不重新跑一遍 SOP 分析。

以上 PMS 分工是使用者確認的目標。2026-09-29.3 驗證紀錄包含 Group 764 的有限即時樣本（7 筆 Task、16 筆回傳 Subtask），不是完整快照；也未獨立核實每筆資料是否已通過 PMS SOP 分析。

## 已準備的內容

- `manifest.json`：Group、角色、核心來源與按需參考來源的對應。
- `roles/`：5 個角色助理草稿；工作方法不等於個人任職或權限。
- `tasks.json`／`tasks.md`：已查證的欄位、資料缺口、三種工作視角與同步契約。
- `review.md`：以工作為中心的 context review，不把全部 SOP 设為必經條件。
- `sync.json`／`sync.md`：職掌／Mindset 定期同步、重要規定選擇性同步，一般 SOP 按需查閱。
- `sources.md`：Wiki 2026-09-29 唯讀回報摘要，不是全文鏡像。
- `validation.md`：檢查結果與未完成接線。

不包含完整任務快照、密碼或 Key；未綁定 user3。`mcp-task-verification-20260929.md` 是獨立的有限樣本紀錄，含 Task、住戶單位及員工識別資料，屬內部敏感資料，不代表完整 Group 資料。Kamal 個人 User_Profile 與 References 的 Profile Standard 分開。

## 目標流程

```mermaid
flowchart TD
  A[PMS 工作快照與流程結果] --> B[按使用者權限和 Group 篩選]
  C[職掌與 Mindset] --> D[整理我的待辦 我要追蹤 我要決定]
  B --> D
  D --> E[回答 提醒 分析 跟進]
  E --> F{需要處理規則疑問或特殊案件}
  F -->|否| G[沿用 PMS 工作流程]
  F -->|是| H[查該 Group 適用 SOP 或 Skill]
```

一般任務整理、說明與提醒不因缺完整 SOP 而全部停止。特殊規則判斷、批准、派工、對外發送或關單另按授權及適用規則確認，不能由模板放行。

## 多 Group 與離線

每筆工作、每個來源、每次分析都保留 Group。All Group 可以比較，但職掌補充、SOP 與权限逐 Group 套用。共通 Mindset 只有來源明確宣告共通時才可共用，不推定 764 的文件適用全部 Group。

離線可閱讀已授權保存、帶日期的工作快照與上下文。未取得實際工作資料時不是零件待辦；失敗或過期不宣稱最新。雲端 LLM 不因存在本包就能離線執行。

## 接線狀態

在 2026-09-29 的研究快照中，遠端 MCP 只唯讀核對 Group 764 的 7 筆任務與回傳的 16 筆子任務，詳見 [實測紀錄](mcp-task-verification-20260929.md)。該快照不足以證明完整 Group 同步。其後的 RiverChat 原碼已加入獨立的 PostgreSQL 系統工作庫、Group 分頁擷取及 completeness ledger；是否啟用、特定 Group 是否完成仍須查部署設定與該 Group 的同步紀錄。本上下文包自己的 Wiki 來源同步、角色資料注入與 profile 綁定仍未接入。

本目錄沒有 SKILL.md／自動套用註冊，未修改既有 skill/project-manager，也未啟動服務或排程。
