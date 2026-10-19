# M04 Tasks：功能与页面

复查：2026-10-17（Asia/Singapore），当前共享工作区源码。仅文档复查，未查询运行配置、数据库或远端 PMS，未执行浏览器验收。参见 [Subtask](subtasks.md)、[工作流](../workflows/task-work-order.md)。

## 功能、呈现与状态

| 子模块 | 页面与功能 | 实现 | 接通 | 当前验收 |
|---|---|---|---|---|
| M04-S01 索引 | `/tasks`；明确选择 Group，文字搜索、状态条件、表格、分页、刷新、来源范围说明、捕获尝试记录 | 已实现 | 账号捕获库→HTTP→React Query 已接线；实际数据待核对 | 待验收 |
| M04-S02 Task | `/tasks/:groupId/:taskId`；Task 概况、原始字段、Subtasks/Details 切换、来源与准确 ID 刷新 | 已实现 | 准确捕获使用配置的工作来源；刷新不等于 Group 枚举 | 待验收 |
| M04-S03 Subtask | 父 Task 内列表/详情及工单 ID 引用 | 已实现 | 见 Subtask 文档；无独立编辑证明 | 待验收 |
| M04-S04 工单关系 | `/tasks/:groupId/work-orders/:workOrderId`；显示包含准确 ID 的捕获 Task/Subtask | 已实现 | 是账号捕获关系查询，不能代表全 Group 关系 | 待验收 |
| M04-S05 聊天关系 | 保存聊天的 Related work、显式关联/取消、Task 的关联聊天分页和返回导航 | 已实现 | 校验本人聊天、READY 房间、Group、Task 与当前读取权 | 待验收 |
| M04-S06 同步 | 账号 Group 同步 API 返回 202/runId，轮询最终计数；另有系统 Group worker | 已实现 | 不再是旧版“Group 同步接口不可用”；两套库存必须区分 | 待验收 |
| M04-S07 AI 查询 | SQL 查询 Task/Subtask、统计、连接工单、输出可选引用 | 已实现 | 当前主工具为 leaf_query_local_work_sql；系统库存不可用则拒绝 | 待验收 |

界面说明依据组件 JSX，而非实际截图。桌面索引包含来源字段对应列与操作；移动宽度、键盘、长文本及溢出表现待实际页面检查。详情按核心资料、人员/日期、workflow/SOP/RUI 等来源字段组织，不保证每个 Task 都含这些字段。`ai_editable` 或 `ai_auto_apply_allowed` 出现在来源中，不构成 RiverChat 写入授权。

## 两套库存

| 路径 | 所有权／用途 | 完整性含义 |
|---|---|---|
| 账号捕获 | tenant、账号、Group；现有 Task UI、Related work、准确 Task 刷新与捕获尝试 | 页面 total 是其捕获结果计数；不能自动标为全 Group 当前总量 |
| 系统库存 | tenant、Group；后台从未撤销成员缓存发现 Group，AI SQL 读取 active 资料 | 只有来源 total、成功捕获与当前同步证据一致，才可 sourceCompleteness=complete |

系统同步正常周期 12 小时，未完整运行的重试间隔 5 分钟，runtime 每分钟检查 due Groups；它不依赖用户浏览器触发。只有设置 `LEAF_WORK_MCP_URL` 才建立系统同步器。按 tenant/Group 使用 PostgreSQL advisory lock；停止时停止新增工作并收尾。代码有接线，不证明当前服务已启动或任何 Group 已完成回填。

账号 `POST /work/sync` 与系统 scheduler 是不同流程。前者返回 202 仅表示开始；应以 `/work/sync/runs` 最终状态与计数判断。进程崩溃后的 running 记录有过期失败处理，不是持久化消息队列保证。

## AI 怎么互动

`leaf_query_local_work_sql({groupId,sources:['tasks', ...],sql})` 从授权的系统库存建立单次内存 SQLite，执行只读 SELECT。不会连主 PostgreSQL 给模型，也不会实时访问 PMS。需要当前聊天 Group、LEAF PMS 读取与对应本地角色 READ；每个请求来源分别授权：`tasks` 需要 `LEAF_TASKS READ`，`work_orders` 需要 `LEAF_WORK_ORDERS READ`。`tasks` 来源可包含 Subtask 的 `work_order_id` 关联编号，但这不是工单记录或明细；跨表核验必须同时请求并获准两个来源。指派资料再查 `ASSIGN_USER`。

