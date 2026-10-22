# M09 Contact List

复查：2026-10-17（Asia/Singapore）。范围为当日共享工作区源码快照，包含并行中的未提交文件；不代表发布版本或其他窗口目前仍在修改。本轮未连接 PMS、读取私人联系人或操作浏览器。流程见 [Contacts / WhatsApp Workflow](../workflows/contacts-whatsapp.md)。

## Sub Module、呈现与状态

| ID                         | 功能与页面                                                                                                       | 实现     | 接通条件                                                                          | 当前验收                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| M09-S01 WhatsApp 联系人    | `/contacts` Personal 视图；账号选择、搜索、分批 More、来源读取时间、姓名/电话/来源标签                           | 已实现   | WhatsApp 账号可读及 CONTACTS 权限；读取捕获来源，不是完整手机通讯录               | 待验收                                                                     |
| M09-S02 详情与聊天         | 列表选人显示详情；电话、更新时间、来源ID、不同原始姓名、Open WhatsApp                                            | 已实现   | 按准确账号/contact ID 解析聊天；不能按姓名猜接收对象                              | 待验收                                                                     |
| M09-S03 来源与 interaction | 详情有 interaction 引用列表，带 chat/message ID、读取/更多/错误重试；resolve 和 record API                       | 已实现   | tenant/owner/account/JID、来源 binding 及写入权限逐次验证                         | 待验收；不是完整跨渠道互动历史                                             |
| M09-S04 Community 人员     | Community 视图；跟随聊天工作区当前单一 Group（不提供独立 Group 选择器）、人员列表/搜索、详情、来源时间、显式同步 | 已实现   | `LEAF_WORK_MCP_URL`、MODULE__PMS 读取、当前 Group；来源 get_group_users limit=200 | 待验收；room 非 READY 或本地快照不可用时不读取目录；有界结果不等于全部居民 |
| M09-S05 单位住户查询       | Community 中输入准确 unit，呈现 House/住户及 owner/tenant 标志                                                   | 已实现   | resident API 使用 MODULE__VISITOR 读取；先 find_houses 再查成员                   | 待验收；无远端分页完整性证明                                               |
| M09-S06 跨来源身份         | 独立 profile/registry/source reference 基础                                                                      | 部分实现 | WhatsApp 身份与社区人员来源分开；不自动按同名/电话合并                            | 完整跨来源闭合待核对                                                       |

## 页面细节

Personal 用列表/详情双栏；小屏选中详情后隐藏列表，有返回按钮与焦点恢复。搜索切换会清空当前选人，账号切换重置选择；页面分别呈现初次加载、搜索中、无结果、失败与更多数据。详情保留 alias/system_name/full_name/push_name/business_name/first_name 等来源名称，不把 LID 当电话号码。

Community 人员读取聊天工作区当前单一 READY room 的 Group 本地 archive，打开页面不自动刷新远端；同步是独立 POST。没有单一 Group 时须先在聊天工作区设置；room 非 READY 或当前 Group 快照不可用时提示检查/刷新上下文，不发目录请求。Contacts 不提供独立的全 Group 选择器。它与单位住户即时查询不是同一库存，也不自动填入 WhatsApp 收件人。界面说明依据 JSX，窄屏和键盘表现尚未实测。

## 数据与权限

- WhatsApp 联系人列表位于 `/api/auth/leaf/whatsapp/accounts/:accountId/contacts`；准确聊天解析追加 `/:contactId/chat`。公司号码联系人读取在 WhatsApp runtime 中已有 line-scoped 分支，但 Contacts interaction API 仍使用 ownedWhatsAppBinding；不能推断公司联系人全部 interaction 流程已打通。
- Contacts reference API 前缀 `/api/auth/leaf/contacts`：POST `/accounts/:accountId/contacts/:jid/resolve`；GET/POST 同路径 `/interactions`。POST 记录验证的 message ID，不把任意文本当来源消息。
- 社区目录 GET `/groups/:groupId`，POST `/groups/:groupId/sync`；住户 GET `/residents/groups/:groupId`。同为 Contacts 下入口，来源授权分别为 PMS 与 VISITOR，不能互相代替。
- binding/账号/会话在处理时再次核对；失败不能以空列表冒充成功。手机号或姓名相同不是来源身份合并的证据。

## AI 怎么互动

AI 社区读取工具可查单位、成员、Group 角色人员；调用仍受当前聊天 Group 与服务器权限约束。联系人详情中的历史引用不代表模型可不经权限读取所有 WhatsApp 内容。

当前候选源码没有为内置 LEAF Agent 注册 WhatsApp 账号、聊天或消息查询工具。联系人页面可由用户查看捕获到的联系人，并用准确账号与 contact ID 导航到 WhatsApp 聊天；这不会让 Agent 读取该聊天内容。没有从 Contacts 页面确认 Google/手机通讯录接入、完整居民同步、自动身份合并或自动多人发送工作流。

## 文件映射

| 文件                                                                                                                                                                                                                                                                 | 职责                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| [Page.tsx](../../../client/src/components/Leaf/Contacts/Page.tsx)、[Detail.tsx](../../../client/src/components/Leaf/Contacts/Detail.tsx)、[Community.tsx](../../../client/src/components/Leaf/Contacts/Community.tsx)                                                | 账号/Group、列表、详情、来源互动、社区人员与住户 |
| [contacts.ts](../../../client/src/data-provider/Leaf/contacts.ts)、[contactChat.ts](../../../client/src/data-provider/Leaf/contactChat.ts)、[contactReferences.ts](../../../client/src/data-provider/Leaf/contactReferences.ts)                                      | 联系人查询、准确聊天导航、引用请求               |
| [communityContacts.ts](../../../client/src/data-provider/Leaf/communityContacts.ts)、[communityResidents.ts](../../../client/src/data-provider/Leaf/communityResidents.ts)                                                                                           | 两类社区请求与状态                               |
| [http.ts](../../../packages/api/src/leaf/contacts/http.ts)、[service.ts](../../../packages/api/src/leaf/contacts/service.ts)、[registry.ts](../../../packages/api/src/leaf/contacts/registry.ts)、[profiles.ts](../../../packages/api/src/leaf/contacts/profiles.ts) | 来源身份、引用与 interaction 持久化              |
| [runtime.ts](../../../packages/api/src/leaf/contacts/runtime.ts)、[directory.ts](../../../packages/api/src/leaf/contacts/directory.ts)、[archive.ts](../../../packages/api/src/leaf/contacts/archive.ts)                                                             | 社区授权、目录、archive 与显式同步               |
| [resident-http.ts](../../../packages/api/src/leaf/contacts/resident-http.ts)、[residents.ts](../../../packages/api/src/leaf/contacts/residents.ts)                                                                                                                   | 准确单位到住户的有界查询                         |
| [community-tools.ts](../../../packages/api/src/leaf/work/community-tools.ts)、[login/runtime.ts](../../../packages/api/src/leaf/login/runtime.ts)                                                                                                                    | AI 工具与挂载/角色门禁                           |

## 验收与缺口

[Contacts OpenSpec](../../../openspec/changes/leaf-contacts-foundation) 保留历史证据；[居民完整同步问题](../../../openspec/changes/leaf-contacts-foundation/resident-full-sync-mcp-issue.md) 不可用有界查询绕过。待验证当前构建：账号/Group 切换、失权、cursor、姓名来源、无号码/LID、准确聊天跳转、interaction 所有权、社区显式同步、单位歧义、有限覆盖提示，以及公司号码联系人与旧 interaction 路径的兼容性。本轮未运行测试，不引用旧通过数量作为当前验收。
