# Module Catalog

基础盘点：2026-10-12；M04/M05/M06/M07/M08/M09/M11/M12/M13/M14/M15 复查：2026-10-17。范围与状态定义见 [总目录](README.md)。下列相对路径均指当前工作区。表格保留源碼盤點狀態；目前僅取得部分Tasks/WhatsApp讀取實測回報，範圍與部署識別見[2026-10-20驗收帳本](governance/verification-status.md)，不得擴大為整模組已驗收；2026-11-07本機有限更新見[更新快照](current-function-update-2026-11-07.md)。

## 模块与核心 Sub Module

下表只列关键子模块与入口，不是完整子模块目录；完整划分见各模块详情。

| ID | 模块／子模块 | 入口与呈现 | AI 互动 | 实现与接通状态 |
|---|---|---|---|---|
| M01 | Chat：S01 对话与串流；S02 模型/Agent；S03 文件与工具批准；S04 历史搜索 | `/c/:conversationId`、聊天输入与消息区、`/search` | 用户提问→主 Agent→获授权工具→原生回答串流 | 页面与服务已实现；实际模型/工具配置待核对 |
| M02 | 对话组织：S01 Projects；S02 Prompts；S03 Bookmarks；S04 分享 | Project、提示词、书签、分享组件 | 为聊天组织资料与指令；不自动关联 PMS 工作 | 已实现；各功能权限与部署待验收 |
| M03 | LEAF Access：S01 登录；S02 Group；S03 对话范围；S04 缓存/草稿；S05 权限刷新 | 登录、GroupSwitch、Drafts；`/api/auth/leaf` | 服务器绑定身份与当前对话 Group，约束所有 LEAF 工具 | 已实现；授权源与当前部署待验收；缓存不授权业务写入 |
| M04 | Tasks：S01 捕获/搜索；S02 TaskDetail；S03 Subtasks；S04 工单引用；S05 聊天关联 | `/tasks`、`/tasks/:groupId/:taskId`、Related work | `LEAF_TASKS READ` 下由 `leaf_query_local_work_sql` 读取系统 Group 库存；Task/Subtask 中的 Work Order ID 仅为关联编号 | 页面/API/只读 SQL 与两种同步已实现；账号 UI 快照和系统库存分开，完整性须逐次核实；关联编号不授予工单明细权限 |
| M05 | Work Orders：S01 列表/筛选；S02 詳情；S03 创建/更新；S04 分类；S05 指派；S06 TaskLinks | `/work-orders` 与准确 ID 详情 | `LEAF_WORK_ORDERS READ` 下读系统工单来源或 PMS 准确 full detail；跨表关系还需 Task 来源 | 专用读写 API 已实现；列表保留分页元数据，准确详情返回 full；指派另需 `ASSIGN_USER`；UI全量遍历及写入待验收。Hub日期探索方面，K回報首次查询 INVALID_WORK_SQL、重试取得结果；分号包装问题待D3修复且未上线；完整Hub流程仍待验收 |
| M06 | To-Do：S01 个人待办；S02 完成/取消；S03 Recurring；S04 执行记录 | `/todos`；一次性/重复视图，复用 SchedulePanel | Recurring Schedule 可指定 Agent 与指令并记录执行；一次性待办唤醒未接通 | 一次性儲存/編輯已實現，通知wake缺正式接線；Recurring獨立走Schedule，實際執行待驗收 |
| M07 | Notebook：S01 笔记；S02 层级分类；S03 归档/恢复/删除；S04 Daily Log | `/notebook`、My Notes/Daily Log；`/api/notebook` | `leaf_save_note`、`leaf_search_notes`；Daily Log 保存有限来源资料 | 已实现；daily.ts 已有生成逻辑；自动每日启用状态待核对 |
| M08 | WhatsApp：S01 连接/接收；S02 聊天/消息；S03 搜索；S04 群组；S05 媒体/上传；S06 手动发送/转发；S07 摘要/转文字；S08 Agent 公司line只读查询；S09 approved reply；S10 公司号码资料 | `/whatsapp`；`/api/auth/leaf/whatsapp` | 33090 source 条件注册 company-line 账号/聊天/消息只读工具；只限当前对话 Group 中用户已获指派、身份已验证且允许接收的公司号码；不提供个人 WhatsApp 任意查询。摘要/点选转录独立，发送须走有审批治理或页面/API | 工具实现和授权路径已在 source `fe0a9f9` 核对；image/source 对应关系、真实运行工具清单、provider 连接、真实账号读取及发送仍须部署验收 |
| M09 | Contacts：S01 WhatsApp 列表；S02 详情/聊天；S03 社区单位/住户；S04 来源绑定/档案 | `/contacts`、Contacts/Community | 社区工具查单位、成员；来源 ID 用于准确关系，文本匹配仅候选 | 个人联系人、Group人员archive和有界单位住户查询已实现；完整居民同步未建立，Google/手机来源未确认 |
| M10 | Voice：S01 原生录音/STT/TTS；S02 Natural Voice；S03 会话/回答绑定；S04 管理/日志 | 聊天语音控件、`client/src/voice`、语音管理 API | 转文字进入原生聊天，回答送回会话播放 | 适配与管理代码已实现；外部 Engine、实际通话与清理待验收 |
| M11 | Skills：S01 列表/启用；S02 创建/上传；S03 编辑/文件；S04 分享；S05 部署加载 | SkillsView、侧栏、`/api/skills`、`skill/` | 提供工作指令；不自行建立连接或注册排程 | 已实现管理与加载；本地 4 个 SKILL.md；数据库 Skill 数量未查 |
| M12 | Memory：S01 个人共享；S02 Agent 分区；S03 增删改；S04 Opt-out | Memories 侧栏、`/api/memories` | 为 AI 保留持续记忆；启用取决于角色与配置 | 已实现 API/UI；当前模型使用及数据库内容未查 |
| M13 | PMS Capability：S01 Task详情；S02 人员/分类；S03 供应商；S04 工单；S05 预约 | `leaf_pms_*` 工具与独立业务 API | 按工具 Schema、Group、权限、资源归属调用 PMS | 本地目录 16 定义；通用注册排除 get_ai_tasks；读写接通须分别验收 |
| M14 | Wiki/SOP/SmartIO：S01 SOP 文件；S02 Master；S03 Manifest/变化；S04 错误记录；S05 表单；S06 提交；S07 表单修改任务（详情沿用这些编号） | `leaf_sop_*` 工具定义 | 查 SOP/表单结构、按准确 ID 读写；不是本地文件夹自动访问 | 23定义；LEAF_WIKI动作授权及RPC条件接线已实现；缺Token拒绝，错误日志/裁图生成仍阻挡；实际待验收 |
| M15 | MCP/Actions：S01 服务器连接；S02 工具发现；S03 OAuth；S04 Custom Actions；S05 权限与批准 | MCP/Builder 组件、`/api/mcp`、`/api/actions` | Agent 加载并调用配置工具；LEAF 工具另外绑定服务器权限 | 框架已实现；配置的外部服务器清单未查；不能声称所有泛用工具已有 LEAF 分类权限 |
| M16 | Administration：S01 用户/角色/Group；S02 功能权限；S03 Skills；S04 语音；S05 审计/观测；S06 公司 WhatsApp 号码 | `/api/admin/*`；后台页面与基础服务 | 控制 AI 功能与工具的可用性，不替代业务授权 | 管理接口按能力掛載；使用者DELETE路由註解未開放；公司號碼/Voice與配對後台映像待驗收 |
| M17 | Runtime：S01 启停；S02 数据库/缓存/搜索；S03 文件存储；S04 备份；S05 发布/健康/日志 | start-leaf-chat.ps1、scripts、infrastructure/runtime | 支撑 Agent、worker、排程和资料持久化 | 有运行脚本；本轮未启停、备份或查生产健康状态 |
| M18 | 预留功能：S01 Calendar；S02 Email；S03 跨模块搜索→选人→草稿→发送 | `/calendar`、`/email` 占位；connected-search proposal | 未来跨模块动作；不代表 AI 已有邮件/日历权限 | Calendar/Email 当前关闭；跨模块方案有提案，不能列为已实现流程 |

