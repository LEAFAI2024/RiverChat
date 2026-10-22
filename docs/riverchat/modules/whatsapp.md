# M08 WhatsApp

复查：2026-10-17（Asia/Singapore），当前共享源码。未验证服务开关、provider 会话、真实消息、媒体或发送；所有实际部署验收待执行。见 [Contact List](contacts.md)、[Workflow](../workflows/contacts-whatsapp.md)。

## Sub Module 与页面

| ID | 功能／呈现 | 实现／接通现况 | 验收 |
|---|---|---|---|
| M08-S01 账号/连接 | `/whatsapp`；账号、连接状态、配对、connect/disconnect、接收偏好 | runtime、连接 registry/process/API 已接线；受 `LEAF_WHATSAPP_CONNECTIONS_ENABLED`、provider executable/hash/store 配置约束 | 待验收 |
| M08-S02 聊天/消息 | 账号聊天列表、消息时间线、单条定位、分页、阅读位置、聊天偏好 | 已实现；账号或公司 line 数据分支 | 待验收 |
| M08-S03 搜索 | 聊天身份搜索；单聊天消息关键词与时间查询、结果定位 | 已实现；聊天名搜索与消息正文搜索分开，cursor 控制覆盖 | 待验收；2026-10-17 工作树快照含并行未提交修改 |
| M08-S04 群组 | 群名、成员/来源信息、mentions、消息回复 | 已实现展示/发送结构；不代表管理手机群成员或自动授权群消息 | 待验收 |
| M08-S05 媒体/上传 | 图片/相册、视频、音频、文件、原始媒体获取；附件上传和语音输入组件 | 有组件、media/upload API、类型/原始数据验证路径；编码器需独立配置 | 待验收；不保证历史媒体在 provider 仍可下载 |
| M08-S06 手动发送/转发 | 输入框、回复、附件、Forward 预览、发送状态及未知结果检查 | send provider、ledger、clientRequestId 与 dispatch fence 已实现 | 待验收；未知结果不可盲重试 |
| M08-S07 摘要/转文字 | DailySummary、摘要设置、Transcribe、账号 AI 偏好 | 摘要 store/model/worker 与用户触发转文字授权已接线 | provider、计费、同意与定时实际执行待验收 |
| M08-S08 Agent 存取边界 | 内置 LEAF Agent 不查询 WhatsApp 账号、聊天或消息 | 旧查询工具实现已从 Agent 注册链移除；旧请求中残留的同类工具会被排除 | 候选源码状态已核对；运行中版本仍须以实际 API/Agent 工具清单确认 |
| M08-S09 approved reply | 审批记录、按账号/聊天绑定的 assistant 来源与发送引用 | API、来源验证、send ledger 已实现 | 独立 UI 完整入口和端到端发送待核对；不等于自动回复 |
| M08-S10 公司号码资料 | line/identity generation、指派可读、捕获 source scan、交接后独立保留 | runtime 已接公司 line-data store；角色/开关/指派/verified identity 各自限制 | 迁移、无指派接收/分析/备份闭合均待验收 |

页面由 Workspace、Chats、Conversation、Settings/Status 构成，另有 Navigation、GroupInfo、ReadPosition、MessageSearch、Media、PhotoAlbum、Record 等组件。小屏切换与布局须实际复验；当前说明来自源码，未生成截图。

## Agent 与 WhatsApp 的存取边界

在候选源码 `ec4bf5fd839899aaba85f51c24774b0861476a70` 中，内置 LEAF Agent 不注册查询 WhatsApp 账号、聊天、联系人或消息的工具；初始化流程也会排除旧请求中残留的 WhatsApp 查询工具。Agent 因此不能绕过页面直接读取这些内容。这个判断只对应当前候选源码，不证明运行中的 RiverChat API 已整合该提交。

用户仍可在已认证的 `/whatsapp` 页面读取有权访问的账号、联系人和聊天，并通过页面调用受认证及发送权限保护的 API 手动发送或转发。API 的存在不代表 Agent 可调用，也不代表发送已经通过当前部署验收。联系人页面只负责用户查看捕获联系人及导航到准确聊天，不开放 Agent 消息读取。

每日摘要与转录是单独流程，不是 Agent 任意读取工具：摘要设置由账号持有人启用，worker 按排程生成，范围只包含用户明确纳入的聊天；页面另可针对指定日期查看或请求摘要。音讯转录要由用户在某一条音讯上主动点击，页面只为该音讯取回媒体并请求转录。两者分别受账号权限、同意、来源/模型或转录服务配置约束。

## approved reply 与发送边界

`POST /accounts/:accountId/approved-replies` 注册审批，GET 同路径或 `/approved-replies?conversationId=...` 查询。approvalSource 从 MongoDB 验证同 tenant/用户/对话的已完成、非临时、非错误 assistant message 存在；存在性不等于批准任何接收者/文本。实际约束仍看 registerApproval 与 send 的 schema/ledger。

