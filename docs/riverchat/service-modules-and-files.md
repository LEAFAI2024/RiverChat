# 服務模組與文件檔案

整理與複核：2026-10-17（Asia/Singapore）。正式原始碼位置：`D:\LIN_RD\LEAF\LibreChat`。本文將使用者貼上的早期盤點重新對照當日工作區快照；該快照包含未提交及並行編輯內容，不代表已發布版本，也不表示其他窗口目前仍在修改。M17 Runtime 的登入自動啟動與容器重啟政策於 2026-10-18 另行更新，請以 [Runtime 模組](modules/runtime.md) 為準；本文其他狀態仍是 10-17 快照。

## 使用方式與證據範圍

本頁是「功能 → 服務 → 檔案 → 文件」索引，不複製第二套模組詳情。[Module Catalog](module-catalog.md) 管編號與子模組，[Capability Matrix](capability-matrix.md) 管能力與權限，各模組文件管詳細功能及流程。

本次以路由掛載、處理程式、工具目錄與既有詳細文檔交叉檢查。已實作是有原始碼；已接線是找到入口與呼叫鏈；實際接通需配置/憑證及真實來源回應；驗收需對應部署版本與操作證據。本次未檢查生產資料庫、服務健康或真實工具回應，所有目前部署驗收仍待確認。沒有重跑整庫測試或逐條追完所有模組呼叫圖。

## 早期貼文需要修正的項目

| 貼文舊說法 | 目前複核結果 | 依據 |
|---|---|---|
| Task 全 Group 同步仍被介面阻擋 | 已有帳號同步 API 與系統 Group worker；UI帳號快照和AI系統庫存不同，complete須實際同步帳本/來源數量一致 | [Task](modules/tasks.md)、[system-sync.ts](../../packages/api/src/leaf/work/system-sync.ts) |
| 工單主要只有六欄摘要 | 專用 service.get 已有驗證Group/ID的 full detail；列表仍須分頁與覆蓋證據，full不代表全部歷史/附件 | [工單](modules/work-orders.md)、[service.ts](../../packages/api/src/leaf/workorders/service.ts) |
| AI使用4個已捕獲工作工具 | 現在主工作工具為 leaf_query_local_work_sql；隔離SQLite查詢授權系統庫存 | [assistant-tools.ts](../../packages/api/src/leaf/work/assistant-tools.ts) |
| Agent 可直接查询 WhatsApp 账号/聊天/消息 | 候选提交 `ec4bf5fd839899aaba85f51c24774b0861476a70` 已移除内置 LEAF Agent 的此类查询工具；用户仍可经已认证页面/API操作，摘要与用户点选音讯转录独立运行 | [WhatsApp](modules/whatsapp.md)、[Agent initialize](../../packages/api/src/agents/initialize.ts) |
| Wiki一律因政策未配置阻擋 | 已有LEAF_WIKI按動作授權及RPC；仍需Token/開關/Group/資源/批准。錯誤日誌與裁圖生成仍明確拒絕 | [SOP](modules/sop.md) |
| 公司WhatsApp只有管理基礎 | 現有line-data、identity generation、捕獲scan、指派讀取及遷移/分析程式；不能從檔案存在推定遷移、無指派運行與備份已驗收 | [WhatsApp](modules/whatsapp.md)、[公司號碼程式](../../packages/api/src/leaf/whatsapp-company-lines) |
| 12個功能領域 | 現有穩定目錄為M01–M18；Subtask歸M04，WhatsApp AI歸M08；是文件分類，不是18個獨立程序 | [Module Catalog](module-catalog.md) |

## 服務模組總覽

