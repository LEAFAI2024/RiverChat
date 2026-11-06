# RiverChat 系统文档总目录

基础盘点：2026-10-12；M01–M17模組文件複查：2026-10-17（Asia/Singapore）。来源：当前工作区代码与本地 OpenSpec；包含未提交变更，不代表某个已发布版本。

## 阅读入口

先看 [服務模組與文件檔案](service-modules-and-files.md)：重新核對使用者貼上的早期摘要，整合M01–M18、服務/檔案位置、AI互動、舊說法修正及待補文件。

| 文档 | 用途 | 状态 |
|---|---|---|
| [Module Catalog](module-catalog.md) | 模块、Sub Module、页面、相关文件、AI 互动及缺口 | 已建立第一版 |
| [Capability Matrix](capability-matrix.md) | 人与 AI 的读取、修改、执行能力及接通条件 | 已建立第一版 |
| [Tasks](modules/tasks.md)、[Subtasks](modules/subtasks.md)、[Work Orders](modules/work-orders.md) | 详细功能、页面、数据、权限与当前代码接线 | 已补工作模块；实际部署待验收 |
| [PMS](modules/pms.md)、[SOP](modules/sop.md)、[MCP](modules/mcp.md) | 整合契約與工具；維持單一模組文件，未另建重複integrations目錄 | 已補；實際接通待驗收 |
| [Task / Work Order Workflow](workflows/task-work-order.md) | 浏览关联、同步、AI SQL、工单写入与失败状态 | 已补第一批；实际流程待验收 |
| [部署與驗收證據帳本](governance/verification-status.md) | 目前部署識別、局部驗收、歷史同步與待補證據 | 2026-10-20統籌/owner回報；非本窗口重測 |
| [多窗口協作規範](governance/multi-agent-collaboration-policy-v1.md) | 本專案窗口的隔離開發、交付、整合與發布責任 | 以已接受整合版本及其確切 commit 為準；不授權服務操作 |

## 状态规则

实现、接通、验收分别记录，不使用一个“完成”替代三个判断。

- **已实现**：检查到处理代码；若同时查到入口，会注明页面/API/工具入口。不能据此宣称线上可用。
- **部分实现**：有基础代码，但资料覆盖、流程或集成未闭合。
- **未接通／阻挡**：有定义或代码，但当前路径明确拒绝，或需要尚未确认的连接与权限。
- **延期／预留**：产品已延期，或只有占位入口。
- **待验收**：本轮没有在对应版本执行实际操作验证。旧测试和旧截图只能作历史证据。
- **待核对**：未取得足够证据；不能推断已启用或不存在。

模組表的待驗收是源碼盤點基準。2026-10-20已取得Tasks及WhatsApp讀取的局部實測回報，見[驗收帳本](governance/verification-status.md)；其餘缺證據項不升級。本窗口沒有調用遠端業務工具、讀取私人消息或生產資料庫，也未啟動瀏覽器。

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

## Contacts / WhatsApp 详细文档（2026-10-17）

- [Contact List](modules/contacts.md)：个人联系人、来源互动、社区人员、单位住户与权限差异。
- [WhatsApp](modules/whatsapp.md)：10个子模块、人工收发、摘要/转录、公司号码与 Agent 存取边界。
- [Contacts / WhatsApp Workflow](workflows/contacts-whatsapp.md)：W05–W10 的联系人、同步、人工收发、Agent 限制与摘要/转录流程。

本节只覆盖联络人及 WhatsApp。2026-10-17 复查时，共享工作区包含并行中的未提交修改；这是当时的工作树快照，不表示目前仍由其他窗口修改。验收仍需绑定实际部署版本。

## WhatsApp Agent 工具现况（2026-10-22 源码核对）

在当前候选源码 `ec4bf5fd839899aaba85f51c24774b0861476a70` 中，内置 LEAF Agent 不再注册 WhatsApp 账号、聊天或消息查询工具；旧请求中残留的 WhatsApp 工具也会被排除。用户仍可在已认证的 WhatsApp 页面读取聊天及手动发送。每日摘要和用户点选音讯后的转录是各自独立的流程，不代表 Agent 可直接查询 WhatsApp 内容。此结论只描述该候选源码，不证明目前运行中的页面/API 已更新；部署与实测证据见[验收帐本](governance/verification-status.md)。

## PMS / MCP / SOP 详细文档（2026-10-17）

- [PMS Capability](modules/pms.md)：业务工具、模块权限、注册条件与专用业务页关系。
- [MCP Tools](modules/mcp.md)：Builder、认证、目录、执行、Actions及默认关闭authority基础。
- [SOP / Wiki / SmartIO](modules/sop.md)：23定义、LEAF_WIKI动作权限、表单归属与明确阻挡。
- [W11–W14](workflows/pms-mcp-sop.md)：配置、调用、SOP维护和表单流程。

本次修正Wiki一律未配置政策的旧结论：当前已有动作授权及RPC条件接线，真实凭证/连接待验收；错误日志与裁图生成仍明确阻挡。

## Skills / Memory / To-Do / Notebook（2026-10-17）

[Skills](modules/skills.md)、[Memory](modules/memory.md)、[To-Do](modules/todos.md)、[Notebook](modules/notebook.md)、[W15–W18](workflows/knowledge-follow-up.md) 已補原始碼詳情。一次性To-Do通知/喚醒未正式接線，不能由Recurring Schedule推定可用。

## 剩餘六領域詳情（2026-10-17；Runtime 狀態於 2026-10-18 更新）

| 模組 | 文件 | 流程 |
|---|---|---|
| M01 AI Chat | [Chat](modules/chat.md) | W19 |
| M02 對話組織 | [Organization](modules/organization.md) | W20 |
| M03 登入與Group | [Access](modules/access.md) | W21 |
| M10 Voice | [Voice](modules/voice.md) | W22 |
| M16 管理後台 | [Administration](modules/administration.md) | W23 |
| M17 Runtime | [Runtime](modules/runtime.md) | W24 |

[W19–W24](workflows/chat-access-runtime.md) 已記錄各入口、權限、結果與失敗處理。M01–M17均已有獨立模組文件（Subtask另有子模組專篇）；M18保持預留/未閉合狀態，不宣稱可用。Runtime 的登入自動啟動於 2026-10-18 設定；冷開機仍待驗收。文件覆蓋不等於所有呼叫路徑已完整追蹤或功能驗收完成。

## 2026-11-07 本机功能更新

[功能更新快照](current-function-update-2026-11-07.md)记录33090当前API版本、Hub日期工单查询的局部结果与失败根因；服务健康及路由200不等于功能验收。M01–M18的既有详细目录、Workflow与历史证据均保留。
