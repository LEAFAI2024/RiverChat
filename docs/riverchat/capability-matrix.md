# Capability Matrix

基础盘点：2026-10-12；Task/Subtask/Work Order、Contacts/WhatsApp、PMS/MCP/SOP 复查：2026-10-17；2026-11-07 更新边界见[功能更新盘点](current-function-update-2026-11-07.md)。参见 [Module Catalog](module-catalog.md) 与 [状态定义](README.md)。这是源代码能力盘点；部署与验收以[验收证据帐本](governance/verification-status.md)为准。本机路由回200不等同工具成功或模块验收。

## 人与 AI 的能力

2026-11-07 共享工作樹可見但未提交的能力差異，按[功能更新盤點](current-function-update-2026-11-07.md)列為候選；未經模組 owner 確認及同版驗收不升級為已接通。

| 模块 | 用户读取／操作 | AI 读取／分析 | AI 修改／执行 | 接通与限制 |
|---|---|---|---|---|
| M01 Chat | 提问、历史、文件、批准工具 | 模型回答、调用已配置工具 | 经工具独立授权 | 已提交基线含 SSE/recovery 修正；延迟发现 LEAF 工具仅见未提交候选且配置默认关闭 |
| M02 组织 | 管理 Projects/Prompts/书签/分享 | 聊天组织与指令上下文 | 不推断正式工作关系 | 不自动绑定 Group/Task |
| M03 Access | 登录、选择 Group、刷新、草稿 | 服务器绑定会话范围 | 不由模型修改权限 | READ 与 EXECUTE 分开；过期/撤销范围拒绝 |
| M04 Tasks | 搜索/读快照、准确 ID 刷新、关联聊天 | `LEAF_TASKS READ` 下读取 Task/Subtask；来源中的 Work Order ID 是关联编号，不是工单明细 | 聊天关联是本地元数据；不代表 PMS Task 写入 | 账号同步与系统 Group 同步已实现；UI账号快照不自动等于系统完整库存 |
| M05 工单 | 有创建/更新/指派专用路由；33090 有 Hub 日期探索候选 | `LEAF_WORK_ORDERS READ` 下读取系统 SQL 工单来源或获授权远端 full detail；列表为有界来源页 | 通用 AI 写入需人工批准且通过 execute 权限；不能由专用 UI API 存在推断 AI 可写 | K 回报一次 Hillcrest 指定日期查询重试后成功；首次`INVALID_WORK_SQL`根因待查，不能代表 Hub 全流程验收 |
| M06 To-Do | 一次性紀錄CRUD/狀態；Recurring走Schedule | Recurring指定Agent；一次性wake adapter在未提交候選中 | `notify_user`未接通；候選只接受`resume_work`/`prepare_content` delivery | wake adapter尚未證實接入正式source/worker；Recurring實際執行待驗收 |
| M07 Notebook | 创建/编辑/分类/归档/删除、Daily Log | `leaf_save_note` / `leaf_search_notes`；工作樹候選有伺服器排程與來源快照 | 保存笔记不自动创建 Task 或发送消息 | 自動Daily Log的候選啟動接線可見；同版部署、時區及實際排程執行待驗收 |
| M08 WhatsApp | 读消息、媒体、手动发/转发 | 个人4工具/公司3工具只读消息查询；另有摘要及用户触发转文字 | approved-reply注册/来源绑定/发送接口已实现；自动回复与消息→AI/Task闭合未确认 | 个人所有权、公司指派与聊天Group分别校验；只读工具已接线，当前部署待验收 |
| M09 Contacts | 搜索、详情、来源关联、准确聊天跳转 | 社区单位/住户/角色人员读取；WhatsApp消息另经个人/公司专用工具 | 不按同名/电话自动合并；无自动多收件人发送证明 | WhatsApp 联系人另需 CONTACTS READ |
| M10 Voice | 启停语音、原生录音/播放 | 文字进入当前原生 Agent 聊天 | 沿用聊天工具权限，语音不自动授权动作 | Engine 与真实通话待验收；room benchmark/reconnect 診斷仍是未提交候選 |
| M11 Skills | 创建/上传/编辑/分享/启用 | 加载工作指令及关联文件 | Skill 不赋予工具、权限或排程 | 本地文件/数据库 Skill 分开 |
| M12 Memory | 读写删除记忆、Opt-out | 按配置与 Agent 分区使用记忆 | 使用已授权记忆工具 | 不等于 Notebook 或业务原始事实 |
| M13 PMS | 专用业务页与批准入口 | 获授权远端工具 | 通用 mutation 需批准与在线 execute 检查 | 定义≠注册≠授权≠调用通过 |
| M14 SOP/表单 | 23定义支持SOP/表单操作 | LEAF_WIKI READ与Group/资源校验后可进入RPC | 对应CREATE/UPDATE/DELETE、mutation批准及资源归属；错误日志/裁图生成仍阻挡 | 条件接线已实现；Token/开关/真实调用待验收 |
| M15 MCP | 配置服务器/Actions/OAuth | 加载可用工具 | 依据对应服务器与授权 | 任意配置工具不能宣称全部受 LEAF feature gate 分类 |
| M16 管理 | 用户/角色/Group/功能、公司号码基础 | 不从聊天获得管理权限 | 按管理 capability 与审计 | usage/context metrics、diagnostics 有未提交候選；端點/角色/UI/數值待核對 |
| M17 Runtime | 有启停/备份/部署脚本 | 支撑执行，不是业务知识来源 | 本轮未运行 | 服务在线、恢复能力与版本匹配待验收 |
| M18 预留 | Calendar/Email 占位 | 无已接通证明 | 无已接通证明 | 当前关闭；跨模块选人发送只有提案证据 |