- Task 和工单表有 ID、Group、来源日期、标题、状态、source_json 等；Subtask 通过 task_id 连接父 Task。
- 只读 Task/Subtask 时，可查询其来源保存的 Work Order 关联 ID；不能据此声称已读取工单详细内容。读取 `work_orders` 表/明细必须单独获 `LEAF_WORK_ORDERS READ`；关系统计只有在两个来源都获准时才可核验。
- 查询结果最多 100 行/512 KiB，检查 truncated 与 sourceCompleteness；来源日期使用有效 entry_date，不能拿本地抓取时间代替。
- 查询“我的工单”使用服务器会话计算的 is_current_user；模型输入和用户提供姓名/ID 不替换当前身份。
- 列表/详情要提供选择标签，返回 leaf_ref_kind、leaf_ref_id；Subtask 还需 leaf_ref_task_id。服务器验证 ID 后才返回 selectableReferences。选择只进入输入框，不自动导航、发消息或更新工单。
- 旧的 4 个 leaf_get_captured_* / leaf_search_captured_tasks 工具已不是当前 assistant-tools.ts 的注册集合；不能继续写成当前主查询工具。

没有从这些 UI/SQL 读取路径确认 Task/Subtask 创建或修改能力。Skill 可分析/提议下一步，不能据此宣称修改 PMS。

## 文件与 API

以下 API 相对 `/api/auth/leaf`，具体认证/分页/请求 Schema 以代码为准。

| 文件 | 职责 |
|---|---|
| [TasksWorkspace.tsx](../../../client/src/components/Leaf/TasksWorkspace.tsx) | Group、索引、Task、聊天关联与工单引用页 |
| [TaskDetail.tsx](../../../client/src/components/Leaf/TaskDetail.tsx) | 概况、原始字段与来源呈现 |
| [TaskSubtasks.tsx](../../../client/src/components/Leaf/TaskSubtasks.tsx) | 子任务与准确工单引用 |
| [work.ts](../../../client/src/data-provider/Leaf/work.ts) | 查询/刷新/关系 mutation 与缓存 |
| [http.ts](../../../packages/api/src/leaf/login/http.ts) | GET /work/tasks、/work/tasks/:groupId/:taskId、/conversations；/work/conversations/:conversationId/related、POST links、DELETE links/:groupId/:taskId；POST /work/capture、/work/sync、GET /work/sync/runs |
| [service.ts](../../../packages/api/src/leaf/work/service.ts)、[store.ts](../../../packages/api/src/leaf/work/store.ts)、[client.ts](../../../packages/api/src/leaf/work/client.ts) | 账号捕获、来源校验、同步 ledger、权限与持久化 |
| [system-sync.ts](../../../packages/api/src/leaf/work/system-sync.ts)、[runtime.ts](../../../packages/api/src/leaf/login/runtime.ts) | 系统库存、scheduler、授权 SQL port |
| [assistant-tools.ts](../../../packages/api/src/leaf/work/assistant-tools.ts)、[sql.ts](../../../packages/api/src/leaf/work/sql.ts)、[sql-worker.ts](../../../packages/api/src/leaf/work/sql-worker.ts)、[sql-references.ts](../../../packages/api/src/leaf/work/sql-references.ts) | AI 只读 SQL、隔离执行与引用验证 |

## 待验收与规格差异

[Task OpenSpec](../../../openspec/changes/leaf-task-workspace) 中早期源接口阻挡记录不能覆盖新增同步/SQL 代码。当前需取得：同版本页面/API/包证据、Group 同步最终 ledger、来源 total 对账、失权/跨账号拒绝、分页/未捕获状态、聊天关联和 AI 实际工具调用。现有测试文件只作为检查入口，本轮未运行测试，也未采用旧测试数量作为当前结果。

## 2026-10-20 部署證據補充

見 [部署與驗收帳本](../governance/verification-status.md)：由統籌/owner提供正式22335映像及局部實測回報，本窗口未獨立重測。Tasks清單/搜尋/詳情/Refresh與WhatsApp清單/本人聊天載入有局部正向證據；其餘場景不能據此標通過。Group同步425/425 Tasks、120/120工單是2026-10-19快照，今日freshness未確認。當前源碼與已提交新改動不自動等於正式映像。
