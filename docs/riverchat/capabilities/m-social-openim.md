# M · Social / OpenIM AI 能力盤點

盤點基準：RiverChat Social commit `b07e65089090a185e5019def744adc0840139bf6`，OpenIM 部署文件 commit `aaeb6e0f330c69a786d8705574f9d4b8cab1ff6a`；日期：2026-11-11（Asia/Singapore）。環境為 M 唯一 Social 工作樹的程式碼及一次隔離合成測試，非正式 RiverChat 或 AWS 發行版本。維護／模組驗收窗口：M / OpenIM Server；Messenger Hub 正式訊息及自身能力由 Q 另行盤點，K 負責共用接線，BB2 負責登記及部署整合。依《RiverChat Capability Hub 統一納管規定 v1.0》，新 AI 能力先登記、完成授權及驗收後才啟用。

## 實際狀態

已檢查 `packages/api/src/agents/initialize.ts`、Agent/MCP 相關原始碼、Social 程式、`api/server/routes/social.js` 與 `docs/riverchat/social-openim-session.md`。在本基準所查範圍未找到 Social / OpenIM 操作已註冊為 AI 本地工具或透過 Capability Hub 發現的證據；本基準也沒有 K 後續版本的共用 capability 目錄，不能據此推定現行 release 的其他工具狀態。沒有執行外部 MCP `tools/list`，不能推定其他 MCP 無相關工具。以下兩項是產品方向的候選業務操作，ID 僅供盤點、待 K/BB2 對照 Q 去重；契約版本未訂、工具尚未存在，**不是已登記啟用的工具或權限承諾**。

| 候選 ID | 操作與入口 | 實作、參數及資料 | 授權與副作用 | 登記／接線／部署／驗收 |
| --- | --- | --- | --- | --- |
| `rc.social.message.read` | 經明確授權取得指定共享房間的相關訊息或上下文；普通聊天、Master、Special Agent、Sub-agent／背景入口均未接線及未驗。 | 候選版本未訂；尚無 AI 工具、HTTP adapter 或 MCP 契約。產品方向見 OpenIM 專案 `RIVERCHAT-INTEGRATION-PLAN.md` 的 AI access 邊界；查詢參數、欄位、分頁、完整性及資料新鮮度待設計。OpenIM 使用者 SDK 不等於 AI 工具。 | READ。配套／平台開關尚未實作或確認；須依實際情境驗證公司、Project／Group、使用者／角色、房間／訊息資源，以及 AI 主體、持有人與委派授權。舊私人 AI 對話預設不分享；Hub 正式內容由 Q 的權限契約控制。 | 已盤點候選；能力目錄登記未確認、未接線、未部署、未驗收。缺實際工具、AI 主體／委派來源、輸入輸出契約、授權撤銷與成功／拒絕證據。 |
| `rc.social.message.send` | 已授權 AI 在允許的對話發送訊息；人與 AI 為不同主體，Agent／Sub-agent 運輸方案未定。普通聊天、Master、Special Agent、Sub-agent／背景入口均未接線及未驗。 | 候選版本未訂；尚無 AI 工具、HTTP adapter 或 MCP 契約。收件者、房間、格式、送達狀態、冪等及重試契約待設計；一般 OpenIM 群訊與 Hub 逐人正式訊息須區分，不能冒稱相同實作。 | 發送／外部副作用。配套／平台開關、批准與稽核流程待定；須按當次情境驗證公司、Project／Group、用戶／角色、房間、收件人及 Agent 持有人／委派。未知送達不得盲目重送。 | 已盤點候選；能力目錄登記未確認、未接線、未部署、未驗收。缺可執行工具、Agent 授權、發送批准、撤權和成功／拒絕／未知送達證據。 |

候選不意味 AI 必須持續監聽，也不預先決定 Master 與 Sub Agent 必須透過 OpenIM 或 Hub 通信；該架構仍待產品決定。對正式 Hub 訊息的讀、送、回執由 Q 按自身實際契約另行盤點，同一業務操作如有多種接法應由 BB2/K 協調去重。

## 已排除的內部及使用者接口

`POST /api/social/im/session`、房間建立／列舉及成員邀請是使用者 Social 接口；`/api/social/v1/oidc/*`、`hub-addresses:resolve` 與 `hub-authorization:check` 是身分或服務間接口，均非已註冊 AI 工具，不計入 AI 已可用能力。`packages/api/src/social/connector.ts` 和 `hubClient.ts` 包含接收後的 Hub 擷取／回執元件，也不代表 Agent 已可發現或執行。

## 2026-11-11 K、Q 去重及接線契約

K、Q 已確認以下是不同業務，保留各自候選 ID；仍需實作、授權與驗收後才可讓 AI 使用。