## PMS 工具目录：16 个定义

Task 与 Work Order 读取权限边界：`LEAF_TASKS READ` 可读 Task/Subtask 及其来源记录所含的 Work Order 关联 ID；该编号不是 Work Order 记录、明细或指派人资料。查询 `work_orders` 来源/明细另需 `LEAF_WORK_ORDERS READ`。跨来源核实关系时必须同时授权两个来源；`work_order_assignees` 还需 `ASSIGN_USER` 读取权。没有工单来源权限时，不得根据关联编号声称已查阅工单内容或断言工单不存在。

来源：[pms.json](../../packages/api/src/leaf/mcp/pms.json)。通用注册：[tools.ts](../../packages/api/src/leaf/mcp/tools.ts)；身份/权限执行：[runtime.ts](../../packages/api/src/leaf/login/runtime.ts)。下面分类取自契约，不是本轮远端 tools/list 结果。

| 工具 | 类型／作用 | 注册或调用边界 |
|---|---|---|
| get_ai_tasks | 按状态列 Task | 通用 remoteDefinitions 明确排除；不能证明完整 Group 枚举 |
| get_ai_task_details | 准确 Task 与有限 Subtasks | 通用定义存在；Subtask limit 不能作为完整数量 |
| get_users_by_group | Group 人员/角色 | 需 Group/资源读取权限 |
| get_main_category | 主/子分类 | 需读取权限 |
| get_feedback_category | 反馈分类 | 需读取权限 |
| create_category | 创建分类 | mutation：批准与 execute gate |
| update_category | 修改分类 | mutation：批准与 execute gate |
| get_vendors_by_group | Group 供应商 | 需读取权限 |
| get_vendor_users_by_vendor | 供应商人员 | 需资源归属及读取权限 |
| get_work_orders | 准确 ID full detail / Group 工单分页 | 列表保留 total/hasMore/nextCursor/snapshotAt；不等于历史/附件全部覆盖 |
| create_work_order | 创建工单 | mutation；创建→取得真实 ID→指派是契约步骤，不证明已执行 |
| update_work_order | 修改工单 | mutation；仅正式契约允许字段 |
| get_work_order_assignees | 当前/历史指派 | 需读取权限；不能猜测未证实字段意义 |
| assign_work_order_assignees | replace/append 指派 | mutation；明确 mode，不能自动假设 |
| create_facility_booking | 新建预约 | mutation；MODULE__AMENITIES，不是预留 Calendar |
| update_facility_booking | 修改预约 | mutation；MODULE__AMENITIES |

通用 PMS 名称以 `leaf_pms_` 加前缀。当前 Foundation 将 read/analyze/draft 与 submit/approve/execute 区分；人工批准本身不补足缺失的 execute 授权。

## Wiki/SOP/SmartIO 工具目录：23 个定义

来源：[wiki.json](../../packages/api/src/leaf/mcp/wiki.json)。工具名称在 Agent 中以 `leaf_` 加前缀。当前运行代码已用LEAF_WIKI按动作授权并进入RPC；缺凭证返回 `WIKI_MCP_TOKEN_NOT_CONFIGURED`。错误日志与裁图生成工具目前未注册，直接调用统一以 `MCP_TOOL_NOT_ALLOWED` 拒绝；其他已注册资源仍按对应Group/资源归属检查。未验证任何远端成功调用。

