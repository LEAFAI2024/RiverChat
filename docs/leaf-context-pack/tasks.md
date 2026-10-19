# 工作資料與三種視角

版本 2026-09-29.3。以下資料欄位、MCP 回應與同步需求是 2026-09-29 的歷史研究快照；當時唯讀核對 Group 764 的 7 筆任務及回傳的 16 筆子任務，見 [MCP 查證](mcp-task-verification-20260929.md)。

**後續原碼狀態（2026-10-17）：**RiverChat 已有獨立的系統工作庫與 Group 同步 worker，來源及限制見 [`packages/api/src/leaf/work/README.md`](../../packages/api/src/leaf/work/README.md)。該系統庫不是本文件下方所規劃的角色上下文／分析資料包；原碼存在不證明同步器在部署中啟用，也不證明 Group 764 已完成同步。下文的 MCP 欄位、實測筆數與「尚未實作」均只描述 2026-09-29 快照或此上下文包本身。

## 已查證到什麼

| 來源                       | 證據                                                                               | 能說明／不能說明                                                                |
| -------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 遠端 Module MCP tools/list | 2026-09-29，HTTP 200、24 tools，未用 Access Key                                    | 工具與輸入 schema 存在；不證明 business access、Group scope、輸出欄位或完整資料 |
| Live Chatbot task_tools.py | get_task_schema:4590、get_subtask_schema:4642、list_tasks:7008、list_subtasks:7304 | 原始碼有 Group SQL filter、欄位、分頁；不證明目前正式部署使用同版，也未連 DB    |
| 使用者確認的產品分工       | PMS 分析 SOP 與流程，RiverChat 提供工作助理                                        | 作為設計分工，不當作已取得每筆任務分析證據                                      |

本地完整來源路徑見 tasks.json。本輪重新讀正式 catalog，get_ai_tasks 仍只有 status；get_work_orders 仍只有 status／priority／limit，最多 50；沒有明確 Group／分頁契約。get_ai_task_details 已說明提供完整資料庫欄位與指派身分，但最近子任務最多 20 筆，不足以稱為全部子任務。本輪只查使用者 Group 764 截圖上明確列出的 9 個 Task ID；7 筆成功，2059／2058 回覆 not found。沒有採「先抓全部，再本地濾 Group」。

## 核心欄位

| 資料         | 原始碼可見欄位                                                                                                              | 使用注意                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Task         | ai_tasks_id、id_group、name、description、status、priority、entry_date、end_date、assigned_admin                            | end_date 是否 deadline、assigned_admin 是否 owner 尚待核對                                                           |
| Subtask      | public subtask_ref、action、status、approval、priority、risk、complexity、output、step_index、assigned_users、id_work_order | assigned_users 的個人 ID 要與可信任 identity 對應；Group 由 parent Task 核對；internal ai_subtasks_id 不顯示給使用者 |
| 流程參考     | sop_reference、sop_files、error                                                                                             | 保留 PMS 的參考，按需查閱；存在 reference 不證明流程分析已完成                                                       |
| MO／投訴補充 | remarks、action_taken、findings、expected_completion、appointment_details、last_mo_update_at 等                             | 是條件式欄位，只在實際 schema／payload 有值時使用，不補空值成事實                                                    |
| Work Order   | 目前只確認工具輸入與 subtask 的 id_work_order 關聯                                                                          | 未讀輸出，不把 write schema 推定為 read payload                                                                      |

新版文件與實際 payload 已提供 RUI 三項分數、等級、綜合指標、版本與評估證據。7 筆樣本皆有 rui_index；例如 Task 2060 為 156。綜合公式與尺度仍需從評估證據／正式契約核對，不能假設 0–100，也不能把 priority 改名 RUI 或替空值補 0。last_mo_update_at 不是已確認的所有 Task 通用 updated_at。

文件已說明 end_date 為可選目標／結束日期，投訴另有 first_response_due_at 與 resolution_due_at；不能只檢查 end_date 判斷是否缺期限。assigned_admin 是可選管理員 owner，子任務個人指派另在 assigned_users 的 ai_subtasks_users／usertb 內。來源數字 id_house=0 明確表示尚未連結住戶，不能當成一個真實住戶。

## 三種工作視角

