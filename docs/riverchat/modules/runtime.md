# M17 Runtime

複查：2026-10-18；核對Compose、launcher及五個正式容器；更新restart policy但未重啟/重建容器。已開啟Docker Desktop登入啟動並安裝RiverChat正式登入排程；目前排程執行檔是 `C:\Users\LIN SHIH WEI\AppData\Local\Microsoft\WindowsApps\pwsh.exe`（PowerShell 7 WindowsApps alias），不是Codex快取路徑；冷開機驗收仍待完成。流程見 [W24](../workflows/chat-access-runtime.md)。

| 子模組 | 正式契約與用途 | 實作／接通 | 驗收 |
|---|---|---|---|
| S01 啟停 | start-leaf-chat.ps1委派start-native-runtime.ps1，CheckOnly/Stop與受控合作關閉 | Docker Desktop登入自啟；登入排程以目前使用者、Limited權限呼叫正式launcher；Engine等待5分鐘，任務上限45分鐘 | 排程使用WindowsApps PowerShell 7 alias；冷開機驗收待完成 |
| S02 核心服務 | Compose：api、web gateway、admin-panel、mongodb、leaf-postgres | API33080、web33090、admin3050皆loopback；啟動驗收檢查資料庫/API及web/API配對；Admin頁面健康獨立處理，不觸發整組回退 | 定義不等於正在運行 |
| S03 儲存/配置 | 私有release/api env、librechat.yaml、wacli與既有資料volume/bind | 必要替換、唯讀掛載與來源驗證；不能使用別專案DB/環境 | 實際路徑/權限/資料未查 |
| S04 備份/恢復 | WhatsApp runtime與資料備份契約/腳本 | 有備份及驗證腳本；恢復是獨立證據 | 未備份/還原，不能稱可恢復 |
| S05 發布/日誌 | 不可變映像、配對前端/後台、readyz與發布檢查 | 有release/startup guard、錯誤與rollback相關路徑 | 當前image與整體部署驗收未查 |
| S06 可選服務 | voice compose/proxy、RAG/vector/search/其他可選堆疊 | 與五個核心服務分開；語音由launcher條件處理 | 不自動宣稱全啟用 |

## 啟動及資源政策

Compose定義的五個正式服務使用`restart: unless-stopped`；Windows登入時Docker Desktop自啟，接著RiverChat登入排程用正式launcher等待Engine（最多5分鐘）並跑正常前置檢查、健康檢查及回退路徑。若WSL/Engine啟動失敗，launcher會明確失敗，不會跳過檢查；實際冷開機仍待下次Windows登入驗收。2026-10-18已核實五個正式容器的project/service身分，並將有效restart policy從`always`更新為`unless-stopped`；容器沒有重啟或重建。2026-10-15檢查到的既有容器當時restart policy為`no`，屬歷史執行狀態。Compose未設定每服務memory/CPU上限；API Node heap設定不等於容器或整個專案RAM限額。既有10月15日資源量測是歷史證據，不是本輪測量。RAG/vector/search不在正式五服務堆疊，LEAF PostgreSQL不是舊RAG pgvector DB。

launcher讀取私有release檔與正式Compose，檢查來源/volume/環境等再執行受控變更。Admin頁面不可用不再阻止RiverChat核心啟動；該頁面需獨立檢查，不能因此回退API、web或資料服務。root -Stop不等於可任意殺所有程序；合作關閉需等待worker/receivers並核對結果。Voice條件啟動不代表本輪Engine已連通。文件只記錄流程，不提供已獲部署批准的暗示。

## AI與運行界線

API進程支撐聊天、工具、排程、接收/摘要與系統工作同步；資料服務/worker成功啟動不證明模型或上游PMS可用。readyz可反映局部readiness，不取代登入、消息接收/發送、排程與語音的真實功能驗收。

## 檔案

- [root launcher](../../../start-leaf-chat.ps1)、[native launcher](../../../scripts/start-native-runtime.ps1)、[compose](../../../infrastructure/runtime/compose.yaml)、[runtime README](../../../infrastructure/runtime/README.md)。
- [voice compose](../../../infrastructure/runtime/voice-compose.yaml)、[admin README](../../../infrastructure/admin-panel/README.md)：外部/配對服務。
- [WhatsApp備份契約](../../../infrastructure/runtime/whatsapp-backup.md)、[backup wrapper](../../../scripts/backup-whatsapp-runtime.ps1)、[native backup](../../../scripts/native-whatsapp-backup.ps1)、[verify](../../../scripts/verify-whatsapp-runtime-backup.ps1)。
- [server index](../../../api/server/index.js)、[runtime OpenSpec](../../../openspec/changes/native-runtime-consolidation)、[資源調查](../resource-cap-investigation-2026-10-15.md)、[本機整理](../local-runtime-housekeeping-phase-0-1-2026-10-13.md)。

待驗收當前image/source/配置配對、volume身份、冷啟動、健康、合作關閉、rollback、備份完整性與隔離還原。不得輸出私有env、token或解析後帶密鑰的Compose內容。

## 2026-10-20 部署證據補充

見 [部署與驗收帳本](../governance/verification-status.md)：由統籌/owner提供正式22335映像及局部實測回報，本窗口未獨立重測。Tasks清單/搜尋/詳情/Refresh與WhatsApp清單/本人聊天載入有局部正向證據；其餘場景不能據此標通過。Group同步425/425 Tasks、120/120工單是2026-10-19快照，今日freshness未確認。當前源碼與已提交新改動不自動等於正式映像。
