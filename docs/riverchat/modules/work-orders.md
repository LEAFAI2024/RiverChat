# M05 Work Orders：功能与页面

复查：2026-10-17。当前工作区源码；未验证运行环境、真实 PMS 响应或执行写入。参见 [Task](tasks.md)、[Subtask](subtasks.md)、[Workflow](../workflows/task-work-order.md)。

## 页面与子模块

| 子模块 | 呈现／行为 | 实现与接通 | 验收 |
|---|---|---|---|
| M05-S01 列表 | `/work-orders`；Group、搜索、状态/优先级、升降序、分页、刷新、Create、来源说明 | 已实现；过滤和页码在取回的有界列表上处理；API 保留 total/hasMore/nextCursor/snapshotAt | 待验收，不宣称 UI 已遍历所有远端游标 |
| M05-S02 详情 | `/work-orders/:groupId/:workOrderId`；标题/内容、日期、状态、优先级、来源与 TaskLinks | 已实现；service.get 验证准确 Group/ID 并返回 completeness=full | 待验收；不再按旧摘要版描述 |
| M05-S03 创建/更新 | 表单、提交中、成功/错误/结果不确定；创建后保存真实 ID 供指派 | 已实现；PMS 来源、字段权限和高风险刷新已接线 | 待验收，无真实写入证据 |
| M05-S04 分类 | 新建主/子分类选项；已有工单分类按支持契约只读 | 独立 categories API 与权限；失败不以成功空选项替代 | 待验收 |
| M05-S05 指派 | 候选人员、选择、明确 append/replace、读取当前指派、提交结果 | 已实现；工单须先保存，候选最多 200 契约；非空正 ID/去重校验 | 待验收，不能猜 raw assignee 字段 |
| M05-S06 TaskLinks | 列表/详情内按准确工单 ID 查看捕获 Task/Subtask，分页与深链接 | 已实现；账号捕获关系 API | 待验收，不等于系统 Group 全量关系 |

列表有 ID、名称、Task links、来源创建者、工作日期、到期日期、状态、优先级与操作列。以上依据 JSX；未截图核对当前实际页面、窄屏或可访问性。

## 读取与三种数据路径

权限边界：读取 Work Order 记录/明细需 `LEAF_WORK_ORDERS READ`。Task/Subtask 里保存的 Work Order ID 只是引用；它不会授予读取目标工单的权限。验证 Task/Subtask 与 Work Order 的关系须同时获准 `LEAF_TASKS READ` 与 `LEAF_WORK_ORDERS READ`；指派人资料另须 `ASSIGN_USER`。没有 Work Order 读取权时，不能把关联编号当成已查到工单内容。

1. **专用 UI API**：直接通过 WorkOrderService → LeafRemoteClient → 配置的 PMS。list 返回 source_limited 及来源分页元数据；准确 detail 返回 full。full 表示该契约详情通过验证，不是所有工单已完整同步，也不证明历史/附件全已取得。
2. **账号捕获工单**：`/work/orders/...` 与 captured-orders 同步服务；只刷新账号已捕获 Task/Subtask 引用的准确工单，不能称全 Group 枚举。
3. **系统 Group 库存**：后台分页发现工单、准确详情及 assignees，保存 active 记录；AI SQL 使用此路径。失败/部分同步仍可保留旧资料，但完整性不得称当前完整。

## 创建、更新与指派

专用 `mutate` 先验证读取权限，再 high-risk refresh，以当前会话重取身份及 FRESH Group snapshot，核对本次版本后调用 authorizeWorkOrderSubmit。检查 MODULE__PMS、工单子模块、操作和本次字段对应 submit 限制；服务器绑定操作者，并验证来源资源归属。UI 提交与 Agent 工具批准是两条入口，不混为一谈。

创建 title 必填；支持字段按 request Schema，更新仅支持 title/content/status/priority/date/due_date，不支持更新分类/附件；日期先后与空更新被拒绝。指派必须明确 append/replace；不支持用空 replace 清空所有人。

来源结果必须是明确语义成功 JSON；任意文字不是成功。传输/响应不能确认时返回 WORK_ORDER_WRITE_OUTCOME_UNKNOWN，前端锁住不确定状态，不能自动重试造成重复。submitted=true 也不能扩大成已经在本地系统库存同步；创建无返回 ID 时不能猜 ID 继续指派。

## AI 互动

- 当前本地工作工具 `leaf_query_local_work_sql` 读取系统库存，支持详情、统计、Task/Subtask 双向连接与准确选择引用。
- assignee 表另外要求 ASSIGN_USER 读取权；is_current_user 从服务器身份计算。assignment_complete=0 是未知，不是未指派。
- PMS 通用工具仍有 get_work_orders、create_work_order、update_work_order、get_work_order_assignees、assign_work_order_assignees 定义；实际注册受配置影响，写入需现有批准与业务授权。不能从专用 UI submit 成功推断 Agent execute 已开放。
- SOP/Skill 给建议不等于工单动作完成；本轮没有测试 AI 调用或远端业务操作。

## API 与文件

专用 API 前缀 `/api/auth/leaf/work-orders`：GET `/:groupId`、GET/PATCH `/:groupId/:workOrderId`、POST `/:groupId`、GET `/:groupId/categories`、GET `/:groupId/users`、GET/PUT `/:groupId/:workOrderId/assignees`。外层 role feature gate 与各业务服务授权都必须通过。

| 文件 | 职责 |
|---|---|
| [index.tsx](../../../client/src/components/Leaf/WorkOrders/index.tsx)、[catalog.ts](../../../client/src/components/Leaf/WorkOrders/catalog.ts) | 列表、详情/表单、指派与显示选项 |
| [TaskLinks.tsx](../../../client/src/components/Leaf/WorkOrders/TaskLinks.tsx) | 反查账号捕获工作 |
| [workorders.ts hooks](../../../client/src/data-provider/Leaf/workorders.ts) | 响应 Schema、会话失效/权限变化缓存清理、mutation |
| [http.ts](../../../packages/api/src/leaf/workorders/http.ts)、[service.ts](../../../packages/api/src/leaf/workorders/service.ts)、[permissions.ts](../../../packages/api/src/leaf/workorders/permissions.ts) | 专用 API、来源解析、写入授权 |
| [shared workorders.ts](../../../packages/data-provider/src/workorders.ts) | 前后端请求/响应契约 |
| [tools.ts](../../../packages/api/src/leaf/mcp/tools.ts)、[pms.json](../../../packages/api/src/leaf/mcp/pms.json) | PMS Schema、远端 actor/资源校验 |
| [work-order-mcp-reader.ts](../../../packages/api/src/leaf/work/work-order-mcp-reader.ts)、[system-sync.ts](../../../packages/api/src/leaf/work/system-sync.ts) | 来源分页、准确 full detail/assignee、系统库存 |

## 验收缺口

需核对：同构建 UI/API/共享包、全量分页与 source total、准确 full detail、字段缺失、Group/身份/失权拒绝、创建/更新/指派明确成功与不确定结果、缓存失效、系统同步后 AI 查询。写入验收应先有明确测试记录与操作范围。

[OpenSpec](../../../openspec/changes/leaf-work-order-workspace) 与 [旧/新来源说明](../../../packages/api/src/leaf/workorders/README.md) 可作比较；早期 summary_only 限制已被当前 service.get 的 full 路径替代。本轮未运行其测试，不引用历史 passing 数为当前验收。
