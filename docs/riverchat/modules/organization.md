# M02 對話組織

複查：2026-10-17，依當前路由與程式；未修改Project、提示詞、書籤或分享設定。流程見 [W20](../workflows/chat-access-runtime.md)。

| 子模組        | 呈現與能力                                              | 實作／接線                                                           | 驗收                               |
| ------------- | ------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------- |
| S01 Projects  | /projects、/projects/:projectId；列表、工作區、聊天分配 | project API的list/create/get/update/delete及assignConversation已掛載 | 擁有權、刪除語意與實際畫面待驗收   |
| S02 Prompts   | /prompts/:promptId、對話框建立、版本相關組件            | prompts API與InlinePromptsView；舊/d/prompts跳轉新入口               | 選取/版本/分享權待驗收             |
| S03 Bookmarks | 側欄書籤及對話組織                                      | Bookmarks組件存在；不等於另一套PMS記錄                               | 實際儲存/導航待驗收                |
| S04 分享      | /share/:shareId；分享連結與設定/API                     | share route、授權/配置/對話讀取等路徑存在                            | 對外可見範圍、撤銷及身份政策待驗收 |

## AI與資料關係

Project是聊天分類，LEAF Group是業務授權範圍；將聊天放進Project不改寫其不可變Group綁定，也不建立PMS Task關係。提示詞提供模型指令，不授予工具或資料權。書籤/分享的存在不證明Agent可搜尋所有他人對話；讀取資料仍需原入口授權。

頁面和互動描述依元件/路由，沒有實際桌面/手機截圖。聊天分享是有外部可見效果的操作，本輪只讀源碼，不建立連結。

## 檔案

- [Projects](../../../client/src/components/Projects)、[projects API](../../../api/server/routes/projects.js)：列表、workspace與聊天分配。
- [Prompts](../../../client/src/components/Prompts)、[prompts API](../../../api/server/routes/prompts.js)、[Dashboard redirects](../../../client/src/routes/Dashboard.tsx)：提示詞及舊入口相容。
- [Bookmarks](../../../client/src/components/Bookmarks)、[Share UI](../../../client/src/components/Share)、[ShareRoute](../../../client/src/routes/ShareRoute.tsx)、[share API](../../../api/server/routes/share.js)。

有實作及路由不代表目前資料/配置已驗收。後續需逐項核實Project刪除與對話保留、提示詞權限/版本、書籤分頁與分享撤銷，不從檔名推定結果。
