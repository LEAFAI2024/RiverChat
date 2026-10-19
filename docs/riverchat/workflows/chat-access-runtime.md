# AI Chat、組織、Access、Voice、管理與Runtime Workflow

複查：2026-10-17。此為程式流程說明，全部實際部署操作待驗收。模組：[Chat](../modules/chat.md)、[組織](../modules/organization.md)、[Access](../modules/access.md)、[Voice](../modules/voice.md)、[管理](../modules/administration.md)、[Runtime](../modules/runtime.md)。

## W19 原生聊天與工具

登入/選模型或Agent→輸入/附件→提交與readiness/身份檢查→首次LEAF對話scope綁定或讀既有綁定→初始化模型/指令/工具→串流回答。需要工具時檢查權限及批准，等待/拒絕/恢復是不同狀態；工具結果回模型再形成回答。停止或斷線須經generation control/恢復處理，不把UI停止等同上游全部副作用取消。

```mermaid
flowchart LR
 A[輸入與附件] --> B[身份 / 模型 / Group / readiness]
 B --> C[Agent初始化]
 C --> D[模型與工具]
 D --> E{需要人工批准}
 E -->|是| F[等待 / 拒絕 / 恢復]
 E -->|否| G[獲授權調用]
 F -->|批准後再驗權| G
 F -->|拒絕| J[拒絕結果，不執行]
 G --> H[結果與SSE回答]
 H --> I[持久化或明確終止狀態]
```

圖中拒絕不得執行被拒操作；失權/來源錯誤保留失敗。遠端相容API另走其auth與LEAF支援檢查，不能默認共享原生能力。

## W20 對話組織

用戶開Projects→建立/選Project→分配本人聊天→保存metadata並更新列表。這不改Group或Task關係。提示詞以自身資源權建立/選版本/加入聊天；書籤導航不擴權。分享由用戶選擇範圍→server授權→建立/更新分享記錄→讀取連結；撤銷後必須實測不再暴露，不能只檢查按鈕狀態。

## W21 登入與Group生命週期

登入→正式身份與成員/權限讀取→綁native user/session→取context→用戶明確選Group→新對話首次綁定→工具逐次按資源授權。歷史聊天固定room不跟最後偏好改寫。

刷新：普通app/前景/重連刷新可合併；高風險獨立requestId和線上回應→校驗版本/身份→再允許對應操作。來源撤銷/到期清理授權；網路故障只保留有期限的舊cache，不能創造寫入允許。登出/換帳號→leaf:lock→key/query失效→服務session結束；本機保留密文不等於保留可用權限。

## W22 Natural Voice

用戶明確Start→必要時bootstrap本人原生對話→驗證單一READY Group、模型/Agent及開關→admission→join grant→Room連接/ready→麥克風→文字提交原生聊天→對應回答送播放。End/失權/切換上下文→停止/取消→dispose媒體→Engine close→admission記錄/reconcile。

```mermaid
stateDiagram-v2
 [*] --> Off
 Off --> Starting: Start與准入
 Starting --> Ready: join與Room ready
 Ready --> Speaking: 語音回合
 Speaking --> Ready: 回合完成
 Starting --> Closing: 取消或錯誤
 Ready --> Closing: End或失權
 Speaking --> Closing: End或失權
 Closing --> Closed: 媒體與server關閉確認
 Closing --> Failed: 收尾失敗待處理
```

不能因End被點擊就宣稱麥克風/房間已釋放；不能把語音准入當工具寫入批准。本輪未啟動麥克風或Engine。

## W23 管理後台

後台登入/交換→API JWT與ACCESS_ADMIN→操作專屬READ/MANAGE capability→handler驗證tenant/資源→保存設定/角色或拒絕→按功能刷新/稽核。角色變更要核對下次request效果；使用者刪除route未掛載，不列正常可用流程。

關閉Voice可能需要收尾既有session；公司號碼交接需指派/identity/資料隔離，不從管理列表的按鈕推斷完整遷移完成。AI聊天不直接取得後台管理權。

## W24 Runtime發布、啟停與驗收

文件所述流程：確認唯一正式checkout及配對構建→驗證私有配置/映像/既有儲存→人工呼叫正式launcher→依賴health→API ready→web/admin到同API→逐功能驗收。失敗按launcher明確錯誤/rollback證據處理，不盲目再啟一套writer。合作Stop須等待worker/receivers與DB依賴收尾。

備份→驗證清單/hash/來源範圍→隔離還原→讀取/功能核對，才可宣稱恢復驗收。建立備份檔或CLI help不是還原證據。CheckOnly、build、啟停和備份本輪均未執行。

## 驗收清單

- W19：模型配置、附件、批准拒絕/恢復、SSE重連、並發及terminal持久化。
- W20：本人資料、Project刪除/保留、提示詞版本、書籤與分享撤銷。
- W21：成員/Group更改、綁定不可變、失權/離線、切帳號/多tab/高風險刷新。
- W22：真實音訊、准入拒絕、切Group、取消/End、媒體/Engine清理。
- W23：後台與API版本、能力拒絕、tenant隔離、角色刷新與稽核。
- W24：同版本映像/儲存、冷啟動、關閉/回復、備份及隔離還原。

以上需對應具體部署版本取得證據；本輪沒有執行測試、外部調用或服務變更。
