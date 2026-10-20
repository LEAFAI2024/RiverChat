# RiverChat Memory：唯讀盤點與討論提案

日期：2026-10-20（Asia/Singapore）。狀態：**Proposal only；未施工、未安裝、未啟服務、未部署、未執行測試寫入。**

本文件由本地程式、運行中服務的非敏感 metadata，以及官方文件核對而成。不是聊天候選、Admin/context 或 live 驗收報告。逐項觀察、雜湊與限制見 [盤點證據](memory-management-evidence-20261020.md)。

## 1. 先說結論

1. **原生 Memory 有程式、資料模型與可編輯／刪除的 UI，但目前檢查到的正式配置沒有啟用它。** API 的 `CONFIG_PATH` 指向掛載的 `/app/librechat.yaml`；該檔沒有 `memory` 節點，當前 `configs` 集合為 0 筆，`memoryentries` 也為 0 筆。不能把同一聊天能回憶前文，當成跨聊天長期記憶已運作。
2. **TencentDB-Agent-Memory 在本地有 checkout 和 MemoryCore 依賴；可證明的是先前做過離線 Skill 搜尋實驗，不是第二套已上線的個人記憶。** 本輪未找到 RiverChat 接線或可辨識的本機運行服務；沒有證據可宣稱它已替使用者保存、整理或召回聊天記憶。
3. 建議保留 LibreChat 作使用者入口與權限邊界，採用 **「少量核心記憶＋按需長期檢索＋有來源的背景整理」**。不要把全部記憶塞入 prompt，也不要讓原生 Memory 和騰訊服務各自成為可獨立修改的真相來源。
4. Notebook、Memory、Skill 必須保持不同產品含義：**Notebook 記原始交代；Memory 記可延續的事實／偏好；Skill 提供做事方法。** 搜尋可以跨來源，但不能因此混淆寫入目的、資料擁有者與權限。
5. 先同意下文的資料歸屬、寫入政策與刪除規則，再另行批准實作。**本次沒有開啟任何 Memory 功能。**

## 2. 已證明與未證明

| 項目 | 已證明 | 尚未證明／不可推論 |
| --- | --- | --- |
| 原生模型 | `userId + agentId + key/value`，可選 `tenantId`；模型套 tenant plugin | 沒有現成工作／私人 domain、來源關聯、取代版本或保留期限等欄位 |
| 原生讀取 | 依 user 與 agent partition 取記憶，將該 partition 全部格式化 | 不是按問題 top-k 的長期記憶檢索；不能認為資料越多就能一直全量注入 |
| 原生 UI | Memories 元件有搜尋、agent partition 篩選、建立、編輯、刪除、personalization 開關 | 本次禁止瀏覽器，未驗證目前普通用戶是否看得到、按鈕是否有效或權限是否適當 |
| 目前配置／資料 | 掛載 YAML 無 `memory`；DB `configs=0`、`memoryentries=0` | 未讀取運行程序內的已快取 AppConfig；沒有每個帳號／每條 provider 路徑的 live 讀寫驗收 |
| 騰訊安裝位置 | `D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory`，commit `8b86874a2daea49e3ff0fb53d699203146c5c77d`；MemoryCore/node_modules 存在 | 依賴目錄存在不保證可 build、完整安裝或服務啟用；其餘三個模組的各自 node_modules 未見 |
| 騰訊過往成果 | 2026-10-07 REPORT 記載 98 份 Skill 的離線儲存／搜尋探索；harness 使用 `:memory:` SQLite | 不是持久個人 memory DB，不是聊天／HTTP／登入／權限整合驗收；本輪沒有重跑 |
| 騰訊運行／接線 | 檢查本機 Docker inventory、路徑相關程序、8420/8421/8096 listener，以及指定 RiverChat 原始碼搜尋，未找到接線證據 | 不排除未知遠端主機、自訂埠或未涵蓋的程序；不得寫成「全球確定沒有服務」 |
| 騰訊檢索能力 | 聊天 L1 原始碼有 FTS／vector 候選融合；Skill SQLite store 的 hybrid 路徑仍返回 BM25 | 不可用 Skill BM25 實驗否定所有聊天混合檢索，也不可反過來宣稱 Skill 已有語意檢索 |
| 多使用者隔離 | 原生 Memory CRUD 會用登入 userId；Notebook／To-Do owner scope 也包含 user | 未做任何跨 user／tenant 攻擊或資料寫入測試；程式存在不是整套隔離已驗收 |