| 模組 | 功能／Sub Module摘要 | AI互動與邊界 | 服務／主要檔案 | 詳細文件狀態 |
|---|---|---|---|---|
| M01 AI Chat | 模型/Agent、串流、檔案、歷史、搜尋、工具批准 | 主Agent回覆與工具調用；實際模型及工具依配置 | [ChatRoute](../../client/src/routes/ChatRoute.tsx)、[agents initialize](../../packages/api/src/agents/initialize.ts)、[server入口](../../api/server/index.js) | 已有專篇，見下方完整文件導覽；實際部署待驗收 |
| M02 對話組織 | Projects、Prompts、Bookmarks、分享 | Project不自動等於LEAF Group或Task | [Projects](../../client/src/components/Projects)、[Prompts](../../client/src/components/Prompts)、[Bookmarks](../../client/src/components/Bookmarks)、[Share](../../client/src/components/Share) | 已有專篇，見下方完整文件導覽；實際部署待驗收 |
| M03 登入與Group | LEAF登入、會話、對話綁定、刷新、加密草稿 | 伺服器綁身份與Group；快取不能授權寫入 | [login](../../packages/api/src/leaf/login)、[foundation](../../packages/api/src/leaf/foundation)、[GroupSwitch](../../client/src/components/Leaf/GroupSwitch.tsx) | [Access專篇](modules/access.md)已補；來源/權限待驗收 |
| M04 Task/Subtask | 捕獲、搜尋、原始欄位、子任務、工單ID、聊天關聯、同步 | SQL按來源READ；關聯工單ID不等於工單明細權限 | [Task UI](../../client/src/components/Leaf/TasksWorkspace.tsx)、[work服務](../../packages/api/src/leaf/work) | [Task](modules/tasks.md)、[Subtask](modules/subtasks.md) 已補 |
| M05 Work Order | 列表/full detail、建改、分類、指派、TaskLinks | 遠端工具/本地SQL；批准與execute、專用UI submit分開 | [UI](../../client/src/components/Leaf/WorkOrders)、[服務](../../packages/api/src/leaf/workorders)、[契約](../../packages/data-provider/src/workorders.ts) | [工單](modules/work-orders.md) 已補 |
| M06 To-Do | 個人待辦、完成/取消、Recurring與執行記錄 | 指定Agent及持續排程；外部操作仍需原權限 | [Todos](../../client/src/components/Leaf/Todos.tsx)、[todo](../../packages/api/src/todo)、[schedules](../../packages/api/src/schedules)、[route](../../api/server/routes/schedules.js) | [To-Do專篇](modules/todos.md)已補；一次性通知未接通，Recurring真實執行待驗收 |
| M07 Notebook | 筆記、分類、編輯、歸檔/刪除、Daily Log | leaf_save_note/search_notes；daily使用有界來源，不是Task真實狀態 | [UI](../../client/src/components/Leaf/Notebook.tsx)、[handlers](../../packages/api/src/notebook/handlers.ts)、[daily](../../packages/api/src/notebook/daily.ts)、[route](../../api/server/routes/notebook.js) | [Notebook專篇](modules/notebook.md)已補；手動daily已接線，自動每日未證實 |
| M08 WhatsApp | 接收、聊天、搜索、群組、媒體、手動發送/轉發、摘要/轉文字、公司line | 内置 Agent 不查读 WhatsApp 账号/聊天/消息；使用者收发经过已认证页面/API。每日摘要与用户触发的单条音讯转录各自授权 | [UI](../../client/src/components/Leaf/WhatsApp)、[runtime](../../packages/api/src/leaf/whatsapp/runtime.ts)、[发送 API](../../packages/api/src/leaf/whatsapp/sendHttp.ts)、[公司line](../../packages/api/src/leaf/whatsapp-company-lines) | [WhatsApp](modules/whatsapp.md) 已补；当前部署待验收 |
| M09 Contact List | 個人WhatsApp、來源引用、Group人員archive、單位住戶 | 社區權限與個人電話資料分開，不按同名自動合併 | [UI](../../client/src/components/Leaf/Contacts)、[contacts服務](../../packages/api/src/leaf/contacts) | [Contacts](modules/contacts.md) 已補；完整住戶目錄未建立 |
| M10 Voice | 原生錄音/STT/TTS、Natural Voice、會話/回答綁定、設定與日誌 | 文字進原生Agent；語音不提升工具權限 | [client voice](../../client/src/voice)、[server voice](../../packages/api/src/voice)、[Audio](../../client/src/components/Audio) | [Voice專篇](modules/voice.md)已補；實際Engine/通話待驗收 |
| M11 Skills | 部署載入、列表、上傳、編輯/檔案、分享、啟用 | 工作指令不等於資料接通、授權或實際排程 | [UI](../../client/src/components/Skills)、[deployment](../../packages/api/src/skills/deployment.ts)、[route](../../api/server/routes/skills.js)、[skill](../../skill) | [Skills專篇](modules/skills.md)已補；DB數量/運行載入未查 |
| M12 Memory | 個人共享、Agent分區、增改刪、Opt-out | 依配置讀寫持續記憶，與Notebook/來源事實分開 | [route](../../api/server/routes/memories.js)、[UI](../../client/src/components/SidePanel/Memories)、[config](../../packages/api/src/memory/config.ts) | [Memory專篇](modules/memory.md)已補；模型使用待驗收 |
| M13 PMS Capability | Task、人員/分類、供應商、工單/指派、設施預約 | 本地16定義；get_ai_tasks不在通用註冊；讀寫分別授權 | [pms.json](../../packages/api/src/leaf/mcp/pms.json)、[tools](../../packages/api/src/leaf/mcp/tools.ts) | [PMS](modules/pms.md) 已補 |
| M14 SOP/Wiki | SOP文件、Master、增量、錯誤、SmartIO表單/提交/修改任務 | 23定義，按動作/資源授權，受阻工具不能當已用 | [wiki.json](../../packages/api/src/leaf/mcp/wiki.json)、[runtime](../../packages/api/src/leaf/login/runtime.ts) | [SOP](modules/sop.md) 已補 |
| M15 MCP/Actions | Builder、連線、OAuth、目錄快取、工具執行、Custom Actions | 通用MCP與LEAF固定adapter不同；authority proof目前default-off未接線 | [MCP](../../packages/api/src/mcp)、[route](../../api/server/routes/mcp.js)、[Actions](../../api/server/routes/actions.js) | [MCP](modules/mcp.md) 已補；私有服務清單未查 |
| M16 Administration | 帳號/角色/Group、功能權、Skills、Voice、公司號碼、稽核 | 管理權不自動成為AI或PMS業務寫入權 | [admin routes](../../api/server/routes/admin)、[features](../../packages/api/src/leaf/features)、[公司管理](../../packages/api/src/leaf/whatsapp-company-lines/admin.ts) | [Administration專篇](modules/administration.md)已補；user DELETE路由未開放，逐項待驗收 |
| M17 Runtime | 啟停、DB/快取/搜尋、檔案、備份、發布/日誌 | 支撐工具和worker，不是已啟用的證明 | [啟動器](../../start-leaf-chat.ps1)、[runtime](../../infrastructure/runtime)、[scripts](../../scripts) | [Runtime專篇](modules/runtime.md)已補；登入自動啟動已配置、冷開機與實際健康待驗收 |
| M18 預留/規劃 | Calendar、Email、跨來源選人→草稿→批准發送 | 日曆/郵件頁仍為null；跨來源完整流程不能從提案推定完成 | [routes](../../client/src/routes/index.tsx)、[proposal](../../openspec/changes/leaf-connected-search-and-actions) | 預留/完整閉合未確認；不是已可用模組 |

