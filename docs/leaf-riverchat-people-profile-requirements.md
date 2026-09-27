# River Chat × LEAF 整合與人員能力檔案需求

> **舊版合併草稿。** 本文件將產品需求與 River Chat 技術整合放在一起，現已拆分為兩份正式文件：
> [LEAF AI Assistant Product Requirements](D:/LIN_RD/LEAF/LibreChat/docs/leaf-ai-assistant-product-requirements.md) 與
> [River Chat × LEAF Technical Integration Architecture](D:/LIN_RD/LEAF/LibreChat/docs/riverchat-leaf-technical-integration-architecture.md)。
> 後續以兩份新文件為準，本檔僅保留作為拆分前的歷史草稿。

## 文件狀態

- 文件類型：需求與架構整理
- 目前狀態：提案，尚未進入程式實作
- 目標：在不改動 River Chat 核心登入與主要流程的前提下，讓 River Chat 成為 LEAF 的 AI 工作助理入口
- 重要原則：LEAF 是業務資料、身分、群組與權限的來源；River Chat 是對話、協調、報告與 AI 助理工作入口

本文所說的「人的檔案」包含個人記憶、技能、系統操作能力、工作行為、溝通協作能力與可驗證的工作紀錄。

---

## 1. 產品定位

LEAF AI Assistant 不是單純的聊天機器人，而是每位 LEAF 使用者的工作助理或工作秘書。

它需要根據使用者的：

- 身分與職位
- 當前 group 與 project
- 可使用的資料範圍
- 技能與資格
- 手上的 task 與 work order
- 個人工作習慣與偏好
- 歷史工作紀錄

主動協助完成工作，包括提醒、準備資料、產生表單與訊息草稿、安排工作、提出升級建議、整理報告，以及在使用者批准後提交動作。

核心模式是：

```text
AI 負責觀察、整理、提醒、準備與建議
人類負責執行、確認與批准重要動作
LEAF 系統負責正式資料、權限、提交與稽核
```

---

## 2. River Chat 與 LEAF 的分工

### 2.1 建議的邊界

```text
LEAF API / PMS / BPMS / HR / Attendance
                 │
                 ▼
       LEAF Assistant Control Plane
       ├─ LEAF 身分與登入
       ├─ group、role、access snapshot
       ├─ 人員能力與個人檔案
       ├─ task、work order 與工作記錄
       ├─ 離線同步與本地資料快取
       ├─ 人力供需與 KPI 計算
       └─ 審批、提交與 audit ledger
                 │
                 ▼
        River Chat Adapter / Plugin
                 │
                 ▼
       River Chat 使用者介面與 Agent
       ├─ 對話
       ├─ 個人化助理上下文
       ├─ 報告與摘要
       ├─ 提醒與工作建議
       ├─ skill / 人力查詢
       └─ 需要批准的操作
```

### 2.2 River Chat 負責的事情

- 提供聊天與工作助理介面。
- 根據目前使用者的 profile、角色與資料範圍提供個人化回覆。
- 顯示目前選定的 group 或 multi-group scope。
- 讀取經過 LEAF scope gateway 過濾後的資料。
- 協助產生每日摘要、會議資料、報表、email 或 WhatsApp 草稿。
- 提醒使用者即將到期、延遲、缺照片、缺表單或需要升級的工作。
- 將重要動作送回 LEAF 的 approval / execution boundary。

### 2.3 LEAF 負責的事情

- LEAF 登入與 session token 管理。
- 使用者與 River Chat 使用者的綁定。
- group、role、position、module access 與資料範圍。
- PMS / BPMS / work order / attendance 的正式資料。
- 人員能力、技能證據與歷史資料。
- 離線資料快取、同步、版本與衝突處理。
- 重要動作的批准、提交、重試與 audit。

River Chat 不應直接依賴 LEAF 內部資料庫模型，也不應自行重新實作 LEAF 的權限規則。

---

## 3. River Chat 現有能力的對應方式