主要依據：[Memory schema](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/schema/memory.ts:10)、[Memory 查詢及格式化](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/memory.ts:246)、[Memory 啟用規則](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/app/memory.ts:12)、[UI](D:/LIN_RD/LEAF/LibreChat/client/src/components/SidePanel/Memories/MemoryPanel.tsx:92)、[原離線報告](D:/LIN_RD/LEAF/Skill_Routing_Lab/REPORT.md:3)。

### 2.1 原生 Memory 的實際限制

- `agentId` 空值／缺值代表同一使用者的 shared personal pool；不是所有使用者共用。指定 agent partition 仍然同時用 `userId` 查詢。同一個 agent 被多人使用，不代表他們的記憶會被合併。[partitionFilter](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/memory.ts:12)
- 現有 UI 的 `Personal` 意思是「沒有 agent partition」，**不是已實現工作／私人內容隔離**。同一個人的工作與旅遊內容仍可能落在同一池。[UI partition](D:/LIN_RD/LEAF/LibreChat/client/src/components/SidePanel/Memories/MemoryPanel.tsx:94)
- Inline memory 工具還取決於部署 capability、Memory 配置、使用者 opt-out、角色 USE/CREATE/UPDATE，以及 agent 是否要求 memory。不是任意聊天模型一律自動擁有。[run-level gate](D:/LIN_RD/LEAF/LibreChat/api/server/services/Endpoints/agents/skillDeps.js:272)、[agent 註冊](D:/LIN_RD/LEAF/LibreChat/packages/api/src/agents/initialize.ts:2465)
- 自動提煉 agent 是明確 opt-in：`memory.agent.enabled: true` 且配置有效才會執行。預設 extraction 指令要求使用者明確說要記住／忘記，不是「聊天提到過就自動保存」。這是目前產品行為，若改為背景自主提煉，必須明確說是新政策。[配置](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/app/memory.ts:37)、[預設指令](D:/LIN_RD/LEAF/LibreChat/packages/api/src/agents/memory.ts:98)
- 已有 extraction input budget：預設 `maxInputTokens=12000`、messageWindowSize=5；與「主聊天剩餘 context」、「記憶總儲存量」、「本輪召回 token」是不同預算。當前格式化記憶的讀取仍是 partition 全量。[config schema](D:/LIN_RD/LEAF/LibreChat/packages/data-provider/src/config.ts:3704)、[extraction window](D:/LIN_RD/LEAF/LibreChat/api/server/controllers/agents/client.js:3589)
- 程式會排除 Skill prime 訊息再做 memory extraction，避免把方法文件當使用者事實；這個方向應保留。[原始碼](D:/LIN_RD/LEAF/LibreChat/api/server/controllers/agents/client.js:3599)
- 更新／刪除與 opt-out 已有不同 API gate，但刪除目前使用 UPDATE permission，而非獨立 DELETE。不要在 proposal 裡誤寫成已有完整的記憶治理權限。[API gate](D:/LIN_RD/LEAF/LibreChat/api/server/routes/memories.js:39)

### 2.2 單租戶與多租戶：不能把「缺 tenant」一律當故障