手动发送、转发、approved reply 是有状态操作；发送键与绑定内容校验、dispatching/uncertain 状态和结果回查避免盲重试。sent 只按 provider/ledger 响应记录，不扩大解释为对方已阅读。配对、阅读、草稿生成均不构成发送授权。

## 接收、公司资料与后台

连接模式需上传类型识别器、provider executable及hash、store root、receiver数量等配置；缺配置明确失败。公司 capture 解析 active、已验证 provider identity，按 tenant/line/generation 开启 source scan、captureBatch、finishScan，保留资料独立于员工账号。非公司 owned binding 仍为个人路径；迁移写入 fence 避免旧来源被误写。

摘要 worker 每分钟检查 due 账号，持久化本地日期，逐次追赶；生成取决于同意、来源与模型。它不代表已向总部发送报告，也不能把该 worker 的存在当成公司连续分析全过程已验收。停机路径等待 worker.stop、connections.shutdown 并关闭 source readers；本轮未触发或测试。

## API 与文件

API 统一前缀 `/api/auth/leaf/whatsapp`。包含 accounts/contacts/chats/messages/group/preferences/settings/sync；connections/connect/disconnect；uploads；media；send/sends/forward-preview；summaries/summary-settings 与 approved-replies。HTTP feature gate 按 READ/CREATE/UPDATE 等动作检查，账号所有权/公司指派另行验证。

| 文件 | 职责 |
|---|---|
| [Workspace.tsx](../../../client/src/components/Leaf/WhatsApp/Workspace.tsx)、[Conversation.tsx](../../../client/src/components/Leaf/WhatsApp/Conversation.tsx)、[MessageSearch.tsx](../../../client/src/components/Leaf/WhatsApp/MessageSearch.tsx)、[Forward.tsx](../../../client/src/components/Leaf/WhatsApp/Forward.tsx) | 页面、输入/回复/发送、搜索、转发 |
| [WhatsApp UI目录](../../../client/src/components/Leaf/WhatsApp)、[前端请求目录](../../../client/src/data-provider/Leaf) | 各子模块与 whatsapp*.ts hooks |
| [runtime.ts](../../../packages/api/src/leaf/whatsapp/runtime.ts)、[http.ts](../../../packages/api/src/leaf/whatsapp/http.ts)、[connection.ts](../../../packages/api/src/leaf/whatsapp/connection.ts) | 装配、读接口、账号/公司分支与连接 |
| [capture.ts](../../../packages/api/src/leaf/whatsapp/capture.ts)、[source.ts](../../../packages/api/src/leaf/whatsapp/source.ts)、[line-data.ts](../../../packages/api/src/leaf/whatsapp-company-lines/line-data.ts) | 来源捕获与公司资料 |
| [initialize.ts](../../../packages/api/src/agents/initialize.ts) | Agent 初始化时排除旧 WhatsApp 查询工具；不注册 WhatsApp 内容查询或发送工具 |
| [sendHttp.ts](../../../packages/api/src/leaf/whatsapp/sendHttp.ts)、[send.ts](../../../packages/api/src/leaf/whatsapp/send.ts)、[approvalSource.ts](../../../packages/api/src/leaf/whatsapp/approvalSource.ts) | 审批、来源与发送 ledger |
| [summaryWorker.ts](../../../packages/api/src/leaf/whatsapp/summaryWorker.ts)、[summaryModel.ts](../../../packages/api/src/leaf/whatsapp/summaryModel.ts)、[mediaHttp.ts](../../../packages/api/src/leaf/whatsapp/mediaHttp.ts)、[uploadHttp.ts](../../../packages/api/src/leaf/whatsapp/uploadHttp.ts) | 摘要、媒体与上传入口 |

## 验收缺口

需验证同版本UI/API、配对/接收/断线恢复、source scan、原始附件及hash、搜索时间边界/分页、会话切换、公司转交失权、候选版本不再暴露旧 Agent 查询工具、审批来源/内容绑定、发送不确定结果及防重复、摘要同意与定时执行、用户点选音讯转录。若运行中的 Agent 仍收到 `leaf_personal_whatsapp_all_chat_window` 等旧工具并显示 Schema 错误，应先核对实际运行 API/Agent 工具清单是否包含候选提交；本轮只核对源码与修订文档，没有切换或重启服务。

历史 [Personal WhatsApp OpenSpec](../../../openspec/changes/leaf-personal-whatsapp) 与 [Company Lines](../../../openspec/changes/leaf-whatsapp-company-lines) 只作对照，不覆盖当前代码。本轮未运行测试，未发送消息、启动接收、调用收费模型或变更开关。

## 2026-10-20 部署證據補充

見 [部署與驗收帳本](../governance/verification-status.md)：由統籌/owner提供正式22335映像及局部實測回報，本窗口未獨立重測。Tasks清單/搜尋/詳情/Refresh與WhatsApp清單/本人聊天載入有局部正向證據；其餘場景不能據此標通過。Group同步425/425 Tasks、120/120工單是2026-10-19快照，今日freshness未確認。當前源碼與已提交新改動不自動等於正式映像。
