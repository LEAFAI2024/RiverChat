# Memory 唯讀盤點：非敏感證據與限制

觀察日期：2026-10-20；本輪 runtime observations 分次取得，07:56:31 +08:00 有本地時間讀值，文件核對時間為 08:01:36 +08:00。這不是原子 transaction。主線同時更新 source，因此不宣稱所有檔案或服務在整段期間完全不變。

## A. 範圍與執行紀律

- 未安裝依賴、未 build、未啟動／重啟／部署服務、未啟瀏覽器、未執行 Memory 測試或保存／修改／刪除。
- 只讀當前 LibreChat 配置的白名單 metadata；沒有讀其他專案的 `.env`。
- 只從 API 既有執行環境取得原生 app Mongo 連線供唯讀查詢；URI、密碼、tokens、個人 memory／Notebook 正文未輸出。
- 執行短生命週期 `docker exec ... node` 做檔案雜湊、YAML 白名單投影與 DB metadata 查詢；MongoClient 均在 finally close。未建立常駐 worker、診斷容器或瀏覽器，因此沒有本輪遺留服務需要停止。
- 文件寫入僅此資料夾；shared checkout 未由本輪寫入。未 cleanup／刪除他人候選或正式服務。

## B. Source 與 runtime identity

初次本地 HEAD：`2353becd74a3b5764710b095ef425bba40799332`。

07:56:31 +08:00 再讀 HEAD：`9906fc7ee68812e8a5f1c832441e50522bbdd91f`。這個改變來自共享環境的其他工作，不是本次 commit；本輪沒有 commit、stash、reset 或 checkout。

當次 API container：`riverchat-api-1`。

Image：`sha256:22335bd1a99a09655bb1ea30ab900cdacfed90836bd1bc70375e2335af72c848`。

StartedAt：`2026-10-19T22:14:18.815322019Z`。當時 Docker 顯示 healthy；只證明容器健康狀態，不證明 Memory 可用。

目前看到的相關服務另有 nginx web、admin panel、MongoDB、leaf-postgres 與 voice services；未見可辨識的 Tencent MemoryCore/Knowledge/Proxy/Panel 容器。使用 `docker ps -a` 包含 stopped 容器，不只看 running。

### B.1 已核對相同 bytes 的四個 source 檔案

下面檔案在現有 API container 內存在，SHA256 與當時本地檔案相同。**這不是整個 image 與 checkout 等價證明，也不證明對應 compiled dist 正在執行同一版本。**

| 相對於 LibreChat root 的檔案 | SHA256 |
| --- | --- |
| packages/api/src/agents/memory.ts | b484dcf4c28d2adfefbb27d4a9adbc09df97df9bac8e320baed86e1f8eabddf6 |
| packages/data-schemas/src/methods/memory.ts | d81851613e58b362d3f60b56dfea1d58d503070af39c555351a1a865e51f26ef |
| packages/data-schemas/src/schema/memory.ts | 69c12673a4921bb7c675d50e69cdfd4df14866e77d8ba9868fec785b8edfe325 |
| packages/api/src/memory/config.ts | 749606e090ef2e41c4b55f25e8f9a2f2e75f2cbab1fae812241bf0f67c3d8bf9 |

## C. 正式配置與 DB 白名單觀察

Docker inspect 只投影 image、StartedAt、YAML mount metadata：

```text
Host: D:/LIN_RD/LEAF/LibreChat/infrastructure/runtime/private/librechat.yaml
Container: /app/librechat.yaml
CONFIG_PATH override present: true
CONFIG_PATH is the mounted YAML: true
Container node cwd: /app
```

沒有將原 YAML 全文寫入報告。安全投影結果：

```json
{
  "yamlMemory": {
    "present": false,
    "disabled": null,
    "personalize": null,
    "tokenLimit": null,
    "charLimit": null,
    "maxInputTokens": null,
    "messageWindowSize": null,
    "agent": {
      "configured": false,
      "enabled": null,
      "hasId": false,
      "provider": null,
      "model": null,
      "instructionsPresent": false
    }
  },
  "tenantStrict": "unset",
  "memoryRelatedEnvKeyNames": [],
  "configuredMcpCount": 0,
  "modelSpecsMemoryDeclared": 0
}
```

