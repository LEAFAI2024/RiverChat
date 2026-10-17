# M11 Skills

複查：2026-10-17，當前共享原始碼；資料庫Skill、實際載入及模型執行未驗收。流程見 [W15–W18](../workflows/knowledge-follow-up.md)。

| 子模組 | 功能與呈現 | 實作／接線 | 驗收 |
|---|---|---|---|
| S01 目錄/啟用 | SkillsView、側欄清單、篩選、詳情、啟用狀態 | 有UI與skillStates載入；可見/啟用/可調用分開 | 待驗收 |
| S02 建立/匯入 | Create、Upload/import表單 | POST /api/skills、/import；檔案路徑/大小等驗證 | 待驗收 |
| S03 編輯/檔案 | Skill內容、檔案樹、預覽/編輯、上下載/刪檔 | resource VIEW/EDIT/DELETE與功能權檢查 | 待驗收 |
| S04 分享 | 分享對話與資源存取 | 分享不等於獲得外部工具權；defaultActiveOnShare另有設定 | 待驗收 |
| S05 部署載入 | skill/下SKILL.md及references/scripts/assets | deployment loader有接線，檔案來源與DB文件分開 | 本地4個SKILL.md，實際runtime載入待查 |
| S06 Agent使用 | 手動選擇、always-apply、catalog/Skill工具 | initialize有resolveManualSkills/resolveAlwaysApplySkills與accessibleSkillIds路徑 | 模型實際採用及失權待驗收 |

## 能力與限制

Skill提供工作步驟，不建立連線、不賦予權限，也不自行排程。前言中的always-apply、disable-model-invocation、user-invocable有不同用途，不能把檔案存在當成每一模型回合已載入。使用者啟用覆寫目前有200項上限；沒有可存取Skill時不意味應該讀取其他人的Skill。

部署來源預設skill/，可由DEPLOYMENT_SKILLS_DIR指定；依README為共享唯讀來源，與MongoDB的使用者Skill文件不同。本地確認project-manager、leaf-active-work、leaf-meeting-preparation、leaf-motor-sourcing；不把空chart-output目錄計入可用Skill，也不推算DB總數。

## 檔案

- [Skills UI](../../../client/src/components/Skills)、[skills route](../../../api/server/routes/skills.js)：清單、匯入、CRUD與檔案接口。
- [handlers](../../../packages/api/src/skills/handlers.ts)、[deployment](../../../packages/api/src/skills/deployment.ts)、[skillStates](../../../packages/api/src/skills/skillStates.ts)：來源、處理及啟用狀態。
- [agents initialize](../../../packages/api/src/agents/initialize.ts)、[agents/skills](../../../packages/api/src/agents/skills.ts)：Agent解析與注入。
- [本地skill](../../../skill)、[Skill model](../../../packages/data-schemas/src/models/skill.ts)：部署指令與DB模型。

後續驗收：當前構建的目錄來源、ACL、啟用/分享預設、手動/always-apply行為、匯入路徑拒絕、檔案操作與模型引用。未修改Skill或使用者資料。
