# M15 MCP Tools 与 Actions

复查：2026-10-17，当前源码；未连接任何MCP服务器、登录OAuth或执行工具。参见 [PMS](pms.md)、[SOP](sop.md)、[Workflow](../workflows/pms-mcp-sop.md)。

## 子模块与页面

| ID | 子模块／呈现 | 代码状态 | 接通与验收 |
|---|---|---|---|
| M15-S01 Server管理 | MCPBuilder侧栏：搜索、列表/卡片、连接状态、Add、配置/管理操作 | 已实现 | MCP_SERVERS权限与资源权限；当前服务器清单未查 |
| M15-S02 连接配置 | BasicInfo、Transport、Connection、Auth、Trust sections | 已实现 | Builder表单提供streamable-http/sse；不能据此推断所有运行时transport均可由UI创建 |
| M15-S03 用户认证 | OAuth对话框、自定义用户变量、状态、取消、重新初始化 | 已实现 | 用户/tenant/服务器绑定、CSRF/session与token storage；真实授权待验收 |
| M15-S04 工具目录 | tools发现、Schema转换、配置generation与缓存publication更新 | 已实现 | 目录存在不代表凭证可用；当前工具总数未知 |
| M15-S05 Agent执行 | 已选择服务器工具装配、调用、结果、批准交互 | 已实现 | 按资源/连接/对应工具政策；不能统称全部有LEAF业务gate |
| M15-S06 Custom Actions | OpenAPI actions与OAuth独立路径 | 已实现框架 | 不是MCP服务器；具体已配置action未查 |
| M15-S07 Authority proof | revision、credential generation、publication/execution fences基础 | 有代码，default-off substrate | authority/README明确现有目录/OAuth/连接/tool-call尚未调用；不得标已启用 |

界面说明来自组件，不是当前部署截图。Trust勾选只是配置交互，不能替代来源权限或每次业务写入批准。连接在线、目录可见、模型已加载和tools/call成功是四个不同证据。

## 两类工具通路

**通用MCP**由registry/config、连接管理、OAuth、目录与缓存服务装配。**LEAF固定适配器**从pms.json/wiki.json构造工具，再由login runtime安装到主Agent；其Group/actor/业务scope检查不能自动套用到任意自定义服务器。

SQL工作资料、WhatsApp只读、Notebook工具也是服务器提供给Agent的工具，但不能据名称直接当作外部MCP服务。SOP提到的工作步骤属于指令/契约，仍须实际调用才能执行。

## API 与相关文件

`/api/mcp` 提供servers GET/POST、servers/:serverName GET/PATCH/DELETE、连接status、OAuth流程、reinitialize及工具读取等入口。路由按USE/CREATE及资源访问检查，不是一个通用无权限代理。`/api/actions`另有OAuth bind/callback流程。

| 文件 | 职责 |
|---|---|
| [MCPBuilderPanel.tsx](../../../client/src/components/SidePanel/MCPBuilder/MCPBuilderPanel.tsx)、[MCPServerDialog](../../../client/src/components/SidePanel/MCPBuilder/MCPServerDialog)、[MCP UI](../../../client/src/components/MCP) | 管理/连接/认证界面 |
| [mcp.js routes](../../../api/server/routes/mcp.js)、[actions.js](../../../api/server/routes/actions.js) | 服务器操作与OAuth路由 |
| [MCPManager.ts](../../../packages/api/src/mcp/MCPManager.ts)、[connection.ts](../../../packages/api/src/mcp/connection.ts)、[UserConnectionManager.ts](../../../packages/api/src/mcp/UserConnectionManager.ts) | 连接生命周期与用户连接 |
| [tools.ts](../../../packages/api/src/mcp/tools.ts)、[toolsChanged.ts](../../../packages/api/src/mcp/toolsChanged.ts)、[catalog](../../../packages/api/src/mcp/catalog)、[registry](../../../packages/api/src/mcp/registry) | 工具发现、缓存/发布与配置 |
| [oauth](../../../packages/api/src/mcp/oauth)、[Tools/mcp.js](../../../api/server/services/Tools/mcp.js) | 认证与运行工具接线 |
| [authority README](../../../packages/api/src/mcp/authority/README.md) | 默认关闭基础设施与后续迁移/fence要求 |
| [initialize.ts](../../../packages/api/src/agents/initialize.ts) | Agent工具装配 |

## 当前验收状态

所有运行连接待验收；未读取任何密钥、私有配置或服务器资料。需逐服务器记录配置来源、连接/用户认证、tools/list版本、模型工具选择、tools/call、失权/凭证轮换、取消与缓存更新。authority proof若后续接入，须以实际调用与gate证据更新，不能仅凭类/README认定部署。Custom Actions另外验收OpenAPI与OAuth，不混记MCP结果。