`null` 表示節點缺少／未設定，**不是讀出一個明確的 false 設定**。`memoryRelatedEnvKeyNames` 僅按 TENCENT/MEMORY/TDAI 名稱比對；不排除通用名稱的設定。`configuredMcpCount=0` 只限該 YAML 的 `mcpServers` 節點，不代表所有 LEAF 原生 MCP clients 故障或不存在。modelSpecsMemoryDeclared 只數該 YAML `modelSpecs.list[].preset.tools` 的字面宣告，不涵蓋 DB agents。

配置載入依據：[loadCustomConfig wiring](D:/LIN_RD/LEAF/LibreChat/api/server/services/Config/loadCustomConfig.js:10)、[base config 與 DB overrides 接線](D:/LIN_RD/LEAF/LibreChat/api/server/services/Config/app.js:36)、[Memory 缺配置時的結果](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/app/memory.ts:12)。

現有 API 的 Mongo driver 連上其既有 app database：`leaf_app_g1b2_v2_20260929`。沒有使用其他專案環境設定、外部 PMS SQL 或外部資料庫憑證。

唯讀查詢包括 `listCollections`、`find`（僅 overrides.memory/欄位存在性白名單投影）、`aggregate` group-by 欄位型別：

```text
Matching collection names: notebooks, configs, memoryentries
configs count: 0
configs with memory override: []
memoryentries aggregate groups: []  → collection currently contains 0 rows
notebooks aggregate: 7 rows; tenantId missing; agentId missing
```

沒有查詢 Notebook 標題／正文、使用者姓名、email、記憶 key/value 或個別 userId。沒有用這些數量推論某人的舊記憶已遭刪除；歷史服務／其他 DB 的狀態沒有核實。

未讀取 Express 程序內的已解析／快取 AppConfig；沒有 authenticated HTTP request 或角色實際授權驗證。因此「目前載入來源沒有啟用 Memory 的設定」可證明，不能聲稱所有 per-run gate 已逐一觀察。

## D. 原生程式證據索引

| 問題 | 可查來源 |
| --- | --- |
| user/agent/key/value/tenant 欄位 | [schema/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/schema/memory.ts:10) |
| Memory tenant plugin 註冊 | [models/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/models/memory.ts:6) |
| 缺 agentId 為本人 shared pool | [methods/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/memory.ts:12) |
| by-id 更新／刪除 owner 條件 | [methods/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/memory.ts:201)、[handlers.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/memory/handlers.ts:1) |
| 全 partition 與單 partition 查詢 | [methods/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/memory.ts:226) |
| 格式化全量內容；readFailed 分支 | [methods/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/memory.ts:266) |
| agent partition 穩定 ID | [agents/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/agents/memory.ts:477) |
| 記憶注入前檢查、request cache | [agents/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/agents/memory.ts:517) |
| 提煉須明確 enabled | [app/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/app/memory.ts:37) |
| 預設提煉政策 | [agents/memory.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/agents/memory.ts:98) |
| USE／opt-out／配置 gate 與來源載入 | [AgentClient](D:/LIN_RD/LEAF/LibreChat/api/server/controllers/agents/client.js:3301) |
| inline 工具 gate | [skillDeps.js](D:/LIN_RD/LEAF/LibreChat/api/server/services/Endpoints/agents/skillDeps.js:272) |
| extraction token、window、個人化配置 | [config.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-provider/src/config.ts:3704) |
| 去掉 Skill prime、限長 extraction input | [AgentClient](D:/LIN_RD/LEAF/LibreChat/api/server/controllers/agents/client.js:3599) |
| agent partition 的 access validation | [authorization.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/memory/authorization.ts:1) |
| Memories API 權限 gate／JWT | [routes/memories.js](D:/LIN_RD/LEAF/LibreChat/api/server/routes/memories.js:39) |
| UI 搜尋、partition、開關 | [MemoryPanel.tsx](D:/LIN_RD/LEAF/LibreChat/client/src/components/SidePanel/Memories/MemoryPanel.tsx:61) |
| UI 編輯 mutation | [MemoryEditDialog.tsx](D:/LIN_RD/LEAF/LibreChat/client/src/components/SidePanel/Memories/MemoryEditDialog.tsx:58) |
| UI 刪除與確認 | [MemoryCardActions.tsx](D:/LIN_RD/LEAF/LibreChat/client/src/components/SidePanel/Memories/MemoryCardActions.tsx:34) |
| tenant strict/non-strict 行為 | [middleware/tenant.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/middleware/tenant.ts:114)、[tenant/policy.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/tenant/policy.ts:72) |
| Notebook 單租戶 scope 與 SYSTEM 拒絕 | [notebook/handlers.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/notebook/handlers.ts:110) |
| Notebook note/daily_log/source | [schema/notebook.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/schema/notebook.ts:17) |
| Notebook owner scope 查詢 | [methods/notebook.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/notebook.ts:121) |
| To-Do owner scope 查詢 | [methods/todo.ts](D:/LIN_RD/LEAF/LibreChat/packages/data-schemas/src/methods/todo.ts:64) |
| Skill name/description 解析 | [skills/parse.ts](D:/LIN_RD/LEAF/LibreChat/packages/api/src/skills/parse.ts:129) |