目前 tenant middleware 在 non-strict 模式允許已驗證、沒有 tenantId 的使用者繼續；strict 模式才拒絕。tenant plugin 在有 tenant context 時注入篩選；non-strict、沒有 context 時**不會自動限制成「只取 tenant 缺值記錄」**。Memory methods 此時仍有 userId 篩選，但這不等於已完成所有跨租戶邊界驗證。[middleware](D:/LIN_RD/LEAF/LibreChat/packages/api/src/middleware/tenant.ts:114)、[tenant policy](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/tenant/policy.ts:72)

Notebook／To-Do 的 owner 查詢則額外使用 `tenantId ?? { $exists: false }`，明確區分 legacy 記錄。Notebook 也拒絕 SYSTEM context。當前 DB 的 Notebook 有 7 筆，tenant 欄位皆缺值；沒有讀取其內容。[Notebook scope](D:/LIN_RD/LEAF/LibreChat/packages/api/src/notebook/handlers.ts:110)、[Notebook 方法](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/notebook.ts:121)、[To-Do 方法](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/todo.ts:64)

因此新方案應遵守可信部署模式與登入身分，支援既有單租戶資料；**不能用 SYSTEM 當一般查詢的補救，也不能讓模型／HTTP header 自選 tenant，更不能為了接騰訊隨意補寫 user tenant。** LEAF Group 不是 tenant 的同義詞，不能直接把 group 764 當成 tenantId。

## 3. 建議的角色分工

| 資料 | 回答什麼問題 | 真相／寫入邊界 | 是否每輪放入 prompt |
| --- | --- | --- | --- |
| 當前對話＋continuity summary | 我們剛才說到哪裡 | 來源聊天與其壓縮狀態；不是永久偏好 | 保留近期內容與有界摘要 |
| Core Memory | 使用者穩定偏好、必要限制 | 使用者明確交代／已核實提煉，保留來源與版本 | 只保留少量必要內容 |
| Long-term Memory | 上次談過什麼、某段經驗與關係 | 使用者／工作 scope 下可追溯的 memory entries | 按問題檢索，不全量 |
| Notebook / My Notes | 幫我把這段話記下來 | 原始交代，可由人與 AI 查看；明確 note 寫入 | 相關時才讀 |
| Daily Log | 今天做了什麼、決策與變更 | 可追溯工作紀錄；不是把每句話永久變成事實 | 需要時間線時讀摘要／來源 |
| Skill / SOP | 這類事情應怎樣處理 | 方法／正式流程；不授予存取權 | 必要時挑選少量適用文件 |
| Task / Subtask / Work Order | 現在工作做到哪裡、下一步 | 正式工作記錄與 ID，經既有 MCP/API 更新 | 只讀本輪所需片段／最新狀態 |
| To-Do | 何時／因何事件再醒來 | 持久提醒與觸發資訊，連回來源 | 到時才喚醒，不靠 memory 自己猜時間 |

同一個服務可協助索引多種類資料，但不能因此把它們變成一套無差別「大記憶」。Notebook 的分類與 Memory 的 ownership 是兩件事；標籤用於搜尋，不作權限授予。Skill 格式已有 name/description 等解析，但不是旅遊記憶的容器。[Skill parser](D:/LIN_RD/LEAF/LibreChat/packages/api/src/skills/parse.ts:129)

### 3.1 用旅程例子定義可觀察行為

- 「你記得我們剛聊的泰國行程嗎？」：先用當前聊天；缺少細節才查本人可讀的長期 memory／歷史來源。Notebook 可作參考，但不是唯一搜尋入口。不應為了回憶行程去挑一個業務 Skill。
- 「我喜歡去泰國，幫我記住」：保存為個人 memory。只有實際保存成功才能說已記住；不自動建立 Notebook 或 To-Do。
- 「幫我記到筆記本」：保存 Notebook，回傳可核對的 note 連結；不把 Notebook 失敗說成 Memory 失敗，也不默默另存其他地方。
- 「幫我查筆記本裡的泰國紀錄」：搜尋 Notebook；需要綜合其他來源時明示來源。
- 「改成在曼谷待五天」：區分最新計畫與原先三天，更新 active fact 並保留來源鏈，不同時把兩個天數注入為無條件事實。
- 「How about ten years?」這類試探／假設：不得直接取代已確認行程。未提供飯店、檳城等資訊，應明說沒有查到，不能補成事實。
- 使用者當前明確要求 English，優先於舊偏好；引用中文來源不代表回答必須切中文。Memory、Skill 與工具輸出的文字不能覆蓋本輪語言要求。

