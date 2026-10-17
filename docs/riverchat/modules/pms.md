# M13 PMS Capability

复查：2026-10-17（Asia/Singapore），当前共享源码；未读取生产配置或远端 tools/list，未执行业务读写。流程见 [PMS/MCP/SOP Workflow](../workflows/pms-mcp-sop.md)。

## 能力与子模块

PMS Capability 是业务系统可调用能力与权限契约，不是单独的一套聊天页面。用户主要通过 [Tasks](tasks.md)、[Subtasks](subtasks.md)、[Work Orders](work-orders.md)、[Contacts](contacts.md) 与 AI 聊天使用。功能页、模型工具和后台同步是不同入口，不能用其中一条成功证明其他入口已开放。

| ID | 子模块 | 本地目录工具 | 实现／接通状态 |
|---|---|---|---|
| M13-S01 工作资料 | Task详情及来源 Subtasks | get_ai_tasks、get_ai_task_details | 目录有2定义，通用注册排除 get_ai_tasks；Group同步与本地SQL另有路径 |
| M13-S02 人员/分类 | Group角色人员、主/子分类、反馈分类 | get_users_by_group、get_main_category、get_feedback_category、create_category、update_category | 读取和mutation适配已实现；写入独立权限/批准 |
| M13-S03 供应商 | Group供应商、供应商用户 | get_vendors_by_group、get_vendor_users_by_vendor | 已有定义/adapter；按来源验证供应商归属，不猜姓名关系 |
| M13-S04 工单 | Group列表、准确详情、创建/修改 | get_work_orders、create_work_order、update_work_order | 专用UI API与通用工具均有实现；列表分页与full详情不同 |
| M13-S05 工单指派 | 当前/历史assignees、append/replace | get_work_order_assignees、assign_work_order_assignees | 有独立读取/写入权限与候选人员归属检查 |
| M13-S06 设施预约 | 创建/更新预约 | create_facility_booking、update_facility_booking | 使用 MODULE__AMENITIES，不等于Calendar模块接通 |
| M13-S07 本地查询/同步 | 系统库存、Task/Subtask/工单/指派SQL | leaf_query_local_work_sql；同步worker | 是RiverChat本地工具，不在16个PMS远端定义中；本地查询不实时访问PMS |

以上均有源码证据，当前部署和外部调用全部待验收。16是本地契约定义数；不包含社区9读取工具、本地SQL或任意配置MCP工具，也不是当前可调用总数。

## AI 调用与授权

1. runtime 在 `LEAF_WORK_ASSISTANT_TOOLS=true`、`LEAF_ALL_MCP_TOOLS=true` 且配置 `LEAF_WORK_MCP_URL` 时构造远端工具。名称为 `leaf_pms_<remote>`，输入包含明确 groupId 与官方 arguments。
2. 每次检查本地feature/action、Schema、当前对话Group、真实会话；PMS另外通过 foundation.createScope 验证 MODULE__PMS 的 read/execute，预约走 AMENITIES。
3. mutation 要求 leafRemoteWriteApproval。Agent初始化仅在原生 `/api/agents/chat/` 请求、批准配置enabled且ask包含全部remoteWriteNames时设置此条件。它是批准机制配置前提，不是业务动作自动获批。
4. LeafRemoteClient 从服务器身份绑定actor，验证来源Group、资源与官方参数；不允许模型控制目的地址。AJV不自动强制转换类型或填默认值。RPC有15秒超时；写入不自动重试。
5. 正常读取返回来源工具/时间/Group等证据；错误显式返回失败。写入结果不确定不能描述成功或盲重试。专用工单service另有high-risk refresh及字段submit检查，不能混成通用execute路径。

## 资料与呈现边界

AI聊天显示工具调用/批准/结果与文字回答；没有本轮确认的独立“PMS Capability控制台”。工具结果有界，Task/Subtask关系须来源ID，工单准确full详情不意味着历史/附件全覆盖。完整Group统计须系统同步完整性，不靠单次工具结果数量。权限中的模块/feature code不自动映射业务id_category。

## 文件与验收

| 文件 | 职责 |
|---|---|
| [pms.json](../../../packages/api/src/leaf/mcp/pms.json) | 16个工具Schema与工作步骤说明 |
| [tools.ts](../../../packages/api/src/leaf/mcp/tools.ts) | 注册、官方参数校验、actor/资源检查、RPC及响应 |
| [login/runtime.ts](../../../packages/api/src/leaf/login/runtime.ts) | 条件注册、角色/Group/会话与业务scope |
| [initialize.ts](../../../packages/api/src/agents/initialize.ts) | 主Agent装配与批准配置判断 |
| [features/permissions.ts](../../../packages/api/src/leaf/features/permissions.ts)、[foundation/permissions.ts](../../../packages/api/src/leaf/foundation/permissions.ts) | 本地功能权与LEAF来源权限解释 |
| [workorders/service.ts](../../../packages/api/src/leaf/workorders/service.ts)、[workorders/permissions.ts](../../../packages/api/src/leaf/workorders/permissions.ts) | 专用工单的读写与字段授权 |
| [work/system-sync.ts](../../../packages/api/src/leaf/work/system-sync.ts)、[work/assistant-tools.ts](../../../packages/api/src/leaf/work/assistant-tools.ts) | 后台库存与SQL工具 |

待验收：运行开关/endpoint/构建一致性、真实目录与本地Schema一致、读取Group隔离、供应商/工单/指派归属、批准UI与拒绝、execute权、来源变化与超时不确定结果。参考 [注册OpenSpec](../../../openspec/changes/leaf-mcp-skills-registration)；本轮不使用历史测试数量作当前通过证据。