這些連結以當次共享工作樹為準；後續主線修改會使行號移動。未將四個 hash 的相同擴大為全部 source provenance 已解決。

## E. Tencent 本地安裝／實驗／檢索證據

```text
Root: D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory
HEAD: 8b86874a2daea49e3ff0fb53d699203146c5c77d
git status --short: ?? MemoryCore/leaf-lab.ts
MemoryCore/node_modules: exists
MemoryKnowledge/node_modules: absent
MemoryPanel/node_modules: absent
MemoryProxy/node_modules: absent
MemoryCore/package.json name: @tencentdb-agent-memory/memory-tencentdb-v2
MemoryCore/package.json version: 1.0.2-beta.1
```

這是讀取 package manifest，不是執行 package scripts，也沒有跑 postinstall。

- [歷史 REPORT.md](D:/LIN_RD/LEAF/Skill_Routing_Lab/REPORT.md:3) 說明隔離、離線、98 份來源與未接 RiverChat；[限制](D:/LIN_RD/LEAF/Skill_Routing_Lab/REPORT.md:30) 含跨語言零命中、索引截斷與正式接線未完成。
- [leaf-lab.ts](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/leaf-lab.ts:26) 使用 `new DatabaseSync(':memory:')`；141 行會寫 results，因此本輪未執行。
- 既有 `D:/LIN_RD/LEAF/Skill_Routing_Lab/results/baseline.json`：62,154 bytes；SHA256 `db18c0746090978b62feef6e29a7529297726d7d17815c67b3943f7bbc01204f`。只取 metadata/hash，不重新生成。
- [Skill FTS constant](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/core/skill/skill-store-ddl.ts:103)：`FTS_CONTENT_MAX=4000`。全文存入與全文可搜尋是不同事。
- [Skill SQLite search](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/core/store/sqlite/skill-store.ts:530)：topK 上限 50，hybrid/embedding 路徑仍返回 BM25。
- [Chat auto-recall](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/core/hooks/auto-recall.ts:459)：依能力選 keyword/embedding/hybrid；477 行是有效策略選擇，522 行捕捉失敗回空結果；733 行有 RRF merge。
- [Chat L1 candidates](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/core/tools/l1-candidate-recall.ts:70)：FTS 與 vector 路徑、strategy 與融合；這與 Skill store 分開。
- [本地 API 身分契約](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/v3-api-memorycore-doc.md:55)、[v3 router guard](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/gateway/v2-router.ts:607)、[兼容 helper](D:/LIN_RD/LEAF/Skill_Routing_Lab/TencentDB-Agent-Memory/MemoryCore/src/gateway/v2-schemas.ts:364)。文件與各入口必須一起核對，不能僅按字段名稱等同 LEAF 權限。

運行檢查：