## 相关文件与规格映射

| 模块 | 关键文件／目录 | 规格与参考 |
|---|---|---|
| M01 | [ChatRoute](../../client/src/routes/ChatRoute.tsx)、[Chat](../../client/src/components/Chat)、[agents](../../api/server/controllers/agents)、[入口](../../api/server/index.js) | [CLAUDE.md](../../CLAUDE.md) |
| M02 | [Projects](../../client/src/components/Projects)、[Prompts](../../client/src/components/Prompts)、[Bookmarks](../../client/src/components/Bookmarks)、[Share](../../client/src/components/Share) | 详细契约后续补充 |
| M03 | [GroupSwitch](../../client/src/components/Leaf/GroupSwitch.tsx)、[login/runtime.ts](../../packages/api/src/leaf/login/runtime.ts)、[foundation](../../packages/api/src/leaf/foundation)、[features](../../packages/api/src/leaf/features) | [access-foundation](../../openspec/changes/leaf-access-foundation)、[login acceptance](../../openspec/changes/leaf-login-foundation-acceptance) |
| M04 | [TasksWorkspace](../../client/src/components/Leaf/TasksWorkspace.tsx)、[TaskSubtasks](../../client/src/components/Leaf/TaskSubtasks.tsx)、[work](../../packages/api/src/leaf/work)、[login/http.ts](../../packages/api/src/leaf/login/http.ts) | [task-workspace](../../openspec/changes/leaf-task-workspace)、[work README](../../packages/api/src/leaf/work/README.md) |
| M05 | [WorkOrders](../../client/src/components/Leaf/WorkOrders)、[service.ts](../../packages/api/src/leaf/workorders/service.ts)、[http.ts](../../packages/api/src/leaf/workorders/http.ts)、[共用契约](../../packages/data-provider/src/workorders.ts) | [work-order-workspace](../../openspec/changes/leaf-work-order-workspace)、[README](../../packages/api/src/leaf/workorders/README.md) |
| M06 | [Todos.tsx](../../client/src/components/Leaf/Todos.tsx)、[Schedules](../../client/src/components/SidePanel/Schedules)、[todo](../../packages/api/src/todo)、[schedules](../../packages/api/src/schedules) | [todo-foundation](../../openspec/changes/leaf-todo-foundation)、[todo-recurring](../../openspec/changes/leaf-todo-recurring) |
| M07 | [Notebook.tsx](../../client/src/components/Leaf/Notebook.tsx)、[NotebookCategories](../../client/src/components/Leaf/NotebookCategories.tsx)、[daily.ts](../../packages/api/src/notebook/daily.ts)、[tools.ts](../../packages/api/src/notebook/tools.ts)、[route](../../api/server/routes/notebook.js) | [foundation](../../openspec/changes/leaf-notebook-foundation)、[organization](../../openspec/changes/leaf-notebook-organization) |
| M08 | [WhatsApp UI](../../client/src/components/Leaf/WhatsApp)、[whatsapp runtime](../../packages/api/src/leaf/whatsapp/runtime.ts)、[sendHttp](../../packages/api/src/leaf/whatsapp/sendHttp.ts)、[shared types](../../packages/data-provider/src/whatsapp.ts) | [personal-whatsapp](../../openspec/changes/leaf-personal-whatsapp) |
| M09 | [Contacts UI](../../client/src/components/Leaf/Contacts)、[contacts/runtime](../../packages/api/src/leaf/contacts/runtime.ts)、[community tools](../../packages/api/src/leaf/work/community-tools.ts)、[contracts](../../packages/data-provider/src/contacts.ts) | [contacts-foundation](../../openspec/changes/leaf-contacts-foundation) |
| M10 | [client voice](../../client/src/voice)、[server voice](../../packages/api/src/voice)、[native Audio](../../client/src/components/Audio) | [natural-voice](../../openspec/changes/leaf-natural-voice-conversation)、[voice-mainline](../../openspec/voice-mainline-20261011) |
| M11 | [Skills UI](../../client/src/components/Skills)、[deployment.ts](../../packages/api/src/skills/deployment.ts)、[route](../../api/server/routes/skills.js)、[skill](../../skill) | [mcp-skills-registration](../../openspec/changes/leaf-mcp-skills-registration) |
| M12 | [Memory API](../../api/server/routes/memories.js)、[Memory UI](../../client/src/components/SidePanel/Memories)、[memory config](../../packages/api/src/memory/config.ts) | 非 Notebook；详细配置后续补充 |
| M13 | [pms.json](../../packages/api/src/leaf/mcp/pms.json)、[tools.ts](../../packages/api/src/leaf/mcp/tools.ts)、[runtime.ts](../../packages/api/src/leaf/login/runtime.ts) | [mcp-skills-registration](../../openspec/changes/leaf-mcp-skills-registration) |
| M14 | [wiki.json](../../packages/api/src/leaf/mcp/wiki.json)、[tools.ts](../../packages/api/src/leaf/mcp/tools.ts)、[runtime.ts](../../packages/api/src/leaf/login/runtime.ts) | 同上；LEAF_WIKI动作授权，Token/资源/批准条件与明确阻挡见SOP详情 |
| M15 | [mcp](../../packages/api/src/mcp)、[actions](../../packages/api/src/actions)、[MCP UI](../../client/src/components/MCP)、[MCPBuilder](../../client/src/components/SidePanel/MCPBuilder) | [feature gate 限制](../../packages/api/src/leaf/features/README.md) |
| M16 | [admin routes](../../api/server/routes/admin)、[company-line admin](../../packages/api/src/leaf/whatsapp-company-lines/admin.ts)、[migration](../../packages/api/src/leaf/whatsapp-company-lines/migration.ts)、[analysis](../../packages/api/src/leaf/whatsapp-company-lines/analysis.ts) | [company-lines](../../openspec/changes/leaf-whatsapp-company-lines)；旧任务表不能替代新代码证据 |
| M17 | [启动](../../start-leaf-chat.ps1)、[runtime](../../infrastructure/runtime)、[scripts](../../scripts)、[package.json](../../package.json) | [native-runtime-consolidation](../../openspec/changes/native-runtime-consolidation) |
| M18 | [routes](../../client/src/routes/index.tsx)、[features README](../../packages/api/src/leaf/features/README.md) | [connected-search-and-actions](../../openspec/changes/leaf-connected-search-and-actions) |

