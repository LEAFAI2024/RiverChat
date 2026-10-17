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

## W08 AI 查 WhatsApp

1. 用户提问；Agent 获得 runtime 安装的只读工具。
2. 个人路径：列本人账号→准确账号聊天→准确聊天消息；公司路径另提交当前对话 Group，并验证当前员工号码指派。
3. 每次服务器检查会话与 READ。聊天搜索只查身份，正文问题使用 messages search/time。
4. 跨聊天时间窗仅个人路径，使用 day/weekStart+utcOffset 或明确ISO界限；检查8页消息与400KiB预算、所有继续游标。
5. AI 按 coverage/分页如实总结，不把未捕获或未读完当无消息，不自动发送或建立Task。

```mermaid
flowchart LR
 A[用户问题] --> B[个人4工具 / 公司3工具]
 B --> C{会话与READ}
 C -->|个人| D[本人账号]
 C -->|公司| E[对话Group + 当前指派]
 D --> F[捕获聊天/消息分页]
 E --> F
 F --> G[覆盖/游标/预算]
 G --> H[有来源与范围的回答]
 C -->|失败| I[明确拒绝]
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