| River Chat 能力 | 在 LEAF 架構中的用途 | 不應承擔的責任 |
|---|---|---|
| Agent | 角色型助理，例如 Technician、Manager、HQ | 不直接保存每位員工的完整業務檔案 |
| MCP / Agent Plugin | 連接 LEAF 的穩定能力介面 | 不讓模型自行決定 group 或繞過權限 |
| Memory | 保存個人偏好、溝通習慣、穩定個人事實 | 不取代技能、出勤與正式 KPI 資料庫 |
| Projects | 整理一個案場、會議或工作主題的對話 | 不取代 LEAF group 或正式工作流程 |
| Schedules | 每日摘要、會議前準備、固定提醒 | 不取代可靠的 PMS 事件與 SLA 任務引擎 |
| Subagents | 將報告、資料整理等工作交給專用 Agent | 不取代正式的跨 Agent 工作與 audit ledger |
| Organization / tenant | River Chat 的平台邊界 | 不直接等同 LEAF 的 group |

建議使用一個共用的 River Chat Agent 模板，再由外部 LEAF profile 動態注入使用者的角色、技能、偏好與工作 scope。不要為每一位員工建立一個永久的 River Chat Agent 記錄，否則後續人員異動、版本升級與資料同步會變得很難管理。

---

## 4. 登入、身分與 group scope

### 4.1 登入順序

LEAF 是主要身分來源，流程建議為：

1. 使用者先透過 LEAF 登入。
2. LEAF API 回傳 `id_user`、session token、使用者資料與角色資料。
3. LEAF Assistant Control Plane 驗證 session，建立或找出 River Chat 使用者綁定。
4. River Chat 取得自己的 session，不直接把 LEAF token 放到 URL、瀏覽器 localStorage 或模型上下文。
5. 每次進入助理時，讀取目前有效的 profile 與 scope snapshot。

建議的綁定資料：

```text
leaf_user_id
river_chat_user_id
assistant_profile_id
tenant_id
binding_status
created_at
updated_at
```

### 4.2 group 與 role 必須是時間有效的

不能只把 role 存在 user 身上，應該以以下關係為主：

```text
user + group + role + position + effective_from + effective_to
```

因為使用者可能：

- 被派往新的 project。
- 加入或離開某個社區。
- 同時管理多個 group。
- 在不同 group 有不同的工作範圍。
- 暫時代理另一位經理。
- 因合約結束而失去某個 group 的 access。

### 4.3 本地權限 snapshot

Demo 階段可以透過 LEAF API / MCP 取得資料，但正式結構需要支援本地 snapshot：

- 每日固定時間同步，例如每日 05:00。
- 保存 group、role、position、module、tool、資料範圍與版本。
- 保留前一版與變更時間。
- 連線中斷時可用最後一個有效 snapshot 讀取離線資料。
- 重要寫入、提交、核准與升級動作在沒有足夠新鮮權限時必須停止或等待線上確認。

這可以減少每次 MCP call 都遠端查詢 Access Right MCP 的負擔，但不能把 access snapshot 當成永久不變的權限。

---

## 5. 人員能力與工作檔案

這一層不是單純的 memory，也不是單純的 HR profile，而是一個可追溯的 People Capability Profile。

### 5.1 個人檔案的資料層

| 資料層 | 內容 | 主要用途 |
|---|---|---|
| 身分與工作背景 | 職位、部門、group、案場、語言、工作地點 | scope 與工作上下文 |
| 專業技能 | 冷氣、水塔、電工、泳池、設備維修 | 派工與培訓 |
| 軟體技能 | Excel、Word、PowerPoint、報表、資料分析 | 行政與總部工作 |
| 系統操作能力 | PMS、BPMS、門禁、工單、庫存、財務系統 | 工作安排與權限配合 |
| 證照與資格 | 駕照、急救、專業牌照、系統認證 | 硬性派工條件 |
| 管理能力 | 排程、主持會議、追蹤 KPI、升級問題 | 經理與主管助理 |
| 溝通協作能力 | 客戶、主管、同事、跨部門協調 | 人員配對與培訓 |
| 工作可靠度 | 出勤、準時、回報、完成、重工 | 工作風險與提醒 |
| 個人偏好 | 溝通方式、提醒習慣、學習偏好 | 個人化助理 |
| 經驗歷史 | 曾經處理的案場、工作類型與難度 | 相似工作推薦 |