## 部署 Skill 清单

| Skill | 作用 | 当前证据 |
|---|---|---|
| [project-manager](../../skill/project-manager/SKILL.md) | 工作目标、来源、交付与状态纪律 | 有 SKILL.md；always-apply 等元数据不证明本轮运行已加载 |
| [leaf-active-work](../../skill/leaf-active-work/SKILL.md) | 每日工作计划、任务跟进、条件/定时唤起 | 有指令；加载 Skill 不等于创建实际排程 |
| [leaf-meeting-preparation](../../skill/leaf-meeting-preparation/SKILL.md) | 会议来源、议程、待决事项与材料 | 有指令；提及的工具须另查可用性 |
| [leaf-motor-sourcing](../../skill/leaf-motor-sourcing/SKILL.md) | 规格与供应商研究 | 有指令；不能假设 ERP/供应商数据已接通 |

盘点时 chart-output 目录没有发现文件，不计为已加载 Skill。数据库内用户 Skill 与远端 SOP 文件数量未查询。

## 2026-10-17 详细复查入口

- [Tasks](modules/tasks.md)：UI账号捕获库、系统库存、同步与AI查询。
- [Subtasks](modules/subtasks.md)：父子关系、页面深链接、工单双向引用与限制。
- [Work Orders](modules/work-orders.md)：full detail、列表边界、字段授权、指派及未知写入结果。
- [Workflow](workflows/task-work-order.md)：W01–W04 的触发、步骤、结果与失败处理。

