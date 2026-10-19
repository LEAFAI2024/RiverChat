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
| M08-S08 AI 读取 | 主 Agent 个人账号4工具，公司号码3工具 | assistant-tools、runtime port、agents initialize 已接线 | 真实聊天调用待验收；旧“无消息AI查询”状态已过时 |
| M08-S09 approved reply | 审批记录、按账号/聊天绑定的 assistant 来源与发送引用 | API、来源验证、send ledger 已实现 | 独立 UI 完整入口和端到端发送待核对；不等于自动回复 |
| M08-S10 公司号码资料 | line/identity generation、指派可读、捕获 source scan、交接后独立保留 | runtime 已接公司 line-data store；角色/开关/指派/verified identity 各自限制 | 迁移、无指派接收/分析/备份闭合均待验收 |

页面由 Workspace、Chats、Conversation、Settings/Status 构成，另有 Navigation、GroupInfo、ReadPosition、MessageSearch、Media、PhotoAlbum、Record 等组件。小屏切换与布局须实际复验；当前说明来自源码，未生成截图。

## AI 工具：当前已重新接线

| 工具 | 能力与范围 |
|---|---|
| leaf_personal_whatsapp_accounts | 当前认证用户的个人配置账号 |
| leaf_personal_whatsapp_chats | 准确账号中捕获聊天分页；search 匹配聊天身份 |
| leaf_personal_whatsapp_messages | 准确账号/聊天的消息正文、关键词、ISO 时间界限及分页 |
| leaf_personal_whatsapp_all_chat_window | 个人账号跨聊天的一天/周/明确时间窗；返回 coverage 与未读完的 cursor/chat |
| leaf_company_whatsapp_lines | 仅当前用户获指派公司号码，另要求当前聊天 Group |
| leaf_company_whatsapp_chats | 指定获指派号码的捕获聊天分页 |
| leaf_company_whatsapp_messages | 指定获指派号码/聊天的消息与时间筛选 |

所有工具为只读，不发送。个人读取要求服务器会话、LEAF_WHATSAPP READ 和账号所有权；不从 Group 成员关系取得别人的个人消息。公司工具需 `LEAF_WHATSAPP_COMPANY_LINES_ENABLED`，验证输入 Group 在聊天 scope，随后独立验证实际号码指派；不能从 Group 参数推断号码属于该 Group。

all-chat-window 每调用只列一页聊天，最多8页消息/400 KiB 消息预算；返回 startedAtBeginning、nextChatCursor、pendingChatIds、nextMessageCursor 或 oversizedPage，完整覆盖须看 coverage.complete。工具整体输出另有512 KiB限制。扫描的是已捕获资料，不证明手机历史全部同步；一天/周要明确 utcOffset，周一作为 weekStart。失败/部分扫描不是空收件箱。

**旧规格中的延期要拆开理解**：当前只读消息查询已有实现，不能再说工具已移除；消息选择交给 AI 输入、Task 关联、自动回复或批量收件人发送，不能由只读工具或 approved-reply API 推断已完成。后者各自需要真实 UI 与授权流程证据。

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
| [assistant-tools.ts](../../../packages/api/src/leaf/whatsapp/assistant-tools.ts)、[login/runtime.ts](../../../packages/api/src/leaf/login/runtime.ts)、[initialize.ts](../../../packages/api/src/agents/initialize.ts) | 工具 Schema、授权 port、Agent 注册 |
| [sendHttp.ts](../../../packages/api/src/leaf/whatsapp/sendHttp.ts)、[send.ts](../../../packages/api/src/leaf/whatsapp/send.ts)、[approvalSource.ts](../../../packages/api/src/leaf/whatsapp/approvalSource.ts) | 审批、来源与发送 ledger |
| [summaryWorker.ts](../../../packages/api/src/leaf/whatsapp/summaryWorker.ts)、[summaryModel.ts](../../../packages/api/src/leaf/whatsapp/summaryModel.ts)、[mediaHttp.ts](../../../packages/api/src/leaf/whatsapp/mediaHttp.ts)、[uploadHttp.ts](../../../packages/api/src/leaf/whatsapp/uploadHttp.ts) | 摘要、媒体与上传入口 |

## 验收缺口

需验证同版本UI/API、配对/接收/断线恢复、source scan、原始附件及hash、搜索时间边界/分页、会话切换、公司转交失权、7个工具注册条件与实际只读调用、审批来源/内容绑定、发送不确定结果及防重复、摘要同意与定时执行。2026-10-17 工作树快照包含搜索、Forward、runtime/capture/line-data 的并行未提交修改；部署前须针对同一构建重新核对。这不是目前其他窗口的工作状态。

历史 [Personal WhatsApp OpenSpec](../../../openspec/changes/leaf-personal-whatsapp) 与 [Company Lines](../../../openspec/changes/leaf-whatsapp-company-lines) 只作对照，不覆盖当前代码。本轮未运行测试，未发送消息、启动接收、调用收费模型或变更开关。

## 2026-10-20 部署證據補充

見 [部署與驗收帳本](../governance/verification-status.md)：由統籌/owner提供正式22335映像及局部實測回報，本窗口未獨立重測。Tasks清單/搜尋/詳情/Refresh與WhatsApp清單/本人聊天載入有局部正向證據；其餘場景不能據此標通過。Group同步425/425 Tasks、120/120工單是2026-10-19快照，今日freshness未確認。當前源碼與已提交新改動不自動等於正式映像。
