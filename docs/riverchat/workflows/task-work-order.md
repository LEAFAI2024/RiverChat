# Task、Subtask 与 Work Order 工作流

复查：2026-10-17。下列为当前源码接线；部署验收均未执行。模块：[Tasks](../modules/tasks.md)、[Subtasks](../modules/subtasks.md)、[Work Orders](../modules/work-orders.md)。

## W01 人员查看工作与关系

1. 登录并选授权 Group，打开 /tasks；TaskIndex 查询账号捕获库。
2. 搜索/分页并检查捕获范围。点击 Task 默认看 Subtasks，Details 看来源字段。
3. 必要时准确 ID 刷新 Task；只更新该记录，不假称枚举全部 Task。
4. 点击正工单 ID 进入引用页；返回准确匹配该 ID 的捕获 Task/Subtask。该 ID 是关联编号，不表示已读取工单明细。工单引用页按当前权限控制；要读 Work Order 实际记录/详情，须另有 `LEAF_WORK_ORDERS READ`。
5. 从保存聊天进入时，可显式关联 Task。服务器校验本人聊天、READY room、包含 Group、当前授权与准确捕获，再写本地关系；不是 PMS 修改。Task 可反查关联聊天。

失败：Group 不可用、ID 不合法、读失败、捕获缺失分别显示；关联不自动创建工作或发送聊天。成功终点：呈现来源资料或保存/删除本地关系。

```mermaid
flowchart TD
 A[登录与明确 Group] --> B[账号捕获 Task 列表]
 B --> C[Task / Subtask]
 C --> D[准确工单 ID 引用查询]
 C --> E[显式聊天关联]
 E --> F{房间 / 所有权 / Group / 权限通过}
 F -->|是| G[保存本地关系]
 F -->|否| H[拒绝并保留错误]
 D --> I[呈现捕获关系与覆盖范围]
```

## W02 同步资料

| 路径 | 触发与步骤 | 成功终点／失败 |
|---|---|---|
| 账号 Group 同步 | POST /work/sync → 授权/ledger → 返回202 runId → 异步 Task/Subtask 与工单分页/详情 → 轮询 runs | 最终 completed/partial/failed 及来源/捕获/失败计数；202 不是完成 |
| 账号准确刷新 | POST /work/capture 指定 Task IDs，或 sync/captured-orders 指定 Group | 仅要求范围的捕获结果；全失败保持明确失败，不代表完整 Group |
| 系统库存 | runtime ready → 配置 LEAF_WORK_MCP_URL → bootstrap → 每分钟查 due Groups → tenant/Group 锁 → 分页 Task/工单 → 准确详情/assignees → 来源校验与 ledger | total 与 active 捕获一致才 complete；partial/failed 保留旧资料并报告 not_established |

系统正常同步间隔12小时，失败/不完整重试5分钟；发现范围来自未撤销成员缓存。来源不可用、total变化、ID/Group/哈希不符、资料不完整不能伪造成功。关闭时停止新增工作、收尾并释放锁；进程崩溃另需过期 ledger 恢复，不能声称有 durable queue。

## W03 AI 查 Task/Subtask/工单

1. 用户在绑定 Group 的聊天提问。
2. AI 调用 leaf_query_local_work_sql，明确 sources 和只读 SELECT。
3. runtime 校验角色 READ、会话、Group、PMS scope；Task/Subtask 与 Work Order 来源分别门禁。Task/Subtask 中的 `work_order_id` 可作为引用编号，但读取工单记录需 `LEAF_WORK_ORDERS READ`；跨来源核验关系需两者皆通过。Assignee 另需 `ASSIGN_USER`。
4. 从系统 active 库存验证来源，导出单次内存 SQLite；worker 限制语句、函数、时间、结果行与字节。
5. 结果返回前再检查身份/权限；附 sourceCompleteness、truncated 和有效引用。
6. AI 根据覆盖范围回答；不把旧数据/部分零记录当成全 Group 当前结论。

```mermaid
flowchart LR
 A[聊天问题] --> B[leaf_query_local_work_sql]
 B --> C{会话 / Group / 来源权限}
 C -->|通过| D[系统库存与来源验证]
 C -->|拒绝| E[明确错误]
 D --> F[单次 SQLite SELECT worker]
 F --> G[复验权限 / 引用 ID]
 G --> H[结果 / 完整性 / 截断]
 H --> I[回答或加入输入框的引用]
```

读取不触发远端 PMS 或业务写入。系统库存不可用则失败，不回退账号旧库。双向工单/Subtask 引用才确认为对应；仅同单位/姓名文本不是确证。

## W04 人员创建/修改/指派工单

1. 在 Work Orders 选 Group，打开 Create 或准确 ID Edit；独立加载分类与候选人员。
2. 用户填写并显式提交。前端发送允许字段；后端 Schema 校验和读取授权。
3. high-risk refresh → 重新取得会话及 FRESH snapshot → 校验操作和本次字段 submit 权限。
4. 远端 adapter 绑定真实 actor、验证 Group/资源/候选人员，调用 PMS。
5. 仅明确成功结果显示已提交；创建得到真实 ID 后才允许继续指派；模式明确 append/replace。
6. 更新对应 UI 查询；系统库存另按同步路径更新，不能假设实时一致。

```mermaid
stateDiagram-v2
 [*] --> Editing
 Editing --> Validating: 用户提交
 Validating --> Rejected: Schema或权限失败
 Validating --> CallingPMS: 刷新及资源检查通过
 CallingPMS --> Confirmed: 明确语义成功
 CallingPMS --> Unknown: 无法确认结果
 Confirmed --> Assigning: 新工单返回真实ID且用户选择指派
 Assigning --> Confirmed: 明确成功
 Assigning --> Unknown: 无法确认结果
 Unknown --> Review: 人工核实来源，禁止盲目重试
```

Agent 通用写入另需 tool approval 与 execute scope；不能复用“用户已在表单提交”推导 AI 批准。没有返回 ID、模糊文字、断线后的未知结果均不猜测下一步。

## 验收清单

- W01：跨账号/Group、READY room、分页、缺失/零ID、关联/取消与返回路径。
- W02：来源总数、重复/变化页、准确详情/assignee、partial/failed、失权、中断和重启。
- W03：真实 Agent 工具调用、SQL 拒绝写入/越界、超时/截断、我的身份、拒绝 assignee、双向关系与引用选择。
- W04：字段与 submit 限制、高风险刷新、actor绑定、明确成功、未知结果不重试、真实ID后指派与缓存更新。

本轮只检查源码与文档；上述项目仍待对应版本实际验收。来源入口见各模块文件映射。