1. 本地 `docker ps -a` 無可辨識的 Tencent 模組。
2. `Win32_Process` 只輸出 PID/ParentPID/Name，按上述 checkout path／MemoryCore/Knowledge/Proxy/Panel 關鍵字比對，未見服務程序；沒有輸出完整 command line。
3. 本地 TCP listening metadata：8420/8421/8096 無結果。這些埠來自本地 API 文件（Core 8420、Knowledge 8421、Proxy 8096）。不掃遠端服務、不用 credentials 試登入。
4. RiverChat bounded source search：`packages api client infrastructure/runtime`，關鍵字 `TencentDB|tencentdb-agent-memory|memory-core|x-tdai|MemoryKnowledge|MEMORY_CORE`，排除 patch/json/log/yaml/yml 與生成路徑，未見 matches。配置另以白名單 YAML/DB metadata 核對。排除的檔案與未掃位置不在否定範圍內。

所以結論為 **「已找到研究 checkout／依賴及歷史離線實驗；未找到正式接入／運行證據」**，不是「所有可能位置都已證明沒有安裝」。

## F. 官方資料來源與閱讀邊界

只讀官方網站／官方 repo。未下載、安裝或執行範例。日期皆為本輪檢索日期；online branch 可能變動，不能當作本地 commit 的一模一樣內容。

- [Tencent 官方 README](https://github.com/TencentCloud/TencentDB-Agent-Memory)：Technical Implementation／Access Control／Notes；引用分層與檢索構想，不引用自報 benchmark 當本案結果。
- [Tencent 官方 Core API](https://github.com/TencentCloud/TencentDB-Agent-Memory/blob/feat/server_team/MemoryCore/v3-api-memorycore-doc.md)：官方 README 的實際連結指向 `feat/server_team`，不是想當然的 main raw path；讀取 §1.4、L0–L3、Skill listing 等契約。
- [Letta v1 SDK Memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks)：常駐 context、character limit、read-only blocks。
- [Letta v1 SDK Archival](https://docs.letta.com/v1-sdk/memory/archival-memory)：on-demand archival 與 conversation search 區分；官方案例不是本輪獨立驗證案例。
- [Letta MemFS](https://docs.letta.com/concepts/memfs)：root 常駐、深層目錄按需、版本與 optional search；不是與 v1 SDK 文件合併推測出的單一部署。
- [Letta Memory & dreaming](https://docs.letta.com/configuration/memory)：提煉時機、背景 review 與檢視；舊 sleep-time URL 會轉到此頁，依實際頁面內容記錄。
- [LangGraph Memory overview](https://docs.langchain.com/oss/python/concepts/memory)：thread state、long-term namespace、hot/background path。
- [LangGraph Add/manage memory](https://docs.langchain.com/oss/python/langgraph/add-memory)：context trimming、summarization 與 message deletion 配對限制。
- [LangChain 官方 memory-template](https://github.com/langchain-ai/memory-template)：debounce 說明；頁面顯示 repository archived（Aug 21, 2026），所以只作歷史參考模式。
- [模板實際 graph.py](https://github.com/langchain-ai/memory-template/blob/main/src/chatbot/graph.py)：user namespace、limit=10、enqueue/after_seconds；不是生產隔離或 token-budget 完整範例。

網頁讀取中曾嘗試 main raw API 文件位置而失敗，後改由官方 README 點入實際 branch 連結，未把失敗讀取當文件證據。

## G. 本輪查詢命令類型與未執行項目

已執行：`rg --files`／限定 `rg -n`、`Get-Content` 讀 source、`Get-FileHash`、`Test-Path`、`git rev-parse HEAD`、Tencent checkout 的 `git status --short`、白名單 `docker inspect`、`docker ps -a`、只讀 `docker exec ... node`、`Get-CimInstance Win32_Process`、`Get-NetTCPConnection -State Listen`、官方 web open/find/click。

若某次推測路徑不存在或 Windows glob 無效，已用實際路徑重查；沒有由此宣稱功能不存在。未建立 raw credentials／日誌／完整配置的證據副本。

未執行：npm install/build/test、既有 leaf-lab harness、模型呼叫、embedding、API mutation、記憶／Notebook／To-Do 寫入、跨帳號實測、live 聊天、瀏覽器啟動、docker build/run/restart、任何資料遷移。

最終產物只是 proposal 與本證據文件；不構成 Memory 安裝／整合／資料搬遷的批准。