## Skill、SOP、Memory與Workflow的文件關係

| 項目 | 真正保存什麼 | 已確認檔案／限制 |
|---|---|---|
| Skill | AI工作方式、步驟、來源與交付指令 | [project-manager](../../skill/project-manager/SKILL.md)、[leaf-active-work](../../skill/leaf-active-work/SKILL.md)、[leaf-meeting-preparation](../../skill/leaf-meeting-preparation/SKILL.md)、[leaf-motor-sourcing](../../skill/leaf-motor-sourcing/SKILL.md)；檔案存在不證明運行已載入 |
| SOP | 正式程序/規則、Master及遠端表單契約 | wiki工具能提供發現/讀寫；沒有枚舉真實SOP內容，不宣稱本地已有全部文件 |
| Memory | 用戶/Agent持續記憶 | memories API；未讀生產記憶內容或數量 |
| Notebook | 可見筆記、分類與Daily Log | notebook route/handlers；不是Memory替代品 |
| Workflow | 觸發、步驟、權限、批准、結果及失敗處理 | 本地文件說明已實作流程；Skill提到的未接通步驟不能升格為可執行服務 |

## 文件與資料夾責任

| 位置 | 用途與管理規則 |
|---|---|
| [client/src](../../client/src) | 頁面/組件/前端請求；畫面存在不等於後端接通 |
| [api/server](../../api/server) | Express啟動、route掛載、JS wrapper |
| [packages/api/src](../../packages/api/src) | TS服務、worker、工具、授權與轉換 |
| [packages/data-provider/src](../../packages/data-provider/src) | 共用型別、Schema、端點與資料契約 |
| [packages/data-schemas/src](../../packages/data-schemas/src) | model、持久化Schema及角色定義 |
| [openspec/changes](../../openspec/changes) | 提案/設計/任務/歷史驗收參考；不是當前實作權威，狀態需另行核對 |
| [docs/riverchat](.) | 系統現況與模組/能力/流程索引；保留舊日期報告的時間範圍 |
| [infrastructure](../../infrastructure)、[scripts](../../scripts) | 部署、備份、啟停與驗證；文件操作不授權自動執行腳本 |
| data、uploads、logs等運行目錄 | 執行資料、附件與日誌；本次沒有掃描內容、複製或歸檔私人資料 |