### 5.2 技能分類

技能要使用公司的統一 skill catalog，不要全部靠自由文字輸入。

```text
維修技能
  ├─ 空調維修
  ├─ 水塔維修
  └─ 電氣維修

辦公技能
  ├─ Excel
  │   ├─ 基礎表格
  │   ├─ 樞紐分析
  │   └─ 進階公式
  ├─ Word
  └─ PowerPoint

系統技能
  ├─ PMS
  ├─ BPMS
  ├─ 門禁系統
  ├─ 工單系統
  └─ 庫存系統

協作技能
  ├─ 客戶協調
  ├─ 主管協調
  ├─ 同事協作
  ├─ 會議主持
  └─ 衝突處理
```

每項技能至少應有：

- `skill_id`
- 技能名稱與分類
- 能力等級
- 自評、主管評估或系統證據
- 最近使用時間
- 證照或驗證資料
- 有效期限
- 可工作的 group 或案場範圍
- 建立與更新來源
- 是否由本人確認

### 5.3 能力等級

初期可以使用簡單的五級制：

```text
0 = 未知或未驗證
1 = 了解，需全程協助
2 = 可在指導下完成
3 = 可獨立完成
4 = 熟練，可處理複雜情境
5 = 專家，可訓練或審核他人
```

能力等級不能只由 AI 猜測。應標記來源，例如：

- 本人自評
- 主管確認
- 證照
- 通過測驗
- 完成過的 work order
- 客戶回饋
- 同事或跨部門回饋
- 系統操作紀錄

---

## 6. 溝通、協調與人際工作能力

這些能力很重要，但比「會不會修冷氣」更主觀，因此必須以可觀察的工作行為描述。

### 6.1 建議能力項目

- 與主管說明進度與異常。
- 與客戶確認需求、時間與處理方案。
- 與同事分工及交接。
- 跨部門協調資源。
- 主持會議並整理結論。
- 書面報告與 email 表達。
- 處理衝突與客戶抱怨。
- 遇到延誤時主動回報。
- 判斷何時需要 escalation。
- 將複雜技術問題說明給非技術人員。

### 6.2 不建議存成單一的「個性分數」

應該記錄：

- 能力名稱
- 發生情境
- 觀察到的行為
- 相關工作結果
- 資料來源
- 樣本數量
- 最近觀察時間
- 信心程度
- 是否經本人查看或更正

例如，不寫「人際關係差」，而是寫：

> 過去三個月有 4 次客戶交接紀錄，其中 3 次未在約定時間前完成回報；資料來源為 work order 時間戳與主管確認。建議提供交接提醒與模板。

這樣 AI 才能提出改善建議，而不是貼一個可能不公平的標籤。

### 6.3 個人關係資料的邊界

可以保留工作協作資料，例如：

- 誰曾經和誰共同完成某一類工作。
- 哪些人適合一起處理某類案場。
- 哪些交接需要更早提醒。

不應在沒有明確業務需要或同意的情況下，從私人訊息、聊天內容或非工作行為推斷私人關係、性格或忠誠度。

---

## 7. 工作紀錄與人力分析

### 7.1 Work demand：案場需要什麼人

每個 task / work order 應逐步增加以下欄位：

- 所需技能
- 最低技能等級
- 是否需要證照
- 是否需要特定系統權限
- 預估工時
- 發生頻率
- SLA 與截止時間
- 是否需要多人協作
- 是否屬於高風險或高優先工作

### 7.2 Workforce supply：公司現在有什麼人

從人員 profile、group assignment、schedule、出勤與工作紀錄計算：

- 有效人數
- 可用工時
- 各技能的人數與等級
- 各技能的最近使用時間
- 有效證照數量
- 可跨 group 支援的人數
- 某技能是否只有一個人會
- 人員目前的工作量與排程

### 7.3 重要報表

總部或管理層可以查詢：

- 案場技能需求排行。
- 公司技能短缺排行。
- 各區域人力供需。
- 哪些維修技能需要培訓。
- 哪些技能需要招聘。
- 哪些員工適合支援特定案場。
- 哪些技能存在單點依賴。
- 哪些工作類型正在增加。
- 哪些人員長期超載或低於可用量。
- 技能與實際工作結果的關係。

