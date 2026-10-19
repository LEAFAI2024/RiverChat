# M03 登入、Group與對話範圍

複查：2026-10-17；未登入、查帳號或刷新正式權限。流程見 [W21](../workflows/chat-access-runtime.md)。

| 子模組        | 頁面／能力                                      | 實作與接通                                                                   | 驗收                           |
| ------------- | ----------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------ |
| S01 登入/登出 | 登入頁、LEAF身份/session bridge、logout         | /api/auth/leaf/login、logout及native user綁定；loginReady與其他功能ready分開 | 真實身份來源、過期與登出待驗收 |
| S02 Group     | GroupSwitch；single/all-group選擇及最後偏好     | context、room接口與foundation資料                                            | 成員變更/空Group/失權待驗收    |
| S03 對話scope | 新聊天首次綁定、歷史對話取固定room              | conversations store以tenant/user/conversation保存定義                        | 不可變綁定與跨帳號拒絕待驗收   |
| S04 快取/草稿 | 加密本機快取、Drafts、composer與outbox          | AES-GCM與account namespace，drafts/composer API                              | 離線期限、鎖定/重登/重試待驗收 |
| S05 權限刷新  | app/foreground/reconnect/manual/daily/high-risk | bridge/foundation與來源快照、requestId/fence                                 | 真實刷新/撤銷/多副本競態待驗收 |

## 授權與AI

READY房間只代表可用上下文，不授予所有資源或寫入權。主Agent工具的groupId須在當前對話scope，仍要角色feature/action、資源業務權與真實會話。PMS、WhatsApp所有權/公司指派、Wiki動作權不同，不能互相代替。

新對話選Group後首次請求綁定；歷史聊天以server保存的room為準，不因最後偏好改變而重綁。all-group不是把未授權Group合併。來源disabled_only契約按正式解析器處理；不從角色名稱猜權限。

## 快取界線

客戶端收到cacheKey後匯入nonextractable AES-GCM key；密文帶account/document額外資料及隨機IV，key不持久化到React Query。leaf:lock在登出/切帳號前清理key及查詢，跨tab有通知；保留密文不代表另一帳號能讀取。

有限快取可支援已同步資料，但來源撤銷/到期須失效，不能讓cache授權副作用。Foundation快取期限可配置且有上限，未查實際配置，不能宣稱現在固定可離線72小時；沒有本地模型/PWA證據，不能稱完全斷網仍可向雲端聊天。

## 檔案與API

前綴/api/auth/leaf：login、context、conversation/:conversationId、room、sync、logout、composer、composer/move、drafts等。一般refresh不取代獨立high-risk刷新。

- [GroupSwitch](../../../client/src/components/Leaf/GroupSwitch.tsx)、[Drafts](../../../client/src/components/Leaf/Drafts.tsx)、[Leaf client provider](../../../client/src/data-provider/Leaf)：頁面與快取/鎖定。
- [login/http](../../../packages/api/src/leaf/login/http.ts)、[bridge](../../../packages/api/src/leaf/login/bridge.ts)、[client](../../../packages/api/src/leaf/login/client.ts)、[runtime](../../../packages/api/src/leaf/login/runtime.ts)：身份/接口與掛載。
- [conversations](../../../packages/api/src/leaf/login/conversations.ts)、[foundation service](../../../packages/api/src/leaf/foundation/service.ts)、[permissions](../../../packages/api/src/leaf/foundation/permissions.ts)：範圍/刷新/授權。
- [client README](../../../client/src/components/Leaf/README.md)、[access OpenSpec](../../../openspec/changes/leaf-access-foundation)、[login acceptance](../../../openspec/changes/leaf-login-foundation-acceptance)：來源對照。

實作和接線存在，實際來源配置/身份/多tab/離線/權限刷新仍待驗收；不把歷史測試結果當現在運行證據。