| 視角       | 收錄依據                                       | AI 協助                                          |
| ---------- | ---------------------------------------------- | ------------------------------------------------ |
| Actions    | 明確指派給這個人的工作／子任務                 | 今天處理什麼、缺什麼、下一步與待補證據           |
| Follow-ups | 核對過的監督／協調責任，或明確交付的 follow-up | 找 owner、追阻塞／期限、提醒 vendor／團隊進展    |
| Decisions  | 明確交給此人決定的事項，或可信任批准指派       | 整理事實、影響、選項、建議及待審材料；不自行批准 |

以上只是候選工作視角，不是已定案的 category／chat room／folder，沒有實作，也不強制把每筆工作塞進三類。正式分類仍須依更多實際 Task／Work Order 樣本與使用者確認決定。

不能只因 Manager 就把全部 Task 當「我的待辦」或把所有 require_approval 放成他可批准。可看但責任不明的工作，另外列「待釐清責任」，不硬塞進三類。同一 Task 可同時對應多個視角與不同人，不變更 PMS owner。

Manager 模板提供追蹤／協調的工作方式；Technician 模板提供處理／測試紀錄的工作方式。模板不產生 assignment、Reporting line 或工具權限。

## 保存與同步（2026-09-29 設計草稿；不是目前系統工作庫狀態）

此上下文包當時預定 PostgreSQL 主存：work_snapshots、task_records、subtask_records、work_order_records、user_work_relations、analysis_records。這些是設計中的表名，不是目前程式 schema。後續實作的是另一組 `work_system_*` 系統工作庫表；它記錄 Group/來源同步狀態，但不表示本設計的 user_work_relations 或 analysis_records 已實作。snapshot 設計要求保存 tenant／Group／來源、授權依據、擷取時間、頁面完整性與錯誤；原始 payload 和 projection 分開，關聯以 source IDs，不猜 WO ID 或複製其他 Group 的 rows。

所有未解決事項獨立於建立日期取得：pending／inprogress，failed 另列需檢查；未解決子任務與已完成 parent 衝突也應標示，不丟掉。加上未來 14／30 日工作窗口，但只有來源已核對的 scheduled／due 欄位才能做未來或逾期判斷，不能拿 entry_date 冒充預定日。30 日是 rolling window，不是曆月；時間以已核對來源時區處理，日期篩選使用半開區間。

來源有可靠 updated_at／delta cursor 才做增量，否則在授權 scope 內完整分頁重掃並比對實際內容。不能用最近 20 subtasks 或 50 WO 當全量。分頁中的資料可能變動，需一致性 snapshot／水位或校驗；不完整時記為同步失敗，不啟用完整快照，也不據此下結論沒有其他待辦。

App 開啟／回到前景、每日、手動 refresh、reconnect 觸發；對話平常使用已保存有效快照，不每問一次就 call MCP。失敗保留舊快照的歷史身份與最後成功時間，帶日期說明，不冒充 current。消失的 row 可能只是查詢窗口改變，未確認撤回／刪除不做删除。A/B 使用者與多 Group 可見性分開；保存到雲端不代表全員可讀。

## 排序與對話輸出

先呈現來源 priority／RUI（真的提供才用）／核對過的期限／依赖與狀態。AI 建議排序另存推薦、理由、task refs、快照 revision 和模型／prompt 識別，不覆蓋 PMS 原始分數、流程或状态。缺少 urgency／deadline 資料就標明不能判斷，不替它選一個分數。

回答固定有：Group、任務 public ref、目前狀態與來源時間、使用者責任、下一步、資料缺口。未查 SOP 不編造 SOP 引用；特殊規則問題才按該 Group 查。日常未查完整 SOP 仍可整理工作，但拒絕的權限不得繞過。

## 待實作驗收

1. 實際 Group 764 的授權 read 與分頁完整性；跨 Group／user rows 拒絕。
2. 個人 assignment、追蹤責任及 approval authority 來源對應成立；缺漏不推定。
3. 無 SOP 全文仍可做 Task 摘要；特殊規則缺漏只停止該規則相關判斷／操作。
4. 沒 deadline 不算逾期、沒 RUI 不補分數；AI 不覆蓋 PMS priority。
5. 未取得 rows 顯示未取得，不顯示零待辦；不完整子任務／頁面不宣稱全部完成。
6. All Group 比較保留每筆來源 Group 與各自規則；更新失敗、重連與帳號切換正確顯示 scope／快照狀態。

此清單是驗收要求，不是已通過的 runtime 測試。