## Workflow與現有文檔導覽

- [W01–W04 Task/Subtask/Work Order](workflows/task-work-order.md)：查看、同步、AI SQL與工單提交。
- [W05–W10 Contacts/WhatsApp](workflows/contacts-whatsapp.md)：聯絡人、社區、接收、AI、發送及摘要。
- [W11–W14 PMS/MCP/SOP](workflows/pms-mcp-sop.md)：配置、讀寫授權、SOP與表單。
- [既有本機整理報告](local-runtime-housekeeping-phase-0-1-2026-10-13.md)、[資源上限調查](resource-cap-investigation-2026-10-15.md)：專題/日期證據，不代替目前健康狀態。

## 尚未完成的文件工作

M01–M17已各有模組詳情，Subtask另有專篇，W01–W24流程文件已建立；M18仍是預留/完整流程未閉合。這是文件覆蓋，不等於全呼叫圖或功能驗收已完成。真實已啟用模型/MCP服務、資料庫Skill/Memory/SOP清單、對應版本部署驗收也尚未取得。本文不將這些缺口標成已完成。

後續修改先對照實際入口與程式，再更新模組專篇、Catalog、Matrix及本文。不要搬移來源程式或OpenSpec；不要把早期聊天摘要原樣覆蓋目前狀態。

新增 [W15–W18知識與跟進流程](workflows/knowledge-follow-up.md)。一次性To-Do的舊「可喚醒」說法已更正為未接通；不與Schedule混淆。

## 六領域詳細文件導覽

[AI Chat](modules/chat.md)、[對話組織](modules/organization.md)、[登入與Group](modules/access.md)、[Voice](modules/voice.md)、[管理後台](modules/administration.md)、[Runtime](modules/runtime.md)、[W19–W24](workflows/chat-access-runtime.md)。其中管理user DELETE未掛載，Voice需單Group准入；Runtime已配置登入自動啟動，但冷開機及現場健康未驗收。

## 2026-10-20 部署／驗收追蹤

[驗收證據帳本](governance/verification-status.md)已記錄統籌提供的正式API/web/admin digest、Task前端hash、局部Tasks/WhatsApp實測、歷史同步425/120與UI100的口徑，以及測試阻塞和AccessRight/MCP等待補證據。沒有以原始碼存在或容器healthy代替整體驗收。

## 2026-11-07 本机功能更新

本页原有M01–M18服务、文件与权限索引继续保留。当前33090版本及Hub日期工单探索的有限变化见[功能更新快照](current-function-update-2026-11-07.md)；该回报不能替代各模块同版验收。
