# RiverChat 系统文档总目录

基础盘点：2026-10-12；Task/Subtask/Work Order 复查：2026-10-17（Asia/Singapore）。来源：当前工作区代码与本地 OpenSpec；包含未提交变更，不代表某个已发布版本。

## 阅读入口

| 文档 | 用途 | 状态 |
|---|---|---|
| [Module Catalog](module-catalog.md) | 模块、Sub Module、页面、相关文件、AI 互动及缺口 | 已建立第一版 |
| [Capability Matrix](capability-matrix.md) | 人与 AI 的读取、修改、执行能力及接通条件 | 已建立第一版 |
| [Tasks](modules/tasks.md)、[Subtasks](modules/subtasks.md)、[Work Orders](modules/work-orders.md) | 详细功能、页面、数据、权限与当前代码接线 | 已补第一批；实际部署待验收 |
| `integrations/` | PMS、Wiki/SOP、MCP 契约与工具目录 | 后续补充，尚未建立 |
| [Task / Work Order Workflow](workflows/task-work-order.md) | 浏览关联、同步、AI SQL、工单写入与失败状态 | 已补第一批；实际流程待验收 |
| `governance/` | 文档维护规则与验收证据索引 | 后续补充，尚未建立 |

## 状态规则

实现、接通、验收分别记录，不使用一个“完成”替代三个判断。

- **已实现**：检查到处理代码；若同时查到入口，会注明页面/API/工具入口。不能据此宣称线上可用。
- **部分实现**：有基础代码，但资料覆盖、流程或集成未闭合。
- **未接通／阻挡**：有定义或代码，但当前路径明确拒绝，或需要尚未确认的连接与权限。
- **延期／预留**：产品已延期，或只有占位入口。
- **待验收**：本轮没有在对应版本执行实际操作验证。旧测试和旧截图只能作历史证据。
- **待核对**：未取得足够证据；不能推断已启用或不存在。

所有模块的当前部署验收均为待验收；本轮没有调用远端业务工具、读取私人消息或查询生产数据库，也没有启动浏览器。

## 资料关系

Task/Subtask 是正式工作资料；Work Order 是工单；To-Do 安排个人跟进与重复执行；Notebook 保存可见笔记；Memory 保存用户/Agent 持续记忆；Skill 指导 AI 工作；SOP 提供程序与参考；MCP Tool 连接真实能力；Capability/权限决定调用是否允许。

LibreChat Project 是聊天组织，LEAF Group 是业务范围，两者不能自动等同。联系人身份、Task 引用与 WhatsApp 聊天只有来源支持的关系才可视为已建立。

Task/Subtask 记录里出现准确的 Work Order ID，只表示该来源记录保存了关联编号，不等于读到了工单明细，也不会授予工单资料权限。读取 Task/Subtask 使用 `LEAF_TASKS READ`；读取 Work Order 记录或明细另需 `LEAF_WORK_ORDERS READ`。跨表核对关系必须同时获准两个来源；指派人资料还需 `ASSIGN_USER` 读取权。当前页面也会按工单权限控制工单引用的显示。

## 文件权责与导航

| 位置 | 职责 |
|---|---|
| [client/src](../../client/src) | 页面、组件、导航与前端请求 |
| [api/server](../../api/server) | 服务入口、路由挂载、旧 JS 包装层 |
| [packages/api/src](../../packages/api/src) | 后台处理、工具适配与业务权限 |
| [packages/data-provider/src](../../packages/data-provider/src) | 共用 API 类型、Schema 与请求契约 |
| [packages/data-schemas/src](../../packages/data-schemas/src) | 数据模型、角色与持久化定义 |
| [skill](../../skill) | 项目部署 Skill；不是本次 Codex 会话的 Skill 目录 |
| [openspec/changes](../../openspec/changes) | 提案、设计、任务、规格与历史验收 |
| [infrastructure](../../infrastructure) / [scripts](../../scripts) | 启停、部署、备份及验证 |

路径应相对于本目录解析；后续维护不移动已有源文件、规格或运行资料。OpenSpec 记录变更意图，本目录记录代码现况；冲突时检查实际入口、处理代码及部署证据，不凭旧任务勾选判断。

## 后续文档编排

优先顺序：Task/Subtask → Work Orders → Contacts → WhatsApp → PMS/MCP/SOP → Skills/Memory → To-Do/Notebook → Voice → 管理与运行。

每份模块详情固定包含：模块 ID、目的、页面呈现、子模块、功能操作、AI 互动、数据来源与完整性、权限、Workflow、文件映射、OpenSpec、失败与限制、验收证据、待处理项。

每份 Workflow 固定包含：触发者、前置条件、步骤、调用工具、读写数据、批准点、成功结果、失败/不确定结果及恢复方式。Skill 描述的目标工作流不自动视为已经接通的运行流程。

模块编号 M01–M18 保持稳定；子模块使用 Mxx-Sxx。新增功能扩充编号，不因目录迁移重新编号。Module Catalog 当前列关键入口和契约，不是所有源文件的完整清单。