### 7.4 人員配對規則

推薦人員時先做硬性過濾：

```text
有效 group access
有效 role / position
必要證照有效
技能達到最低等級
時間可用
工作地點可到達
```

再做排序：

```text
相似工作經驗
技能等級與證據強度
最近使用過該技能
目前工作量
交接與協作適合度
可靠度與歷史完成情況
個人工作偏好
```

AI 必須回覆推薦原因與證據，不能只說「AI 認為他最適合」。

---

## 8. 不同角色的 AI 助理

### 8.1 維修人員助理

- 整理未來 7 至 15 天的 task 與 work order。
- 根據優先級、SLA、地點與技能提醒工作。
- 提醒拍照、填表、量測與交接。
- 預先準備客戶通知、email、表單與回報草稿。
- 發現延遲時先提醒，再依規則建議 escalation。
- 在使用者批准後回傳 BPMS / PMS。

### 8.2 經理助理

- 每日查詢工作進度與人員狀態。
- 準備每日工作報告。
- 追蹤延遲、缺勤、未回報與 KPI。
- 準備下次會議資料與未完成事項。
- 對技師助理提出結構化工作指示。
- 追蹤指示是否被接受、執行或需要升級。

### 8.3 總部助理

- 查看跨 group 的摘要與人力供需。
- 找出技能短缺與招聘需求。
- 分析案場工作類型與趨勢。
- 準備月報、管理報告與會議簡報資料。
- 比較區域、案場與團隊的 KPI。
- 產生培訓、調度與人力配置建議。

### 8.4 固定時間工作

例如：

- 05:00：更新 profile、group、role 與 access snapshot。
- 06:00：整理當日 task ranking。
- 工作前：提醒需要的技能、工具、照片與安全事項。
- 16:45：準備當日工作摘要。
- 17:10：向經理與相關人員發送摘要。
- 會議前 7 天：建立資料準備清單。
- 會議前 1 天：提醒未完成資料與待確認項目。

這些固定工作可先使用 River Chat Schedule；需要可靠事件、SLA、離線 queue 與跨使用者協作的工作，仍應由 LEAF Control Plane 管理。

---

## 9. 雲端、local 與 offline

### 9.1 正式資料來源

雲端 LEAF Profile / Workforce Service 是正式來源，負責跨手機、跨裝置與重新安裝後恢復：

- 個人 profile
- 個人偏好
- 技能與證據
- group / role history
- 工作摘要
- 同步版本

### 9.2 本地資料

裝置或 local LLM 可以保存加密的：

- 最近 profile snapshot
- 當前有效的 access snapshot
- 未來 7 至 15 天的工作
- 需要提醒的事件
- 尚未上傳的照片、表單與草稿
- 個人偏好快取

### 9.3 離線限制

離線時可以：

- 查詢已同步資料。
- 進行工作排序與提醒。
- 產生表單、報告與訊息草稿。
- 記錄工作結果與待同步動作。

離線時不應直接完成：

- 變更正式權限。
- 核准高風險動作。
- 代表公司完成不可逆提交。
- 在權限過期或 scope 不明時讀取新資料。

恢復連線後要使用 outbox、版本號與 audit record 進行同步，不能直接以最後寫入者覆蓋另一端資料。

---

## 10. 建議的邏輯能力介面

以下只是能力分類，不是現在就決定的 MCP API：

### 身分與 scope

- 取得目前使用者 profile。
- 取得可選的 group。
- 取得目前 scope snapshot。
- 切換單一 group 或 multi-group scope。

### 人員與技能

- 取得自己的技能與證據。
- 更新個人偏好或提交技能確認。
- 依技能、等級、group、可用時間搜尋人員。
- 取得某個案場的技能供給。
- 取得公司或區域的技能缺口。

### 工作與分析

- 取得目前 task / work order。
- 取得某個時間範圍的工作需求。
- 取得個人、團隊、案場與總部摘要。
- 取得 KPI 原始事實與計算來源。
- 產生培訓、調度或招聘建議。