| 資料與業務所有權 | 候選能力 | 判斷 |
| --- | --- | --- |
| M：OpenIM 普通聊天訊息及房間 | `rc.social.message.read`、`rc.social.message.send` | 針對經授權的普通聊天內容；不代表取得 Hub 正式訊息權限。 |
| Q：Hub canonical 正式訊息 | `rc.messaging.formal-message.read`、`rc.messaging.formal-message.submit` | Hub 依正式訊息的收件人及授權範圍處理；版本或傳輸方式不同仍是同一業務操作。 |

Hub 的 pointer／outbox 發送、`connector_persisted` 和 `agent_ack` 目前是內部傳輸或回執事件，不另列可由 AI 發現的工具。未來若開放 AI 直接操作，須另訂契約及驗收；不可把 OpenIM 房間成員身分當作 Hub 正式訊息閱讀權限。

### M 接線條件：發現、驗權、執行

1. **發現**：目前沒有可執行的 M AI 工具、可信 AI 主體與委派來源，故不得將兩項候選能力注入可發現的 resolver map。若另有管理清單，可標示 planned／unavailable，不得顯示為可執行。K 的 `CapabilityResolver(groupId)` 與 `createCapabilityHub(resolvers, validateGroup)` 是發現介面，Group 驗證本身不足以授權房間或訊息。
2. **每次驗權**：真正實作後，服務端從可信來源取得人類與 AI 的不同身分、AI 持有人及有效委派，依實際情境確認帳號狀態、公司／Project／Group、目標房間、當前成員及訊息權限。缺少、撤銷或無法驗證時拒絕；不得信任工具呼叫參數自報身分。私人 AI 舊對話預設不共享，需使用者明確選擇可分享內容。
3. **執行**：讀取只回傳當次獲授權的範圍；發送前重新驗權並接入 K 的共用外發 CRS、批准及稽核契約。實際介面、錯誤碼、資料欄位及冪等策略尚待各負責窗口定版。任何等待批准後的發送須再次確認權限；送達結果不明時不得盲目重送。
4. **啟用驗收**：必須有實際 adapter 與工具契約，並測試不同人／AI、委派與撤權、跨公司／Group、房間非成員、來源服務故障、批准、去重和未知送達等成功與拒絕路徑；再由 K 接線並交 BB2 整合。這些是待完成條件，並非已實作或已部署。

核對基準：Q 的 Hub 清單 commit `8807073156cb9edbc020f2b14e934b6df61043e0`；K 的 catalog commit `1eab41df7a5d57150b4c5a6f3185ac7adfa71204` 與 BB2 提供的 release commit `47c3abce168358bf4ec56ec0f27920ed17be3e95` 的 `catalog.ts` 為同一 Git blob `9d87d2b9608dc5076ae8b006db8bc41876b16fe6`。M 樹現有 Social authority focused tests 共 5 suites、38 tests 通過，覆蓋合成身分與部分拒絕路徑；另以記憶體載入上述 catalog 原始碼、使用模擬 group validator 測試空 map 不列出 Social、兩個 ID 查詢回 unavailable、拒絕的 Group 不可列出。這些不是實際 release runtime 的完整驗權、AI 執行或 AWS 接線測試。

## 2026-11-11 合成 POC 證據與限制

- 一次本機隔離測試使用 OpenIM Server `v3.8.3-patch.18`、WASM SDK `3.8.3`、合成 A/B/C/D 與 Hub Q commit `3e2dee790d8c2e501003fbba1d4bd92abd94f8c4`：OpenIM 一對一及原生群組 B/C live/history 可收到，D 非成員的 SDK group history 為空，管理端以 D 為發送者的群組發送返回 1203。這不證明 D 的所有服務端歷史讀取路徑均明確拒絕。
- Hub 以每名收件者分開建立 canonical 訊息與 1:1 pointer；B/C 各自收取、fetch 與兩段 ACK，D 的 Hub fetch 各返回 404。故障注入顯示 response 遺失時已送達訊息仍可標為 `unknown_delivery`；重跑未重送。Hub 最終證據 commit `88d424cccc3ade71d7c9d879f7438a158e6559cc`。這不是一個 OpenIM 原生群組 pointer，也不是 AI 能力已接入的證據。
- M 證據檔 `D:/LIN_RD/_tmp/OpenIM-e2e-synthetic-20261111/evidence-summary.md` SHA-256 `8E99A81539BA0F3436C20128920E3B2D9370B6EC409F26E58D20D0BE5D086810`。兩種 POC 均使用合成身分與本機測試狀態；缺實際 RiverChat 登入、真實租戶及 Project 資源授權、成員撤權、AI 委派、Capability Hub 發現／執行、各入口和 AWS 同版驗收。