| 子领域 | 工具 | 资料／流程 |
|---|---|---|
| SOP 文件（6） | sop_list_tree、sop_read_file、sop_write_file、sop_create_file、sop_create_folder、sop_delete_file | 先发现实际路径；读取/建档/写入/目录/可恢复删除 |
| Master（2） | sop_list_masters、sop_create_master | 参考 YAML 类型及建立 |
| 文件增量（2） | sop_get_manifest、sop_changes_since | 文件清单、哈希/时间、seq 增量 |
| 错误（3） | sop_list_errors、sop_get_error、sop_resolve_error | 错误索引、详情、处理状态 |
| 表单（4） | sop_smartio_crop_to_form、sop_smartio_list_forms、sop_smartio_get_form、sop_smartio_submit_form | 裁图生成、发现准确 ID、读 Schema、提交 |
| 提交资料（2） | sop_smartio_list_submissions、sop_smartio_get_submission | 列举与读取真实提交 |
| 表单修改任务（4） | sop_smartio_list_tasks、sop_smartio_get_task、sop_smartio_update_form_layout、sop_smartio_complete_task | 发现任务→读任务/表单→修改→确认结果后完成 |

SmartIO 的 task 是表单编辑任务，不能自动当作 PMS Task/Subtask。

## RiverChat 本地工作与社区工具

| 组 | 工具 | 边界 |
|---|---|---|
| 当前工作 SQL（1） | leaf_query_local_work_sql | 授权系统 Group 库存；单次只读 SQLite；tasks/subtasks/work_orders，assignee另需权限；检查 sourceCompleteness/truncated。旧4个捕获工具不再是当前 assistant-tools 注册集合 |
| 社区读取（9） | leaf_get_houses、leaf_get_house_members、leaf_find_houses、leaf_find_house_members、leaf_get_group_users、leaf_find_group_users_by_role、leaf_get_facility_items、leaf_get_facility_bookings、leaf_get_facility_availability | 源读取、Group/角色门禁；有限返回不能视为人口或设施总量 |
| Notebook（2） | leaf_save_note、leaf_search_notes | 绑定登录用户与对话；无服务器 authorizer 则拒绝 |

证据：[assistant-tools.ts](../../packages/api/src/leaf/work/assistant-tools.ts)、[community-tools.ts](../../packages/api/src/leaf/work/community-tools.ts)、[notebook/tools.ts](../../packages/api/src/notebook/tools.ts)。不将这些数量相加作为“当前可用工具总数”，因为运行配置、注册与授权不同。

## 验收缺口与优先项

| 项目 | 必须补的证据 |
|---|---|
| 当前版本/部署 | UI/API/共享包是否对应同一构建，功能开关与服务配置 |
| Task/Subtask | 当前源 Schema、分页/覆盖、准确 ID 刷新、聊天关联跨账号拒绝 |
| Work Order | 有限读取标识；创建/更新/指派的真实来源响应与批准/授权路径 |
| WhatsApp/Contacts | 本人连接、原始媒体、发送状态、断线、账号隔离、联系人来源身份 |
| Wiki/SOP | LEAF_WIKI角色动作、Token/开关、Group/资源和真实授权读取；再单独规划批准写入验收 |
| Skill/Memory | 部署实际加载、数据库 Skill 清单、模型使用、退出与分区隔离 |
| To-Do/Daily Log | 排程记录与真实执行、时区/错过处理、Daily Log 生成/更新来源 |
| Voice | 真实通话、回答绑定、取消/End、浏览器与 Engine 资源清理 |
| 公司号码 | 管理开关、身份验证、转交隔离、迁移 ledger、增量分析/备份接线 |

本段记录的验证仅针对文档链接、文件存在性及源目录工具计数；代码复查范围以各更新段落为准。没有业务写入，也没有将历史 tests.md/tasks.md 的结论升级为当前验收。

## 2026-10-17 更新说明

Task 与工单的详细能力见 [Tasks](modules/tasks.md)、[Subtasks](modules/subtasks.md)、[Work Orders](modules/work-orders.md) 和 [Workflow](workflows/task-work-order.md)。当前系统同步不再按旧版接口阻挡描述；准确工单详情不再按旧版 summary_only 描述；AI主查询改为系统库存SQL。只更新这些领域，其余集成状态尚未重验。未读取生产同步ledger、未调用远端、未执行真实写入或浏览器验收。

## 2026-10-17 Contacts / WhatsApp 更新

详细见 [Contacts](modules/contacts.md)、[WhatsApp](modules/whatsapp.md) 与 [Workflow](workflows/contacts-whatsapp.md)。以下是当前定义及runtime/Agent注册的源码证据，不是线上启用证明。