### 動作與批准

- 儲存草稿。
- 建立提醒或 escalation 建議。
- 提交需要批准的 action。
- 查詢 action 狀態與 audit record。

所有能力都應由 adapter 加上 user、tenant、group、role、scope、資料新鮮度與 audit context，不能由模型自行填寫一個 `group_id` 就直接呼叫。

---

## 11. River Chat 升級策略

為了避免 River Chat 未來升級時被 LEAF 客製程式卡住：

1. LEAF 整合邏輯放在外部 adapter / plugin / control plane。
2. River Chat 核心只保留必要的標準擴充點。
3. 所有 LEAF 能力使用版本化的穩定 contract。
4. 不直接依賴 River Chat 內部 Mongo model 或 LEAF 內部資料庫 model。
5. River Chat 的 Agent、Memory、Project、Schedule 只作為使用者體驗層。
6. 新版 River Chat 升級時，先驗證 adapter contract，再驗證 UI、登入、scope 與 restored session。
7. 若需要 group dropdown，優先做成外部 LEAF context layer 或小型隔離 UI，不把 LEAF group 規則散落到 River Chat 各個元件。

目前 River Chat 相關擴充位置包括 plugin MCP 初始化、Agent 能力、Memory、Project、Schedule 與 data-provider，但這些位置不應被改造成 LEAF 的完整業務資料層。

---

## 12. 資料治理與風險邊界

以下資料必須區分：

| 資料類型 | 例子 | 使用方式 |
|---|---|---|
| 原始事實 | 出勤時間、工單完成時間、證照 | 可追溯、可稽核 |
| 計算指標 | 準時率、平均完成時間、缺口數 | 顯示公式與時間範圍 |
| 人工評估 | 主管對協調能力的評估 | 顯示評估者與日期 |
| AI 推估 | 可能適合某類工作 | 只能作建議，附信心與依據 |
| 個人偏好 | 喜歡的提醒方式、溝通語氣 | 個人化用途，需可修改 |

特別是薪資、升遷、招聘、淘汰或工作機會分配，不應由隱藏的「性格分數」或 AI 推估直接決定。這些資料可以提供分析與建議，但必須保留人工審查、資料更正與決策理由。

---

## 13. LEAF 人才庫、職涯流動與專業技能市場

當公司累積大量案場與人員資料後，系統不只是「知道每個人會什麼」，還要形成一個可以支援派工、徵才、培訓與人力規劃的人才庫。

例如：

- 一千個案場需要多少空調、電梯、門禁與水塔維修能力。
- 五千位維修人員中，誰具備特定專業技能。
- 哪些人適合升任 Senior Technician、Supervisor 或 Manager。
- 哪些人可以跨區域支援或接短期、兼職工作。
- 哪些人適合某一種案場，而不是只看職稱。
- 公司缺的是人數，還是某一個特殊技能。
- 某一類技能是否可以建立培訓路徑或外部招聘條件。

### 13.1 三個方向

#### A. 人才搜尋與徵才

系統根據實際案場需求產生人才條件：

- 必要技能與最低等級。
- 必要證照或系統操作資格。
- 工作地點與可接受的交通範圍。
- 需要全職、兼職、臨時或外包人員。
- 需要立即支援或可以培訓後上線。
- 需要的溝通、客戶協調或管理能力。

最後可以形成較準確的 recruitment profile，而不是只寫一個籠統的「招聘維修人員」。

#### B. 人員與工作的配對

人員搜尋可以是雙向的：

```text
案場 → 找適合的人
人員 → 找適合的工作
```

對案場來說，系統回覆：

> 這個案場目前最缺空調與門禁維修能力，建議安排兩位具備有效證照、可在本週支援的人員。

對人員來說，系統回覆：

> 你目前具備空調維修與門禁系統能力，附近有三個短期 work order 符合你的技能與可用時間。

推薦結果必須說明理由、資料來源與限制，不能只提供一個黑箱排名。

#### C. 內部升遷、培訓與職涯發展

系統可以比較目前能力與下一個職位需要的能力：

```text
目前能力
    ↓
目標職位能力要求
    ↓
能力缺口
    ↓
培訓、師徒、實務任務與證照
    ↓
重新驗證
```

