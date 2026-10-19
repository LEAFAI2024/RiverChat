# M14 SOP、Wiki 与 SmartIO

复查：2026-10-18（Asia/Singapore）。本地wiki.json有23条Wiki目录定义；桥接当前注册19条，另有4条未注册：3条需要当前桥接不提供的Global Admin scope，1条无法验证Group及准确目标资源。origin/main不含LEAF专用目录或实现，无法从该基线核验远端Wiki MCP的权威契约。未枚举真实远端SOP、表单或提交，也未执行读写。流程见 [Workflow](../workflows/pms-mcp-sop.md)。

## 当前实现与接通状态

旧文档的一律 `WIKI_ACCESS_POLICY_NOT_CONFIGURED` 阻挡已不符合当前runtime：现已调用 authorizeWikiRemoteTool，以LEAF_WIKI对应动作授权，再检查当前对话Group、会话、mutation批准，最后进入LeafRemoteClient的Wiki RPC。仍需AI_SOP_MCP_TOKEN；运行开关与endpoint实际值本轮未查，因此只能标**条件接线已实现、真实接通待验收**。

没有本轮确认的独立SOP浏览器页面；用户可经聊天工具结果使用能力，SmartIO返回的schema/HTML或链接是远端资料，不等于RiverChat已实现完整表单编辑器。SOP与部署Skill、Notebook、Memory分别管理。

## 子模块与23条目录定义（当前注册19条）

| ID | 子模块／工具 | 动作与能力 | 当前限制 |
|---|---|---|---|
| M14-S01 | sop_list_tree、sop_read_file | READ：发现准确路径、读取SOP | 凭证/Group/READ；先目录后读取，不能猜路径 |
| M14-S01-W | sop_write_file、sop_create_file、sop_create_folder、sop_delete_file | UPDATE/CREATE/CREATE/DELETE：改写、建文件/目录、远端可恢复删除 | mutation批准；写YAML的data需对象，其他文件需字符串；master删除保护按远端契约 |
| M14-S02 | sop_list_masters、sop_create_master | READ/CREATE：发现与建立master类型 | 先查真实类型，不凭空假设master内容 |
| M14-S03 | sop_get_manifest、sop_changes_since | READ：文件清单、hash/time/seq、增量变化 | 没有证据证明后台索引/轮询已启用 |
| M14-S04 | sop_list_errors、sop_get_error、sop_resolve_error | READ/READ/UPDATE：错误与处理 | 目录有定义但未注册；目录说明标注需要Global Admin scope，当前Group桥接不提供该scope。直接调用会以 `MCP_TOOL_NOT_ALLOWED` 拒绝 |
| M14-S05-G | sop_smartio_crop_to_form | CREATE：按裁图生成表单 | 目录有定义但未注册；目录说明记录的来源契约无法验证Group及准确目标资源，直接调用会以 `MCP_TOOL_NOT_ALLOWED` 拒绝 |
| M14-S05 | sop_smartio_list_forms、sop_smartio_get_form | READ：表单列表、schema、HTML资料 | Group/准确thread+form归属验证 |
| M14-S06 | sop_smartio_submit_form | CREATE：schema校验后提交 | mutation批准、资源可写验证、服务器绑定user_id；不接受未验证email/subgroup/artifact归因 |
| M14-S06-R | sop_smartio_list_submissions、sop_smartio_get_submission | READ：列举/读取提交 | 参数成对、submission/form/Group归属校验 |
| M14-S07 | sop_smartio_list_tasks、sop_smartio_get_task、sop_smartio_update_form_layout、sop_smartio_complete_task | READ/READ/UPDATE/UPDATE：发现表单修改任务、读、改layout、完成 | 以Group表单对与真实task归属核实；不是PMS Task/Subtask |

所有非明确阻挡项也仍是待实际接通/验收，不宣称远端能力可用。工具名称在Agent加 `leaf_` 前缀。

## 权限与资源校验

wikiToolActions显式映射READ/CREATE/UPDATE/DELETE，目录和映射不一致启动即拒绝。LEAF_WIKI需要USE及对应动作；不用PMS权限替代。runtime先校验groupId属于对话scope，LeafRemoteClient按本地Wiki目录schema绑定group_id并拒绝冲突。

SmartIO准确资源调用有额外preflight：表单必须属于Group，写入先读真实schema；提交用AJV禁类型强转/默认值，缺少live schema必填值会在本地拒绝。来源端在缺少必填值时究竟接受并标记或拒绝，无法从origin/main核验（其中没有LEAF Wiki MCP目录）；不把本地校验推断成远端行为。task先读取准确task再验证thread/form；列表结果核对归属。Group表单发现有500上限，无法确认覆盖时拒绝，不把截断清单当完整授权依据。

写入仍须批准配置与交互，不因角色允许UPDATE就自动执行。RPC目的地与凭证由服务器配置，15秒超时；返回错误或未知写入结果保留失败/不确定状态，不自动重试。来源错误日志与裁图生成的两项阻挡不能通过前端按钮或模型更名绕过。

## 文件与验收

| 文件 | 职责 |
|---|---|
| [wiki.json](../../../packages/api/src/leaf/mcp/wiki.json) | 23条本地Wiki工具目录定义及路径/ID发现规则；不是origin/main中的远端权威契约 |
| [tools.ts](../../../packages/api/src/leaf/mcp/tools.ts) | wikiToolActions、Schema、RPC、表单/提交/task资源验证与阻挡 |
| [runtime.ts](../../../packages/api/src/leaf/login/runtime.ts)、[initialize.ts](../../../packages/api/src/agents/initialize.ts) | 条件注册、会话/Group/LEAF_WIKI与批准装配 |
| [feature permissions](../../../packages/api/src/leaf/features/permissions.ts)、[工具批准UI](../../../client/src/components/Chat/Messages/Content/ToolApproval.tsx) | 角色动作检查与通用批准交互 |
| [注册OpenSpec](../../../openspec/changes/leaf-mcp-skills-registration) | 历史范围、集成意图及验收记录 |

待验收：实际凭证/endpoint与角色块、SOP真实路径读写、Group隔离、真实表单schema/提交归因、task归属、500上限拒绝、批准变化与未知结果。来源端缺少必填字段时的实际接受/标记行为未能由origin/main核实；本地桥接会按live schema拒绝。禁止将尚未执行的远端动作标成功；本轮未连接远端、提交表单或更改SOP。定向测试 `packages/api/src/leaf/mcp/tools.spec.ts`：308/308通过（2026-10-18）；此结果不代表远端验收。
