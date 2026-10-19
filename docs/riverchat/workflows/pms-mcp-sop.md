# PMS、MCP Tools 与 SOP Workflow

复查：2026-10-18。依据当前代码，不代表线上验收。模块：[PMS](../modules/pms.md)、[MCP](../modules/mcp.md)、[SOP](../modules/sop.md)。

## W11 通用MCP配置与使用

有MCP管理权限的用户打开Builder→查现有服务器→创建/更新配置→选择transport/auth/trust→按服务器要求完成OAuth或自定义变量→初始化连接→发现工具Schema并更新目录/缓存→Agent选择工具→调用→呈现结果。

失败时区分配置无权、OAuth未完成、连接失败、目录失败与工具执行失败。reinitialize/取消有独立接口；当前未确认任何真实配置服务器。authority proof基础设施默认关闭且未接入当前通路，不能画成已生效步骤。Custom Actions走独立OpenAPI/OAuth流程。

## W12 LEAF固定工具读取/写入

1. 同时启用`LEAF_WORK_ASSISTANT_TOOLS=true`、`LEAF_ALL_MCP_TOOLS=true`并配置`LEAF_WORK_MCP_URL`后，runtime才装配固定PMS/Wiki定义；get_ai_tasks排除。
2. Agent初始化取得res.locals工具；mutation要求原生聊天、批准开关与完整ask配置，动作执行还需实际批准流程。
3. 调用时验证feature/action、官方Schema、会话、对话Group。
4. PMS检查业务read/execute scope并验证资源/actor；Wiki检查LEAF_WIKI动作、凭证与资源，明确受阻工具直接拒绝。
5. 服务器RPC→校验来源结果→AI按来源范围回答；mutation不确定结果交人工核实，不盲重试。

```mermaid
flowchart TD
 A[配置与固定目录] --> B[Agent工具装配]
 B --> C[工具调用与Schema]
 C --> D{角色动作 / 会话 / Group}
 D -->|拒绝| X[明确失败]
 D -->|通过| E{PMS或Wiki}
 E --> P[PMS read/execute与资源actor]
 E --> W[LEAF_WIKI / Token / 资源]
 P --> M{mutation?}
 W --> M
 M -->|是| H[批准机制与实际交互]
 M -->|否| R[RPC]
 H --> R
 R --> O[来源结果或未知写入状态]
```

图中批准为必要条件，实际配置检查与批准交互发生在调用链相应位置，不能把图解释成先发RPC后批准。具体工单UI high-risk刷新另见 [W04](task-work-order.md)。

## W13 SOP发现与修改

读取：选当前Group→sop_list_tree→复制真实path→sop_read_file→带来源回答。写入：先读当前文件/确认目标→角色对应动作与mutation批准→校验数据类型→write/create/delete→检查实际结果。master先list_masters，不能重复创建。远端自动归档/可恢复删除是目录契约，本轮未验证实际恢复效果。

增量索引：get_manifest→保存真实last_seq→changes_since→按远端提示重新全量核对。代码有工具不表示已注册轮询任务，不能宣称自动维护开启。

## W14 SmartIO表单与修改任务

| 目的 | 步骤 | 完成判据／阻挡 |
|---|---|---|
| 读表单 | list_forms→准确thread/form→资源验证→get_form | 返回可验证schema；不猜字段 |
| 提交 | get_form与写入资源验证→Schema验证data→服务器绑定真实user_id→用户批准→submit→核对结果 | RiverChat 本地按live schema拒绝缺少必填字段；远端来源的实际行为未能由origin/main核实。归因不明或schema不匹配拒绝；未知结果不盲重提 |
| 读提交 | list_submissions→准确submission ID→form/Group验证→get_submission | 只返回授权资源 |
| 修改任务 | `completed`：list_tasks→get_task→核实目标form→get_form→批准update_layout→结果核对→批准complete_task；`wontfix`：核实task/form→批准complete_task(status=`wontfix`，建议note说明拒绝原因)，不调用update_layout | `completed` 时layout与task完成是两个写入，须先确认layout成功；`wontfix` 不改layout |
| 裁图生成 | 来源目录有`crop_to_form`定义 | 桥接当前不注册此工具；直接调用以`MCP_TOOL_NOT_ALLOWED`拒绝，因为Group与准确目标资源无法验证 |
| 系统错误 | 来源目录有list/get/resolve_errors定义 | 目录说明标注需要Global Admin scope，桥接当前不注册这些工具；直接调用以`MCP_TOOL_NOT_ALLOWED`拒绝 |

```mermaid
stateDiagram-v2
 [*] --> Discovered
 Discovered --> Verified: 准确ID与资源归属
 Verified --> ReadOnlyResult: READ
 Verified --> AwaitApproval: mutation
 AwaitApproval --> Rejected: 拒绝或失权
 AwaitApproval --> Executing: 获准并通过检查
 Executing --> Confirmed: 明确来源结果
 Executing --> Unknown: 无法确认写入
 Unknown --> HumanReview: 禁止盲重试
```

## 验收记录

每条流程记录构建、配置来源（不写密钥）、工具Schema版本、角色/Group、准确资源、批准与调用结果。优先测试跨Group/角色拒绝、PMS actor与资源、Wiki动作映射、表单截断/归因/Schema、未知写入结果、OAuth取消/轮换与缓存更新。当前均待实际验收；origin/main不含LEAF专用Wiki/PMS目录，远端工具的权威来源契约仍待LEAF MCP文档或live endpoint核验。本轮未启动浏览器、连接远端、生成收费表单或修改业务资料。
