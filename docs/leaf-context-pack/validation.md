# Code Integrity Compliance Report

狀態備註：本報告記錄 `2026-09-29.2` 準備稿當時的檢查；其「未取得 work rows／未呼叫 business tools」是該輪歷史狀態，不是目前的樣本狀態。後續 `2026-09-29.3` 有限即時樣本見 [mcp-task-verification-20260929.md](mcp-task-verification-20260929.md)。截至該次 2026-09-29 驗收，本上下文包沒有完整 Group 同步；這不是對 2026-10-17 系統工作庫原碼或部署狀態的判定。

版本：2026-09-29.2。範圍：docs/leaf-context-pack，本輪任務中心結構修訂。

Skill:

- code-integrity-no-fabrication；leaf-repo-governance；leaf-architecture-intake。

Task Summary:

- 改為 PMS 已分析工作 → 職掌／Mindset → 三種工作視角；完整 SOP 不再是一般問答的必經前置条件。

Files Changed:

- 修改 README.md、manifest.json、review.md、sync.json、sync.md、5 個 roles Markdown 與本報告；新增 tasks.json、tasks.md。沒有改 runtime、DB、foundation 或 Wiki。

Fabrication Risk Removed:

- 未取得實際 work rows 明示 not_fetched，不能當作零待辦；沒有虚構 deadline、RUI、assignment 或批准權。PMS 已分析每筆工作的完成證據未取得，與產品分工分開。

Hidden Fallback Removed:

- 沒有修改既有程式 fallback。新增規則不准用其他 Group 的資料、任職推測或舊快照冒充當前事實。

Silent Error Handling Removed:

- 無 runtime 變更；同步失敗與不完整分頁明確阻止「完整／最新」宣稱。

Cosmetic Reframing / Euphemistic Wrapping Removed:

- 準備包仍未安裝，定時同步、工作視角查询及 Agent 注入未運行；metadata 檢查不代表業務驗收。

Required Field Handling:

- metadata、連結、來源引用與視角對應檢查；正式使用需可信任 identity／Group／可用授權。缺責任不能推定；缺特殊規則只停止相關判斷／操作，不攔住所有 Task 整理。

Source Evidence Handling:

- Wiki 摘要仍来自研究窗口 01a0e20a-4189-7f30-b76d-144ee2c4efd6 的 2026-09-29 回報，沒有重抓全文或 hash。
- 本輪實際 tools/list HTTP 200、24 tools；只查 catalog，沒有使用 Key 或呼叫 business tools/call。
- 主窗口重新讀 task_tools.py schema／SQL Group filter／日期 filter／list_tasks／list_subtasks；這是 source evidence，不是 DB 或 active deployment 證據。

Fail-Closed Behavior:

- Group scope／完整讀契約未確認，沒有下載 business rows。個人批准／指派或特殊規則缺漏不得执行對應操作。沒有聲稱 runtime enforcement 已實作。

Physical Deletion Evidence:

- 實際移除本包舊版「一般流程必須取得完整 SOP」的條件句、document_classes 全量同步分類及角色的無區分 source_ids；以 core_source_ids／reference_source_ids 取代。
- 未刪除來源摘要或 Wiki 原文，保留其版本與 Draft／Released 來源事實。

Source-Code/Content Inspection Evidence:

- 讀 AGENTS.md、CLAUDE.md、全部被替換的文件與角色內容。
- task_tools.py:39–44、1102–1133、4590–4678、7008–7099、7304–7399；完整來源路徑在 tasks.json。

Search Evidence:

- 本包搜尋舊必經條件句、document_classes、source_ids；舊条件句與 document_classes 無結果。
- source_ids 只留 core／reference／選定規定的結構，不再有 role.source_ids。
- 另搜尋成功掩飾、未知值替代與自動安裝指令；匹配如有為檢查說明或不存在項的否定，未增加 runtime bypass。

Tests Added / Updated:

- 無 runtime 測試變更。
- 正向檔案檢查：三個 JSON 可解析、5 roles／7 sources／3 views、必要 metadata、檔案／source anchors／視角連結、Group 一致、每日／App／manual／reconnect triggers、SOP 按需政策、not_fetched 與未呼叫業務工具狀態均通過。
- 負向 metadata 檢查 3 項通過：缺 work_contract、無對應 source ID、無對應 view ID 均被拒絕。測試只修改記憶體內結構，不制造業務資料。
- scoped Prettier 及 git diff --check 檢查；未執行 business／browser／DB／LLM 驗收。

Blocking Issues:

- 遠端清單工具未給明確 Group、個人可見性與完整分頁契約；沒有取得 764 business snapshot。需要可信任 scope-aware read adapter 或經授權的 scope export，不能加未支援的 Group argument 假裝已篩選。
- 本包未解除 user3 先前功能授權爭議。
- 個人任職／assignment／approval 來源、deadline 語意及 RUI payload 未驗證。
- PostgreSQL 保存、connector、worker、Agent 注入尚未建立。

Remaining Risks:

- Wiki 文件可能更新；本包記錄的 capture 非实时。
- source-only 欄位與正式部署可能不同；需正式 payload／schema／分頁與 Group 驗收後才接線。
- 選定常用規定清單尚未選定，不自动把全部 SOP 加回。

Release Decision:

- pass：本輪準備結構與 metadata 檢查。
- blocked：正式工作同步／Agent 服務發布與實際對話驗收。
