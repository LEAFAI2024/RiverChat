# M04-S03 Subtasks：功能与关系

复查：2026-10-17。Subtask 归属 [Task](tasks.md)，不另建顶层模块；参见 [Workflow](../workflows/task-work-order.md)。当前实现与接线有源码证据，部署和实际页面均待验收。

## 页面呈现

`/tasks/:groupId/:taskId` 的默认内容展示父 Task 标题、状态、description、Subtask 列表；`?view=details` 切换父 Task 详情，`?subtask=<id>` 在父 Task 内打开子任务详情。不存在的选中 ID 显示 unavailable，不伪造空记录。

列表显示来源存在的 name、description、action、status；详情通过 SourceFields 递归呈现完整返回 payload。来源未提供的字段保持缺失。`subtasks_may_be_truncated` 显示部分捕获提示；“没有已捕获 Subtask”不能自动解读成 PMS 没有子任务。

来源记录可保存准确的 `work_order_id`，但这只是 Subtask → Work Order 的引用编号，不包含 Work Order 的明细或指派人资料；UI 目前只在工单读取权限通过时显示工单引用。null 显示没有引用，非正整数/零显示未解析；正 ID 导向 Task 内的工单引用页。读取完整工单仍需独立 `LEAF_WORK_ORDERS READ`；跨表核验关系需同时获准 Task 与 Work Order 来源，指派资料另需 `ASSIGN_USER`。现有组件没有独立新增、删除、完成或编辑 Subtask 的操作。

## 数据与 AI

| 能力 | 代码现况 | 接通／验收 |
|---|---|---|
| 跟随 Task 捕获并保存来源字段 | 已实现，payload/ID/哈希校验，保留来源顺序及有效 step_index 处理 | 来源与当前库存完整性待验收 |
| Task → Subtask | 本地 UI 以父 Task 资料显示；SQL 有 subtasks.task_id | 已接线；不推断缺失父记录 |
| Subtask → Work Order | 来源 `work_order_id` 是引用编号；读取 Work Order 明细须另有 `LEAF_WORK_ORDERS READ`；SQL 双向验证还需 Work Order.subtask_id 同意 | ID 引用可存在但关系验证未成立；不把 unmatched 当 verified |
| AI 检索/统计 | 请求 SQL tasks source 才开放 subtasks 表 | 角色/Group 门禁，最多 100 结果行；查不到不能证明不存在 |
| 聊天选择引用 | SQL 返回 subtask 种类、真实 ID 与父 Task ID，服务器校验 | 只加入输入框，不执行工作 |
| 正式业务修改 | 本次读取路径未发现可据此宣称可用的修改入口 | 不列为已接通 |

工作关联同时授权 tasks/work_orders 后，workOrderSubtaskLinks 返回 referenced、verified、unmatched；只授权单来源时为 NULL。House ID 的正值可用于查询；零转 SQL NULL。没有完整 House/联系人目录，不能从工单数量推导社区人数或单位总量。

## 相关文件

- [TaskSubtasks.tsx](../../../client/src/components/Leaf/TaskSubtasks.tsx)：列表、详情、URL 参数和工单引用。
- [TaskDetail.tsx](../../../client/src/components/Leaf/TaskDetail.tsx)：SourceFields。
- [payload.ts](../../../packages/api/src/leaf/work/payload.ts)、[store.ts](../../../packages/api/src/leaf/work/store.ts)：来源与捕获验证。
- [system-sync.ts](../../../packages/api/src/leaf/work/system-sync.ts)、[sql-worker.ts](../../../packages/api/src/leaf/work/sql-worker.ts)：系统来源及 SQL 表/关系。
- [sql-references.ts](../../../packages/api/src/leaf/work/sql-references.ts)：可选引用。
- [TaskLinks.tsx](../../../client/src/components/Leaf/WorkOrders/TaskLinks.tsx)：从工单反查账号捕获 Task/Subtask。

待验收：部分来源提示、零/无效 ID、父 Task 不匹配、双向关系不一致、权限变更、深链接返回、移动宽度、SQL 截断及选择引用。没有操作真实业务记录。
