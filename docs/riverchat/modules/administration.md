# M16 管理後台

複查：2026-10-17；只讀原始碼/patch/README，未登入後台、修改權限或刪帳號。流程見 [W23](../workflows/chat-access-runtime.md)。

| 子模組                | 能力／呈現                                                         | 實作與接通狀態                                                     | 驗收                          |
| --------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ----------------------------- |
| S01 使用者/角色/Group | 人員list/search；角色CRUD/permissions/members；Group管理接口       | admin/users僅掛GET list/search，DELETE路由仍註解；角色管理路由已掛 | 配對後台頁面/權限待驗收       |
| S02 功能與設定        | configs、grants、角色feature權                                     | ACCESS_ADMIN再查READ/MANAGE能力；不能靠前端可見性授權              | 設定生效與拒絕待驗收          |
| S03 Skills            | 管理Skill與設定                                                    | /api/admin/skills及patch整合                                       | 實際後台構建待驗收            |
| S04 Voice             | Engine/global/Group設定及test                                      | READ_CONFIGS/MANAGE_CONFIGS；關閉需處理已開admission               | 真實撤銷/清理待驗收           |
| S05 稽核/觀測         | audit-log、insights、langfuse                                      | server index掛載、相關權限路由存在                                 | 來源完整性/敏感資料隔離待驗收 |
| S06 公司WhatsApp      | line/staff目錄、verified identity、指派/交接、migration ledger基礎 | 開關+admin capability+tenant/line驗證，runtime有接線               | 遷移/交接/分析備份閉合待驗收  |

## 後台頁面與服務

後台是獨立admin-panel服務；本倉庫保存配對上游版本/patch與runtime連線契約，不把patch檔存在當成目前運行映像已套用。正式Compose對外3050，API33080，與聊天33090共用配對API。

API先JWT與ACCESS_ADMIN，再按READ_USERS/MANAGE_ROLES等操作能力檢查。某個ADMIN名稱不自動繞過全部feature/業務權；後台修改權限也不代表聊天Agent自動批准PMS動作。

使用者刪除handler有依賴裝配，但route註解，列為未開放，不能因deleteUserById存在稱可由後台刪除。角色/使用者寫入若影響user文件，後續程式變更須遵守auth user cache invalidation規則；本文沒有驗證所有寫入路徑已符合，也不修改相關程式。

## 檔案

- [admin routes](../../../api/server/routes/admin)、[users](../../../api/server/routes/admin/users.js)、[roles](../../../api/server/routes/admin/roles.js)、[auth](../../../api/server/routes/admin/auth.js)：存取與操作入口。
- [admin TS](../../../packages/api/src/admin)、[features](../../../packages/api/src/leaf/features)：handler及本地功能權。
- [admin-panel README](../../../infrastructure/admin-panel/README.md)、[patch目錄](../../../infrastructure/admin-panel)：配對上游與UI整合。
- [company-line admin](../../../packages/api/src/leaf/whatsapp-company-lines/admin.ts)、[voice admin](../../../packages/api/src/voice/admin.ts)、[server掛載](../../../api/server/index.js)。

待驗收目前image/patch與API版本、登入交換、角色能力、跨tenant拒絕、設定刷新、審計與公司交接。後台有接口不代表全部UI已可操作。