未列入下方复查入口的模块仍处于基础盘点日期状态；局部源码复查不能代表全系统已更新或通过部署验收。

## Contacts / WhatsApp 复查入口

[Contact List](modules/contacts.md)、[WhatsApp](modules/whatsapp.md)、[W05–W10](workflows/contacts-whatsapp.md)。候选提交 `ec4bf5fd839899aaba85f51c24774b0861476a70` 已移除内置 Agent 的 WhatsApp 账号/聊天/消息查询工具，并排除残留的旧工具请求；这不影响用户从已认证 WhatsApp 页面读取与手动收发。摘要、音讯转录各走独立流程。公司line-data捕获、读取与verified identity有源码接线；员工交接、迁移、分析/备份及实际部署仍须独立验收。

## PMS / MCP / SOP 当前详情

[PMS](modules/pms.md)、[MCP](modules/mcp.md)、[SOP](modules/sop.md)、[W11–W14](workflows/pms-mcp-sop.md)。M14不再一律因Wiki政策未配置拒绝，按工具动作和资源检查；M15 authority proof默认关闭且README说明未接入当前路径。来源定义数仍为PMS16、Wiki23，不是可用工具总数。

## 全域檔案與早期摘要複核

[服務模組與文件檔案](service-modules-and-files.md) 統整全部18個領域的程式/文件索引，並標出尚無獨立專篇的模組。2026-10-17補查To-Do/Schedule、Notebook daily、Skills、Memory路由及Calendar/Email占位；部署驗收仍未執行。

## M06/M07/M11/M12詳細復查

[To-Do](modules/todos.md)、[Notebook](modules/notebook.md)、[Skills](modules/skills.md)、[Memory](modules/memory.md)、[W15–W18](workflows/knowledge-follow-up.md)。2026-10-17：一次性待辦通知明確未接通；Notebook手動daily產生有UI/API，自動每日未確認。

## M01/M02/M03/M10/M16/M17詳細復查

[Chat](modules/chat.md)、[對話組織](modules/organization.md)、[登入與Group](modules/access.md)、[Voice](modules/voice.md)、[管理後台](modules/administration.md)、[Runtime](modules/runtime.md)、[W19–W24](workflows/chat-access-runtime.md)。2026-10-18：Voice需本人單一READY Group與模型/Agent權；後台user DELETE未掛載；Docker Desktop與RiverChat登入自動啟動已按授權設定，五個核實容器restart policy為`unless-stopped`；冷開機及備份還原未驗收。
