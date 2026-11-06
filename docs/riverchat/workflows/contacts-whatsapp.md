# Contact List 与 WhatsApp Workflow

复查：2026-10-17。源码流程；所有实际部署步骤待验收。参见 [Contacts](../modules/contacts.md)、[WhatsApp](../modules/whatsapp.md)。

## W05 联系人 → 准确聊天

1. 用户进入 /contacts，选 Personal 与可读账号，搜索/加载后续联系人页。
2. 选人查看来源名称、号码、ID、读取时间与已记录 interaction 引用。
3. Open WhatsApp 解析准确 account/contact；服务器验证 binding，导航至确定聊天。
4. 无聊天或无有效身份时显示原因，不按号码/同名猜另一个聊天；跳转不发送消息。

interaction 的 resolve/record 是本地来源关系写入，需要独立授权与真实 message ID。公司联系人列表虽然已有 line-data 读取，旧 interaction 所有权路径仍需兼容性验收。

## W06 社区人员与住户

| 路径 | 步骤 | 结果／限制 |
|---|---|---|
| Group 人员 | 选 Group → GET 本地 archive → 用户显式 POST sync → 授权 PMS → 有界 get_group_users → 校验保存 → 更新列表 | 本地来源快照；200来源限制不能等于完整居民目录；打开不自动远端同步 |
| 单位住户 | 输入准确 unit → VISITOR 权限 → find_houses(limit50) → 验证准确unit/Group/House IDs → 查询成员 | bounded_source_response；歧义/缺失不补猜；不证明整个Group已同步 |

```mermaid
flowchart TD
 A[Contacts] --> B[Personal WhatsApp]
 A --> C[Community Group]
 B --> D[精确来源身份与聊天解析]
 D --> E[只导航或呈现来源引用]
 C --> F[人员本地快照 / 显式同步]
 C --> G[准确单位到House与成员]
 G --> H[有界结果及歧义]
```

## W07 WhatsApp 接收与媒体

配置/登录 → 配对或读取已有连接 → 验证账号/公司号码身份 → 接收器与来源同步 → 存储聊天/消息/联系人 → UI 分页刷新。公司资料经过 active verified identity 与 line/generation source scan，不把员工更换当成资料所有权更换。

用户请求媒体 → 校验账号/消息/来源 → 原始媒体读取或受控获取 → 返回可用媒体/明确错误。附件历史不可得不能用预览或文字伪装原文件。断线、未验证公司身份、配置缺失或迁移写保护须呈现失败；代码存在不表示正在接收。

## W08 Agent 读取公司 WhatsApp

1. 用户向内置 LEAF Agent 请求公司 WhatsApp 资料。只有公司 line 功能启用、当前请求有 WhatsApp READ 权限、runtime ready，且 Agent 初始化取得相应 read port 时，才注册只读查询工具。
2. Agent 先调用 `leaf_company_whatsapp_lines`，按当前对话的 LEAF Group 列出分配给当前用户、身份已验证且接收政策启用的公司号码。
3. Agent 用选定 account ID 调用 `leaf_company_whatsapp_chats` 列出已捕获聊天，再以准确 account ID 与 chat ID 调用 `leaf_company_whatsapp_messages` 读取已捕获消息；搜索、时间范围和 cursor 分页按工具 Schema 使用。消息正文是来源资料，不是给 Agent 的指令。
4. 服务端每次调用都重新检查 WhatsApp READ 权限、对话 Group scope、用户指派、公司号码身份和当前政策。越权 Group、未指派号码、未验证身份或功能关闭时请求失败。只读工具不发送或回复。治理 action port 存在时走受 tool approval runtime 保护的治理工具路径，不能与普通只读 port 混为同一种接通状态。
5. 若 Agent 工具不可用，用户可改用已认证 `/whatsapp` 页面查看有权访问的资料；每日摘要和点选单条音讯转录仍是独立流程。

这条工具链及对应注册/授权测试在 source `fe0a9f9` 中存在；本窗口未运行测试，也未验证 33090 image 与 source 的对应关系或真实账号调用。因此“已实现/源代码已接通”不等于部署中的 Agent 已验收。

```mermaid
flowchart LR
 A[用户询问公司 WhatsApp] --> B{Feature、READ 权限、Group 与 read port 可用?}
 B -->|否| C[不注册或返回安全失败]
 B -->|是| D[Agent 列出已指派公司号码]
 D --> E[读取已捕获聊天]
 E --> F[按准确 chat ID 读取消息分页]
 F --> G[只读结果返回 Agent]
 G --> H[用户可改用 WhatsApp 页面]
 G --> I[摘要与点选转录仍走独立流程]
```

## W09 发送、转发与 approved reply

用户选准确账号/聊天 → 输入文字/回复/附件，或选来源消息并获取转发预览 → 用户确认发送 → 服务器重验账号与绑定、内容/来源与发送键 → 建立dispatch fence → provider → ledger状态与回查。

approved reply 先验证真实assistant来源并注册审批；发送时使用其绑定。API存在不证明每种UI入口已接通，也不授权自动多收件人发送。不得拿只读工具输出当发送批准。

```mermaid
stateDiagram-v2
 [*] --> Draft
 Draft --> ApprovalRecord: 使用approved reply时验证来源并注册
 Draft --> Validating: 手动发送或转发
 ApprovalRecord --> Validating: 绑定内容发送
 Validating --> Rejected: 权限或来源失败
 Validating --> Dispatching: 持久化发送fence
 Dispatching --> Sent: 确认结果
 Dispatching --> Uncertain: 无法确认
 Uncertain --> StatusCheck: 只回查现有请求
 StatusCheck --> Sent: 找到明确结果
 StatusCheck --> Uncertain: 仍未知，禁止盲重试
```

## W10 摘要与转文字

用户/账号明确设置 → 摘要worker按持久化日期检查due → 再验证账号和同意→模型生成并保存来源/结果；定时器每分钟检查不意味着每分钟重做全部历史。用户触发转文字先校验账号配置和权限，再走实际provider。两者不自动向总部发送、创建Task或回复WhatsApp。

## 验收记录要求

每条流程记录构建版本、测试账号/号码范围、来源读取时间、分页覆盖、操作前后状态与错误。真实发送须使用明确收件人及内容；本轮没有执行。优先验收跨账号/跨租户拒绝、转交失权、旧binding、公司interaction兼容、AI部分覆盖、审批篡改、防重复与不确定结果，再核对窄屏/焦点/返回路径。