例如某位技師已經具備：

- 空調維修能力。
- 高完成率。
- 能獨立處理客戶問題。
- 能協助新員工。

但還缺少排程、報告與團隊協調能力，系統可以建議他的下一步是 Senior Technician 或 Supervisor 培訓，而不是直接用一個人格分數決定升遷。

### 13.2 兼職與支援人才池

人才庫可以額外保存人員的工作可用性：

- 可支援的日期與時間。
- 可接受的地理範圍。
- 可接的工作類型。
- 是否接受臨時、夜間或緊急工作。
- 最低工作時數或工作條件。
- 目前是否已被其他 group 排程。
- 相關證照與保險狀態。
- 是否願意接收新的工作邀請。

這些資料必須由本人設定、定期確認或明確授權，不能因為系統看見他過去做過某種工作，就自動把他列為可用人力。

### 13.3 專業技能與價格資料

電梯維修、空調維修、門禁系統維護等特殊技能，可能有不同的市場價格。這類資料應建立有效日期與來源，而不是寫死一個永久價格。

至少要分開保存：

| 價格類型 | 用途 |
|---|---|
| 客戶收費價 | 報價、合約與服務收入 |
| 公司內部成本 | 人力與作業成本分析 |
| 外部市場行情 | 招聘、外包與供應商比較 |
| 兼職或承攬參考價 | 支援人才邀請與預算 |
| 員工薪資 | HR 與薪資流程，不能由一般助理任意讀取 |

價格資料還要根據以下條件區分：

- 技能等級。
- 工作難度。
- 地區。
- 緊急或非緊急。
- 一般時段、夜間或假日。
- 是否需要特殊工具或證照。
- 是否包含材料、交通與保固。
- 服務供應商或資料來源。
- 生效與失效日期。

價格或市場行情可以協助報價、採購、人力規劃與招聘，但不能直接等同於某位員工的價值，也不能直接用來決定薪資或淘汰人員。

### 13.4 建議增加的資料集合

- `talent_pool_membership`：人員是否加入某個內部、兼職或外部人才池。
- `person_availability`：可用日期、時間、地區與工作條件。
- `person_work_preference`：願意或不願意接的工作類型。
- `career_path`：職位、能力要求與培訓路徑。
- `recruiting_demand`：根據案場需求產生的招聘條件。
- `skill_rate_card`：公司內部或客戶服務價格。
- `skill_market_rate`：外部市場行情與來源。
- `assignment_recommendation`：人員與工作配對建議及理由。
- `assignment_history`：實際接受、拒絕、完成與取消的歷史。
- `talent_pool_consent`：人員是否同意被搜尋、聯絡或提供給其他 group。

### 13.5 一千個案場、五千位人員的規模要求

這個規模不能每次聊天都重新掃描所有 task 與人員資料。應採用：

- 標準化的 skill catalog。
- 預先計算每日或每週的人力供需快照。
- 依技能、地區、證照、可用性建立查詢索引。
- 將原始工作事件與彙總報表分開。
- 對每個推薦結果保存計算時間與依據。
- 依 tenant、region、group 與 role 做資料隔離。
- 只把目前使用者有權看的結果交給 River Chat。

River Chat 的工作是理解問題與呈現結果；大規模搜尋、配對、統計與價格計算應由 LEAF Workforce Service 或分析層完成。

### 13.6 對 River Chat 的新增助理能力

未來可以提供下列邏輯能力：

- 查詢某一類技能的人才。
- 查詢某個案場需要的人才。
- 查詢某位人員適合的工作。
- 產生招聘條件草稿。
- 找出公司技能缺口。
- 產生培訓與升遷建議。
- 查詢專業技能的有效價格資料。
- 建立兼職或臨時支援邀請草稿。
- 產生人力配置報告。

涉及正式聘用、薪資、派任、升遷與對外邀請的動作，仍要保留人工批准與完整 audit。

---

## 14. 建議實作階段

### Phase 1：個人與技能基礎