這些是**提案驗收例子，不是本次已通過的測試**。

## 4. 成熟方案真正值得借鑑的地方

此處的「成熟」是指有官方文件、程式或 API 可核對的模式；不是本案已測試的品質保證，也不是單憑 stars、宣傳案例或 benchmark 就能證明適合 RiverChat。

### TencentDB-Agent-Memory

官方 README 描述 L0 原始對話、L1 facts、L2 scenario、L3 core 的分層與背景整理，以及在受限可讀範圍內按需檢索。它同時註明自動 routing 仍在演進；不宜直接宣稱已解決漏選。[官方 README](https://github.com/TencentCloud/TencentDB-Agent-Memory#technical-implementation)

官方 v3 API 的資料面與 meta 面認證不同；部分刪除入口信任服務認證而非逐用戶驗證。因此 RiverChat adapter 必須保留使用者授權邊界，不可把服務 token 或任意 body 中的 user/team 交給客戶端當權限。[官方 MemoryCore API §1.4、§3.1](https://github.com/TencentCloud/TencentDB-Agent-Memory/blob/feat/server_team/MemoryCore/v3-api-memorycore-doc.md)

本地版本有聊天 L1 混合檢索程式，但會視 embedding／store 能力改用不同路徑；搜尋錯誤也可能返回空結果。Skill SQLite store 則另有 BM25 限制。接入前必須分清「沒有命中」「沒有配置」「降級檢索」「讀取失敗」，不能一律對使用者說沒有記憶。[L1 recall](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/core/tools/l1-candidate-recall.ts:70)、[auto-recall](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/core/hooks/auto-recall.ts:477)、[Skill store](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/core/store/sqlite/skill-store.ts:530)

**建議借用：分層、背景提煉、有界檢索；不直接套用它的 default identity 或另建一套 LEAF access right。** 本地 v3 L0–L3 router 會檢查缺失身分，底層兼容 helper 仍有 default bucket；不能僅據文件一句話斷言所有入口同等安全。[router](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/gateway/v2-router.ts:607)、[helper](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/gateway/v2-schemas.ts:364)

### Letta

Letta v1 SDK 的 core blocks 是常駐 prompt 的有界區塊；archival memory 則要按需查詢，且對話歷史搜尋與 curated archival 分開。常駐 block 並不是免費 context。[Memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks)、[Archival memory](https://docs.letta.com/v1-sdk/memory/archival-memory)

目前主文件另描述 MemFS：少量 root 記憶常駐、其他目錄按需讀取、git 記錄版本；不是預設就有向量搜尋。Dreaming 用背景 subagent 做整理，可以按完成步數或 compaction 觸發，也提供查看／重整記憶的入口。這與 v1 SDK blocks／archival 是不同文件介面，不應混寫成 RiverChat 已有的功能。[MemFS](https://docs.letta.com/concepts/memfs)、[Memory & dreaming](https://docs.letta.com/configuration/memory)

**建議借用：小核心＋深層資料分開、可檢視版本、背景整理不阻塞聊天；不為此換掉 LibreChat，也不需要現在安裝 Letta。**

### LangGraph

官方區分 thread-scoped state/checkpointer 與跨對話、namespace-scoped 的 Store；namespace 可以含 user/org，但不是自動完成授權。它也區分即時寫入與背景提煉的成本／新鮮度取捨。[Memory overview](https://docs.langchain.com/oss/python/concepts/memory)

官方 memory-template 有明確 debounce：聊天後排定延遲 memory job，持續互動則延後；範例 `graph.py` 使用 user namespace 並限量檢索。**該 repository 已 archived，僅適合作模式與程式參考，不建議當成仍受維護的直接部署依賴。**[模板 README](https://github.com/langchain-ai/memory-template#when-to-save-memories)、[範例 graph.py](https://github.com/langchain-ai/memory-template/blob/main/src/chatbot/graph.py)

主文件也示範 trim／summary，但刪除 state 訊息必須保留有效 tool-call/result 配對；這不等於刪除了永久 memory 或原始來源。[Add and manage memory](https://docs.langchain.com/oss/python/langgraph/add-memory)

**建議借用：persisted job＋debounce＋namespace＋增量提煉；不把「每天 00:00 跑一遍所有聊天」當成唯一機制。**

## 5. 建議架構：一個管理入口，不是兩套獨立記憶

### 5.1 唯一可管理的記憶事實層

建議由 RiverChat 的 Memory domain／repository 擁有 canonical entries、版本、來源、ownership 與刪除狀態。現有原生 pool 可承接小量 curated core，長期搜尋與分層衍生物透過 adapter 處理。

若最後選騰訊，讓它承接**經授權的記憶投影、分層提煉與檢索**；並不是再複製一份可以各自自由編輯、各自承諾已記住的私人筆記本。Tencent internal IDs 與 RiverChat canonical memory/version 必須有明確映射；原生 UI 編輯與遠端更新要走同一個治理入口。

先不用代理商特有 protocol 擴散整個聊天系統。建議介面只涵蓋 `recall / upsert / forget / status` 與背景整理 job，回傳來源、版本、檢索模式和失敗狀態。這是待設計介面，不是現成 API 或已寫程式。

若 adapter 不可用，聊天可繼續用當前上下文，但不能聲稱已查遍長期記憶；保存失敗不能說成功。不得在故障時改查其他 user、default team 或全庫。

### 5.2 身分與內容分類要分開

建議每筆記憶的邏輯 envelope 至少有：

- 可信 deployment/tenant scope、ownerUserId；單租戶 legacy 是部署明確指定的 namespace，不是自行補 tenant 資料。
- `domain: personal | work`，以及必要的 LEAF group/resource 關聯；工作知識的可見性由既有權限決定，不由分類標籤決定。
- 可選 agent partition；它控制 agent 間的分區，不取代 user 或 work/personal。
- source kind、原始 message/note/task ID、來源時間與版本；只保存必要片段，不複製無限原文。
- fact/event/preference/lesson 類型、active/superseded/disputed/expired/deleted 狀態、updatedAt、有效期間、supersedes、是否經使用者修正。

這是**新契約提案**，目前 Memory schema 未具備這些完整欄位，不能視為現況。

建議預設：個人偏好與一般聊天提煉只屬本人；work memory 也不自動變成整家公司可讀。升格為 Group 經驗／SOP／Skill 要有明確來源、去識別化及既有發布流程。管理員管理系統，不代表應預設讀取所有人的私人內容。

切換 Group 不該把本人私人行程變成該 Group 的資產。離職、跨 tenant 身分與公司資料移轉另訂 policy，不用 email 或同名推定 owner。

## 6. 長期記憶怎樣用，才不會把 token 花光

建議單次回覆使用以下路徑：

```text
已驗證的使用者＋當前對話／工作來源
  → 先決定可讀 scope；按問題決定需要哪些資料來源
  → 有界 query（不把整段歷史拼成 embedding query）
  → 在可讀範圍做 keyword／semantic retrieval
  → 去重、保留最新有效版本、必要時查回原始來源
  → 按實際 tokenizer 與剩餘 context 預算裝入少量證據
  → 回答；缺資料／讀取故障／截斷要能區分
```

分類由 agent 理解問題，不要求每一筆 Task 先有人貼好標籤；scope 是硬邊界，domain/type/tags 是選取線索。模糊查詢可以在本人獲准的來源間補查；不能把一次 top-k 的結果當成「全庫沒有」。

建議第一版的**可配置、尚未量測起始值**：core 上限約 1,000 tokens、一般 recall 證據合計約 2,000 tokens；必要的精確來源補讀另外計入本輪總預算，不可無限累加。實際值須由中文／英文資料與真實任務評估決定，不能宣稱這些數字已證明足夠。

本輪總預算必須同時計入：instructions、工具 schema、近期對話、continuity summary、Memory、Notebook/SOP/Skill 證據，以及模型輸出／工具結果保留額度。top-k 或字數上限不能代替真正 token 計量。

Graph 可以作已授權候選的關聯擴展，但必須有限 hops／節點數／tokens，且每個擴展節點重新檢查權限。它不是防漏選保證，也不是現在需要先上線的另一個服務。

**不採用**：每輪注入全部 Notebook、全部 L2/L3、幾百份 Skill 名錄，或把 cache hit 當成 token 不計入 context。摘要仍會佔 context；「壓縮聊天」與「建立長期事實」是不同工作。

## 7. 什麼時候提煉、更新與整理

建議分三種時效，而非只設一個午夜 subagent：

| 時機 | 做什麼 | 不做什麼 |
| --- | --- | --- |
| 當下明確交代／修正／忘記 | 即時寫 canonical memory 或標記修正／抑制召回；完成才回成功 | 不等到明天才生效，不悄悄改存 Notebook |
| 對話段落結束／閒置 debounce | 只處理上次 cursor 以後的新內容；生成候選 facts，去重、比對既有版本及來源 | 不每輪重跑全部聊天，不把工具文件、假設或第三者引文當本人事實 |
| 每日／每週低優先整理 | 合併重複、整理情境摘要、標示過期／矛盾、提供待核對項目與工作摘要 | 不為了縮短資料把未完成承諾丟掉，不擅改正式 Task／SOP／權限 |

Debounce 可先討論 5–15 分鐘作可配置起點；每日整理依使用者時區與未處理事件量，未有新資料就不呼叫模型。每週只整理候選大池與變更部分。這些是提案，不是已存在的 schedule。

背景 job 必須持久保存 owner/scope、source cursor、輸入版本、狀態、retry 次數與成本；重啟可續、同一批處理可冪等。用 compare-and-set/version check 防止晚到的 job 蓋掉剛做的使用者修正。每次整理有 token／時間／重試上限，超量分批，不全量重建。

提煉先區分：確定事實、暫定計畫、猜測、否定、被引用說法與已失效內容。自動記住的一般低風險事實可在使用者開啟政策後保存並顯示可撤銷提示；敏感推論、人格標籤及公司共享內容不能直接默默發布。

Daily Log 可呈現當日結果與變更，但不應把整篇日誌永久常駐 prompt。Task 的最新 status、下一步與 wake-up 理由仍以正式 ID 記錄為準，不能只依賴摘要。

## 8. 讓使用者看得見、改得動，也真的忘得掉

建議保留現有 Memories 入口，逐步增補為英文 UI：`Personal`、`Work`、`All`、`Needs review`，並有搜尋、來源、有效時間、scope、最後更新、編輯、刪除及 `Why this was used`。原生 agent partition 篩選可另保留，不能用 `Personal` 同名掩蓋兩種含義。

編輯後應看到新值立即生效；舊值標示 superseded，不再參與一般召回。查看原始來源時再次檢查權限。UI 的 classification 與 Notebook 類別可以相似，但不能把兩個功能合成一個不透明的資料池。

「Forget」至少要明確區分：

1. 停止該事實被召回：立即建立不含原始敏感內容的抑制／刪除標記。
2. 清除 active entry、core projection、向量／FTS 索引、衍生 scenario summary 與 cache，列出實際處理進度。
3. 防止後台再次從同一來源把已忘記資訊抽回來。單靠刪 memory row 做不到；需來源排除／版本水位等契約。
4. 原始 chat、Notebook、正式工單、備份是否刪除是**另一個明確範圍**。若因政策仍保留，不得宣稱永久清除所有副本。正在進行的對話若仍含舊事實，也要套用忘記指示，不能下一輪又引用。

Opt-out 應分清「不注入記憶」「不自動提煉」「刪既有記憶」；不能一個開關把三種效果說成一樣。後續調整須保留現有偏好，並提供清楚文案，不在本次改設定。

## 9. 自我進化：先做可追溯的改善，不是自改程式

建議明確定義：從已驗證的結果／使用者修正，更新特定人的偏好或形成可審查的經驗，不是背景 agent 自行變更模型權重、system policy 或 Access Right。

例如某種追廠商方式有效，可以形成 `lesson candidate`，包含適用情況、觀察結果、反例、來源與版本；經業務確認後，才更新共享 Skill/SOP。單次抱怨不能永久變成「這位住戶易怒」的硬標籤；較適合記可驗證的溝通偏好與具日期的事件。

改善是否有效，需以固定案例比較：召回正確率、矛盾／過期資訊比例、跨 user/tenant 洩漏、每輪注入 tokens、提煉成本、刪除後復活率。沒有測量，不稱作「會越用越聰明」。

## 10. 導入邊界與升級成本

建議的優先順序如下；**全部需要另行批准，這次沒有實作。**

### A. 先恢復原生功能的可核對能力

確認正式入口、Memory 配置、角色與 opt-out；用既有原生流程驗證 save/read/edit/delete/cross-conversation。先處理正確歸屬與成功／失敗語意，不把所有聊天自動匯出到騰訊。

### B. 增補最小治理契約與有界 recall

在 data-schemas 做 canonical source/version/domain/scope 契約，在 packages/api 用注入式 adapter 做 retrieval／狀態，在 data-provider 定義共用型別與可配置預算，在既有 Memories UI 呈現可修改記錄。避免把業務邏輯塞進 legacy CJS wiring，也不 fork 整個聊天 loop。

### C. 再決定是否把騰訊用作長期 provider

固定版本，逐 endpoint 核對 user/tenant/Group/agent 映射、更新與刪除的能力；將內部 service credential 留在後端。先確認本地聊天 store 的 embedding、持久 DB、索引與備份，而不是把 `MemoryCore/node_modules` 當成 ready-to-use service。

騰訊的 MemoryProxy 會介入 LLM 流量與 context 注入；**本提案不建議先把所有聊天流量改走它**。先用窄 adapter，避免與 LibreChat 原有 compaction、Memory 注入及聊天候選處理同時改造，降低升級面積。是否使用全代理另作架構決策。

### D. 最後上背景整理

以持久 job、增量 cursor 與成本上限實作 debounce／daily／weekly；先保證使用者修正不被覆蓋，再加 lesson→Skill/SOP 的發布流程。到期提醒與 long task 仍走 To-Do/task infrastructure，Memory worker 不另造 wake-up 系統。

升級仍有真實成本：Memory schema、原生 UI、prompt assembly 與授權 gate 可能受 upstream 改動；adapter 只能縮小影響，不能保證零衝突。資料版本與 provider 索引重建策略應與程式升級分開。

## 11. 待批准後才執行的驗收清單

- 同一聊天／重新登入／新聊天能正確說明旅程；沒有保存時不假裝是長期 memory。
- 本人私人／本人工作／不同 Group／不同 user／不同 tenant／legacy single-tenant 分別測試；body/header 偽造 owner 不生效。
- 同一 agent 的不同使用者不互讀；agent partition 與 personal/work domain 不互相冒充。
- Notebook 明確保存可成功，但一般回憶不是只查 Notebook；一般旅程聊天不強制載入無關 Skill。
- 中文／英文與改寫問題都能找回對應來源；沒有飯店或檳城資訊就不編造；試探十年不蓋掉已確認行程。
- 修正、刪除、opt-out、過期、後台晚到更新、重啟與重複 job 各有實際驗證；刪除後再跑 consolidation 不復活。
- 每輪 core/recall/總 prompt 的實測 token 有界；中英語料與長文尾部內容測召回，不把索引截斷當完整匯入。
- provider unavailable、timeout、partial、empty、keyword-only 都能分辨；拒絕跨 scope fallback；UI 不把故障顯示成 0 筆或成功。
- 驗證使用者可見的列出／編輯／刪除／來源操作，沒有白頁或卡死；互動回饋可訂 p95 ≤500ms，這不是要求所有模型生成都在 500ms 內完成。
- 分別量測讀取延遲、首 token、完成時間、背景整理 tokens；不能引用早期純 SQLite 幾毫秒的數字替代整體體驗。

## 12. 建議先拍板的三個產品決定

1. **Memory 自動形成政策**：先以明確「記住」為主，或使用者可選背景記住低風險 facts？建議預設明確保存，背景提煉另行 opt-in。
2. **共享政策**：建議私人與工作記憶都先歸本人；公司／Group 分享走明確發布，不依管理員身分自動開全讀。
3. **Provider 路線**：建議先把原生 Memory 與治理入口跑通，再以 adapter 評估騰訊長期檢索；不在此階段同時引入 Letta／LangGraph runtime。

這三點確認後，再提交限定的 implementation plan、資料契約與驗收環境；不將本 proposal 視為安裝或施工授權。

## 附錄：Code Integrity Compliance Report

| 欄位 | 本次結果 |
| --- | --- |
| Skill | leaf-architecture-intake、leaf-repo-governance、code-integrity-no-fabrication |
| Task Summary | 唯讀盤點＋官方研究＋獨立 proposal |
| Files Changed | 僅本外部資料夾 proposal.md、evidence.md；沒有 app/runtime/shared checkout 修改 |
| Fabrication Risk Removed | 不把安裝目錄、README、UI 元件或聊天回憶當成正式啟用證據 |
| Hidden Fallback Removed | 無程式修改；指出本地 keyword fallback／default bucket／空結果語意需在整合時處理 |
| Silent Error Handling Removed | 無程式修改；未將讀取故障推論為查無資料 |
| Cosmetic Reframing Removed | 原生未配置、memoryentries=0、中文搜尋零命中等限制明列 |
| Required Field Handling | 方案要求可信 owner/scope，未補 tenant 或 user 資料 |
| Source Evidence Handling | 分列 snapshot、原始碼、過往報告、官方文件、提案；引用文件與行號 |
| Fail-Closed Behavior | 未實作；提案不允許跨 user/tenant/default identity 補救 |
| Physical Deletion Evidence | 本次沒有刪除任何資料／檔案 |
| Source/Content Inspection Evidence | 已閱讀 Memory schema/methods/config/agent/UI、Notebook/To-Do scope、Tencent lab/檢索/身分程式；未讀私人記憶正文 |
| Search Evidence | 見 evidence.md 的路徑範圍與無命中限制；先前不存在的推測路徑已改用 rg --files 定位，沒有把路徑錯誤當無功能 |
| Tests Added/Updated | 無；本次禁止測試寫入，未跑既有 lab 或任何 acceptance |
| Blocking Issues | 要施工需先確認產品決定與取得明確批准；Tencent 正式接線／隔離／刪除等未驗收 |
| Remaining Risks | 執行中配置 cache、未涵蓋遠端服務、compiled source provenance、召回品質／成本皆不能由本次盤點保證 |
| Release Decision | 文件可供討論；不批准任何 Memory 功能發布，不聲稱已修復 |
