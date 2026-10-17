# M06 To-Do 與 Recurring

複查：2026-10-17。**一次性To-Do儲存與Recurring Schedule不是同一條執行路徑。** 待辦寫入成功不能稱已排程通知。參見 [Workflow](../workflows/knowledge-follow-up.md)。

| 子模組 | 頁面與功能 | 實作與接通 | 驗收 |
|---|---|---|---|
| S01 個人待辦 | /todos One-time；標題、purpose、時間/時區、建立/編輯、列表分頁 | GET/POST/PATCH /api/todos，owner與revision檢查 | 儲存/顯示待驗收 |
| S02 完成/取消 | active/finished視圖及狀態修改 | 版本控制，running時拒絕編輯；不證明worker曾將記錄設為running | 待驗收 |
| S03 Recurring | 同頁切換SchedulePanel；Agent/指令、頻率/時間、暫停與管理 | 既有Schedule service→durable trigger路徑；獨立Schedule records | 實際自動執行待驗收 |
| S04 執行/喚醒 | wake.ts可準備delivery及source guard | 一次性To-Do沒有production source/enqueue/worker/completion接線；明確未啟用 | 阻擋；不能列為已運作 |

## 一次性儲存邊界

handler建立action=notify_user，輸入是title/purpose/time/timezone，不顯式綁Agent，也不enqueue。wake adapter拒絕notify_user為TODO_WAKE_NOTIFICATION_PATH_UNAVAILABLE；不能改解釋成prepare_content/resume_work。當前沒有已確認的通知收件人/管道/確認收據契約。

owner與ambient tenant處理在handler內；沒有完整production TodoWakeSource的跨副本原子admission，取消/改期不能靠簡單read-then-dispatch宣稱安全。wake.ts不是worker入口，也不證明通知會送達。此結論同時核對wake.integration.md及正式程式引用搜尋。

## Recurring與AI

Recurring沿用Schedule，不從leaf_todos派送。cadence支援hourly/daily/weekdays/weekly/monthly，monthly需1–31；實際日期、next run、錯過處理以Schedule契約為準，不能保證精確秒或停機仍執行。

規則指定Agent/指令並保留每次執行證據；Agent仍需當次來源權限，排程不批准外部發送或PMS寫入。個人待辦時間欄位不代表Agent知道並主動跟進。

## 檔案

- [Todos UI](../../../client/src/components/Leaf/Todos.tsx)、[SchedulePanel](../../../client/src/components/SidePanel/Schedules/SchedulePanel.tsx)、[cadence](../../../client/src/components/SidePanel/Schedules/cadence.ts)。
- [todo route](../../../api/server/routes/todos.js)、[handler](../../../packages/api/src/todo/handlers.ts)、[model](../../../packages/data-schemas/src/models/todo.ts)：一次性紀錄。
- [wake.ts](../../../packages/api/src/todo/wake.ts)、[integration gate](../../../packages/api/src/todo/wake.integration.md)：未啟用的準備/guard契約及阻擋。
- [schedule route](../../../api/server/routes/schedules.js)、[schedules](../../../packages/api/src/schedules)、[trigger service](../../../packages/api/src/agents/triggers/service.ts)：Recurring執行路徑。

參考 [todo foundation](../../../openspec/changes/leaf-todo-foundation)、[recurring](../../../openspec/changes/leaf-todo-recurring)。待驗收一次性CRUD/revision/取消與Schedule真實occurrence/時區/權限；一次性通知在正式接線前保持未接通。本輪沒有建立待辦或排程。
