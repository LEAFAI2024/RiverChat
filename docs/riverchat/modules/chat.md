# M01 AI Chat

複查：2026-10-17（Asia/Singapore），當前工作區原始碼；未調用模型或讀取私人對話。流程見 [W19–W24](../workflows/chat-access-runtime.md)。

| 子模組             | 頁面與功能                                              | 實作／接線                                                  | 驗收                                   |
| ------------------ | ------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------- |
| S01 對話/串流      | /c/new及/c/:conversationId；輸入、消息、回答、停止/重接 | ChatRoute/ChatForm、Agent request與SSE生命週期已實作        | 實際模型、長回答、重接與停止待驗收     |
| S02 模型/Agent     | 模型/endpoint選擇、Agent選擇與市場入口                  | config/模型權限與initialize路徑；非每個endpoint均有LEAF能力 | 待核對運行配置                         |
| S03 檔案與工具批准 | 附件、工具結果、ToolApproval、等待/恢復                 | API/files與Agent工具裝配、resume處理存在                    | 上傳限制、來源、拒絕及恢復待驗收       |
| S04 歷史/搜尋      | 對話清單、/search、歷史消息                             | /api/convos、/api/messages、/api/search掛載                 | 搜尋服務配置/資料完整性待驗收          |
| S05 對話控制       | generation protocol、狀態、steer/恢復、取消             | agents router/controller與GenerationJobManager接線          | 並發、失權、錯誤與terminal持久化待驗收 |
| S06 Group Chat     | 在目前單一Project建立human-only聊天室，之後可邀請成員   | Social room API、Project invitee目錄及成員面板已接線       | 來源不完整時拒絕顯示或邀請，待可見驗收 |

## AI互動與邊界

用戶輸入由當前endpoint處理；主Agent初始化模型、Skill/Memory及獲授權工具。LEAF原生聊天另外捕獲會話/Group與資源權。工具可見不代表執行成功；工具批准與每次業務授權分開，回答文字不能替代外部動作收據。

ChatRoute和ChatView組合輸入、消息、工具和側欄。原生Agent、OpenAI、Assistants及遠端相容API有不同路由；遠端接口存在不代表可重用原生LEAF生成scope。已保存、臨時、正在生成與等待批准的對話生命週期不同，不把畫面上的部分回答當成已持久化完成。

Group Chat只在聊天區已開啟單一Project時建立；房間不加入AI回覆。可邀請名單定義為目前tenant內已有RiverChat帳號、具可信LEAF身份綁定，且即時擁有該Project的`MODULE__PMS read`權限者。未註冊、無法確認tenant身份或沒有目前Project權限的PMS人員不是可邀請帳號，不能依姓名或不完整PMS角色清單推測；只有LEAF身份但尚未註冊RiverChat帳號的人也會排除。租戶帳號或身份來源若回報部分覆蓋，或已註冊候選的身份、資料、權限無法核驗，invitee API回`CONTACTS_DIRECTORY_INCOMPLETE`且不帶部分名單；介面提示管理者修復租戶身份、帳號資料或Project權限後重試。分頁只代表逐頁顯示，不代表完整PMS人口名冊。

## 檔案

- [routes](../../../client/src/routes/index.tsx)、[ChatRoute](../../../client/src/routes/ChatRoute.tsx)、[ChatView](../../../client/src/components/Chat/ChatView.tsx)、[ChatForm](../../../client/src/components/Chat/Input/ChatForm.tsx)：入口與頁面。
- [agents router](../../../api/server/routes/agents/index.js)、[request](../../../api/server/controllers/agents/request.js)、[resume](../../../api/server/controllers/agents/resume.js)：原生請求、協議、恢復與狀態。
- [initialize](../../../packages/api/src/agents/initialize.ts)：模型與工具上下文。
- [SSE](../../../client/src/data-provider/SSE)、[ToolApproval](../../../client/src/components/Chat/Messages/Content/ToolApproval.tsx)：串流與人工交互。
- [server index](../../../api/server/index.js)：messages/convos/search/files/agents入口與ready gate。

現況：UI/API/Agent處理已實作；模型憑證、搜尋與工具運行配置未查。待驗收登入隔離、附件、原生/遠端差異、批准拒絕/恢復、串流重接與終止。本輪未測試或發送聊天。