| 能力 | 当前代码状态 | 接通/验收边界 |
|---|---|---|
| 个人AI只读（4） | leaf_personal_whatsapp_accounts、leaf_personal_whatsapp_chats、leaf_personal_whatsapp_messages、leaf_personal_whatsapp_all_chat_window | READ+本人账号；个人时间窗有页数/字节预算，检查coverage；真实调用待验收 |
| 公司AI只读（3） | leaf_company_whatsapp_lines、leaf_company_whatsapp_chats、leaf_company_whatsapp_messages | 公司开关+对话Group+独立号码指派；真实交接失权待验收 |
| approved reply | 注册/读取审批、验证同用户assistant来源、发送ledger | 不等于自动回复/多人发送；UI完整入口和端到端待核对 |
| 公司捕获/读取 | active verified identity、tenant/line/generation source scan与line-data读取 | 当前runtime/capture仍有并发修改；迁移/无指派运行/分析备份待验收 |
| 社区目录 | 本地人员archive+显式sync；另有单位住户bounded查询 | PMS与VISITOR权限不同；不能宣称完整居民目录 |
| Contacts interaction | owner/account/JID来源与message引用写入 | 公司line读取分支与旧owned-binding interaction兼容待验收 |

来源：[assistant-tools](../../packages/api/src/leaf/whatsapp/assistant-tools.ts)、[runtime授权port](../../packages/api/src/leaf/login/runtime.ts)、[Agent注册](../../packages/api/src/agents/initialize.ts)、[Contacts runtime](../../packages/api/src/leaf/contacts/runtime.ts)。本轮未访问私人消息、生产DB、provider或浏览器，也未执行测试与发送。

## 2026-10-17 PMS / MCP / SOP 复查

详见 [PMS](modules/pms.md)、[MCP](modules/mcp.md)、[SOP](modules/sop.md) 与 [Workflow](workflows/pms-mcp-sop.md)。

| 能力 | 实现/接通 | 验收 |
|---|---|---|
| 固定PMS/Wiki注册 | LEAF_ALL_MCP_TOOLS=true且有工作endpoint；PMS16定义减去get_ai_tasks，加Wiki23定义 | 当前运行配置/注册待验收，非工具可用总数 |
| Wiki动作 | wikiToolActions覆盖READ/CREATE/UPDATE/DELETE，authorizeWikiRemoteTool检查LEAF_WIKI | 取代旧一律政策阻挡，实际权限与调用待验收 |
| Wiki资源 | 表单/提交/task preflight、Group、Schema与归因验证；错误日志/裁图仍明确拒绝 | 远端资源与拒绝路径待验收 |
| 通用MCP | Builder/连接/OAuth/目录/执行代码存在 | 未盘点私有配置和当前tools/list |
| Authority proof | 默认关闭基础代码，README说明现有运行路径未调用 | 不得写为已接通 |

本轮只改文档，未执行测试、远端工具、OAuth或业务写入。

## M06/M07/M11/M12更新（2026-10-17）

詳見 [To-Do](modules/todos.md)、[Notebook](modules/notebook.md)、[Skills](modules/skills.md)、[Memory](modules/memory.md)。一次性To-Do不派送notify_user，wake adapter未正式接入；Recurring走獨立Schedule。Notebook有手動daily UI/API；Skill已存在手動/always-apply解析但runtime載入待驗收；Memory有分區與Opt-out，DELETE目前檢查UPDATE權。未操作個人資料或排程。

## 其餘六領域狀態更新（其他領域截至 2026-10-17；Runtime 於 2026-10-18 更新）

| 領域 | 實作/接線證據 | 未接通或待驗收 |
|---|---|---|
| AI Chat | 原生route/request/initialize、generation/SSE/批准與resume | 模型/搜尋/附件實際配置與重接/終止待驗收 |
| 對話組織 | Project CRUD/分配、Prompts路由、Bookmarks與share | 實際資源權、Project刪除語意、分享撤銷待驗收；不改Group/Task關係 |
| 登入/Group | bridge/foundation、固定對話room、加密cache與draft API | 真實身份來源、權限刷新、失權/離線/多tab待驗收；cache不授權寫入 |
| Voice | bootstrap/admission/join/close/events與原生回答綁定 | 單一READY Group、本人對話、模型/Agent及開關；Engine/媒體清理待驗收 |
| 管理 | ACCESS_ADMIN加操作能力、角色/設定/Voice/公司號碼接口 | user DELETE路由仍註解；配對後台patch/image與權限生效待驗收 |
| Runtime | 正式launcher、五核心Compose服務、readiness與合作Stop | Docker Desktop與RiverChat登入自動啟動已按授權設定；冷開機仍未驗收；Compose與五個核實容器均為`unless-stopped`；10/15舊容器當時為`no`；無每服務memory/CPU cap；備份還原未驗收 |

詳細入口見 [W19–W24](workflows/chat-access-runtime.md) 及其中模組連結。本輪未調用模型、啟動麥克風/瀏覽器、修改帳號、執行build/啟停或測試。
