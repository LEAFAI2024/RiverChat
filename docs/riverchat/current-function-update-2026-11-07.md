# RiverChat 现有功能更新快照（2026-11-07）

本页以发行文档基底 96775f3cb2cd5258bc88524b4c9876fd171ac45d 为准，补充统筹提供的最新 33090 回报。它是 M01–M18 既有目录与模块详情的差异快照，不替代[模块目录](module-catalog.md)、[能力矩阵](capability-matrix.md)及[部署验收证据账本](governance/verification-status.md)。

## 当前本机版本

| 项目 | 统筹回报 | 边界 |
|---|---|---|
| API image | sha256:9aa40afebcde2003dd330dabfa395b53b11fae56007bc998722523dfebc62366 | 指定本机 33090；不代表正式生产部署 |
| Source revision | fe0a9f928549492e8d93299d01fabf5fa8f2767a，parent 0596be3b74d3d4aa7c29d5ed44e00d87001254b3 | 统筹称只加入 K 的 Hub 工单探索；本窗口未独立核对 image provenance/diff |
| 服务与路由 | 启动器 RUNTIME_READY、API healthy；/login、/email、/work-orders HTTP 200 | 只证明启动、健康及路由响应，不代表功能完整或 UI/API 同版本验收 |

此前 API image sha256:b1ded761f8086f0a4357b8860371dd0048fa5d9645e093468d8c97adf5652340 / revision 0596be3b74d3d4aa7c29d5ed44e00d87001254b3 保留为同日较早快照，不再作为当前版本。

## 功能变化与状态

| 模块 | 现在可以确认的功能/变化 | 实现、接通与验收状态 |
|---|---|---|
| M05 Work Orders / Hub 探索 | K 在 33090 对 Hillcrest 指定日期查询工单并取得结果 | 一次查询首次返回 INVALID_WORK_SQL，重试后取得结果。统筹查明原因为单一 SELECT 尾部分号被包进子查询，SQLite 拒绝该结构；D3 正在修复，修正版尚未上线。不能把一次重试成功写成 Hub 完整验收 |
| M08 WhatsApp / Agent 边界 | 发行基线说明内置 LEAF Agent 不注册 WhatsApp 账号、聊天、联系人或消息查询工具；用户仍可经已认证页面操作，摘要与点选音讯转录各自独立 | 以发行版 [WhatsApp 专篇](modules/whatsapp.md) 和源码核对为准；不恢复较早目录中已被后续基线撤回的 WhatsApp Agent 查询能力 |
| M01–M18 其他功能 | 模块详情与工作流继续以发行版现存 [Module Catalog](module-catalog.md)、[Capability Matrix](capability-matrix.md) 和各模块专篇为准 | 本次没有重扫全部模块代码，不改变既有实现/接通状态；若无新同版证据，验收标签保持原状 |

## 尚未完成

- P0 正式页面验收：仍待补。
- Email 私人 Memory/MCP：仍待补权限隔离与功能验收。
- Hub 试点：API 中有日期探索候选且一条查询取得结果，但故障修正未上线，试点完整验收未完成。
- SQL 故障修复：D3 正在处理分号被包装为子查询的问题；取得修复提交及部署证据前，不升级接通或验收状态。

本页的 API、SQL 查询及阻塞信息来自 BB NEW 2 于 2026-11-07 的回报，本窗口没有独立操作 33090。既有发行文档关于 WhatsApp Agent 不查询消息的边界继续有效。