- LEAF 登入與 River Chat user binding。
- 單一 group scope。
- `skill_catalog` 與 `person_skill`。
- 本人自評與主管確認。
- River Chat 顯示個人 profile 與工作上下文。
- 只做讀取、摘要與草稿。

### Phase 2：工作證據與助理化

- task / work order 與技能需求標記。
- 出勤、完成、延遲、回報等原始事實。
- 個人工作摘要與提醒。
- 主管每日報告。
- 技能證據與能力等級更新。
- 每日 profile / access snapshot。

### Phase 3：跨 group 與人力分析

- multi-group scope。
- 案場技能需求統計。
- 技能供需與缺口報告。
- 人員配對與調度建議。
- 培訓與招聘需求分析。
- HQ 跨區域管理報告。

### Phase 4：離線與受控執行

- local encrypted cache。
- offline task queue 與 outbox。
- local LLM context。
- reconnect sync 與 conflict resolution。
- approval、submit、escalate 與完整 audit。

---

## 15. 目前需要確認的決策

1. LEAF Profile / Workforce Service 是否由現有 LeafWeb、LEAF Chatbot，或另建一個 control plane 負責。
2. 技能 catalog 的第一版由誰維護：HR、總部、各區域主管或系統管理員。
3. 能力等級是否統一使用 0 至 5 級。
4. 哪些技能需要證照或到期日。
5. 出勤、準時與工作表現的計算公式。
6. 哪些資料本人可以查看、修改或申訴。
7. 哪些資料只能給直屬主管、Area Manager 或總部查看。
8. 多 group 查詢的最大範圍與 HQ 例外規則。
9. 離線 snapshot 的有效期限。
10. 哪些操作必須線上且經人工批准。
11. 人力分析是否需要匿名化或只顯示群組統計。
12. 何時允許把分析結果用於培訓、招聘、調薪或升遷流程。
13. 是否建立內部兼職、臨時支援或外部人才池。
14. 人員是否可以自行選擇是否加入人才池與接受工作邀請。
15. 專業技能的客戶收費價、公司成本、外部行情與員工薪資由哪些系統管理。
16. 技能市場價格的資料來源、更新頻率與審核人員。
17. 哪些職位需要建立正式的 career path 與能力門檻。

---

## 16. 已知事實與尚未驗證項目

### 已知或已在本地文件看到的方向

- LEAF Login API 使用 `session_token`，不是標準 OIDC/OAuth 流程。
- LEAF MCP 文件描述了 Leaf Module、SOP 與 Access Right MCP。
- Access Right MCP 文件描述了 `get_user_access` 與 `check_module_access` 等能力。
- 本地 Chatbot 程式已有 user、group、module access 的概念。
- River Chat 已有 Agent、MCP、Memory、Project、Schedule 與 plugin 擴充面。
- River Chat 的 native Memory 可以作為個人穩定偏好與事實的初期載體，但不足以承擔完整的人員能力與人力分析資料。

### 尚未確認

- 正式部署中的 Access Right MCP 完整 request / response schema。
- LEAF 端是否已有完整技能 catalog、證據與人力需求資料。
- PMS / BPMS 是否已有事件推播或只能定時拉取。
- River Chat 目前版本是否已有可直接放置 LEAF group selector 的穩定 UI extension point。
- 離線時哪些資料可以合法保存於裝置，以及保存多久。

這些項目在進入 API contract 或程式實作前，需要分別以目前部署、資料庫 schema、API response 與登入流程驗證，不能只根據文件名稱或模型推測。

---

## 結論

最小變動、可長期升級的方向是：

```text
LEAF = 身分、業務資料、能力資料、權限、同步與正式執行
River Chat = 對話、個人化助理、報告、提醒與工作協調
Adapter / Plugin = 兩者之間的版本化邊界
Local cache / Local LLM = 離線工作能力
Human approval = 重要決策與正式提交的控制點
```

人員檔案則要從單純的「個人記憶」升級成可追溯的「人員能力與工作協作檔案」，同時保存技能、系統能力、溝通能力、工作行為、證據、時間與資料來源。如此未來才能支援個人助理、派工、案場管理、技能培訓、招聘規劃與總部人力分析，而不需要把這些業務邏輯硬塞進 River Chat 核心。
