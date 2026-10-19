# RiverChat Voice: 第一階段修正與交付紀錄

日期：2026-10-09。範圍只有「單輪拒絕／取消不能誤關整場」。
這是第一階段離線測試與實際部署紀錄，不是完整修復或真人語音驗收證明。

> **歷史快照（2026-10-09）：** 本文記錄的 vendor 內容、SDK 版本、映像雜湊、容器／服務狀態、連接埠回應及部署結果，只代表當日觀察，不代表目前工作樹或目前部署。2026-10-18 的工作樹檢查顯示目前依賴版本為 0.1.9；目前正式部署版本尚未核實。

## 施工順序與通過標準

1. 本階段：SDK、Provider、requests/native/turn 的輪次生命週期配套。
   必須證明同一 Room 拒絕四輪後第五輪仍可送出答案；舊取消未完成時，
   新輪仍可送出答案；晚到的舊 epoch 不得觸發新輪的 delta/complete/cancel。
2. 下一階段才處理 Off 與音訊資源釋放；不能在未釋放時恢復原生收音。
3. 通話穩定後處理提早出聲。必須用同一 request 的證據串起
   LLM 尚未完成、首段抵達 Engine、交給 Kokoro、瀏覽器開始播放。
   不改 prompt 壓短答案，不在 RiverChat 增設切段器。

Engine 程式、VAD、endpointing、interruption、分段與毫秒參數均未改動。
使用者另行明確授權恢復既有 Engine 後台與 external worker；依原 SOP 啟動，
不是引擎程式修改。沒有建立並行服務，沒有開啟麥克風。
第一階段修正已載入唯一正式 RiverChat 運行映像並重啟。

## 真人體感延遲：量測定義與使用者基準

使用者於 2026-10-09 明確指定主指標為：**使用者說完話，直到聽到 AI
本輪第一個有聲回覆的時間**。不是施工時間、文字出現時間、音軌連接時間、
整篇回答完成時間，也不是整句語音播放完畢時間。

- 使用者提供的舊紀錄：約 2.3 秒；本次未取得原始量測紀錄，不能列為已核對數據。
- 使用者提供的目前版本參考：約 3 秒；本次尚未實測。
- 本次另一台伺服器的預期：約 3.2 秒（3200 ms），是待驗證目標，不是已達成結果。

每輪記錄 room/session、request、generation 的確切關聯，以及下列節點：

| 節點 | 時間定義 | 證據要求 |
|---|---|---|
| 使用者說完 | 最後一個使用者有聲 sample | 不以 STT-final 或 turn.request 代替 |
| 辨識完成 | 本輪 STT-final | Engine 真實事件；目前未取得 |
| 平台收到輪次 | SDK 收到本輪 turn.request | 瀏覽器單調時鐘 |
| LLM 首段 | 平台收到第一個非空新增文字 | 不用完成後歷史快照 |
| 平台送出首段 | 首個 answer.delta 送出／transport 完成 | 與 Engine 收到分開，不能推定已接受 |
| Engine 收到首段 | Engine 本輪 answer.delta 接收事件 | 目前沒有可核對的正常接收 timing log |
| Kokoro 首段音訊 | 本輪 TTS 首個音訊 chunk | 目前沒有可核對的逐輪 timing log |
| 聽到 AI 回話 | 瀏覽器輸出本輪第一個有聲 sample | 長駐 audio 的 playing/track attach 不足以證明 |

主指標使用同一錄音／量測時間軸上的最後使用者有聲 sample 到第一個 AI
有聲 sample；記錄每輪值、樣本數、中位數、P95、最大值及失敗／截音輪數。
使用相同話句、量測起訖和方法比較 before/after。跨伺服器節點未校時時，
不能直接相減；缺失節點標記未量到，不能補零或用其他事件猜補。
只記錄每輪必要摘要，不增加每 token、每 frame 日誌或額外同步網路往返。
這些量測要求不授權更改 Engine 的 VAD、endpointing、interruption、分段或超時。

Engine 窗口目前核對：external worker 是 Windows Python 程序，不是 Docker
容器；舊 worker metadata 不能當存活證據。正常 STT/delta/TTS 逐節點 timing
尚未記錄，因此目前不能宣稱整條聲學延遲已量測，需可信
逐輪音訊證據後驗收。

## 已修改的方法

- `vendor/voice/text-bridge/leaf-voice.ts`：RiverChat-owned vendored SDK 修正。
  使用 event_type/result 成對白名單；送出前記錄 outbound event，避免 ACK
  比 sendText Promise 更早到達。正常 TURN_REJECTED、ANSWER_FAILED 等 ACK
  不是整場故障。本地 terminal intent 與 transport delivered 分開記錄；
  sendText 失敗仍 reject，不把 intent 當 Engine 完成或送達。
- 終止意圖登記時先釋放該 SDK turn 的 admission slot，留下有界 ledger
  核對晚到 ACK；不因舊 sendText 尚未 resolve 而把下一輪判成整場 BUSY。
- 已知 terminal/cancelled request 的 stale/terminal ACK，只有 event_type
  確實曾送出才可以視為晚到結果。僅「見過 requestId」不夠。
- 活躍 request 的 stale/terminal rejection：先隔離該輪並取消其 native
  generation，清理成功後回報 VoiceTurnError；清理失敗仍是整場故障。
- 本地 generation offer 與 Engine acceptance ACK 分離。
  Engine 在接受前取消可不帶 generation，只匹配已知 exact request。
  收到有效 acceptance ACK 後缺少 generation，或帶入不相符 generation，
  都明確拒絕。sendText resolve 不用來推定 Engine 已接受。
- `client/src/voice/requests.ts`：取消同步隔離舊輪、釋放 current slot；
  保留舊輪專屬 start observer，等待真實 server epoch 再取消，不能猜新 epoch。
  close 同時等待仍在途的舊取消。清理及 transport 失敗仍明確回報。
- `client/src/voice/native.ts`：pending observer 按 pane + requestId 保存，
  舊輪清理不刪新輪 observer；native feed/finish 仍按確切 epoch 匹配。
- `client/src/voice/turn.ts`：保留真正 acceptance error；取消引起的在途
  關閉與 transport failure 分開。只將指定輪次、已隔離／清理的錯誤分類為
  turn-scoped；取消失敗不能偽裝正常。acceptanceSent 是 transport send，
  不是 Engine ACK。
- `client/src/voice/Provider.tsx`：VoiceTurnError 顯示與記錄錯誤，但不關 Room；
  未知協議、binding、transport、cleanup 錯誤仍走整場故障路徑。

## 測試證據

命令（在 client）：

```powershell
$env:NODE_OPTIONS='--max-old-space-size=2048'
node ../node_modules/jest/bin/jest.js --runInBand --coverage=false src/voice
```

最後一次退出碼 0：18 suites、134 tests passed。
這些是離線測試；實際 SDK 配合受控 network fixtures，沒有 connect 或 mic。

指定驗收及反例已覆蓋：

- 同 Room 拒絕四輪，接著第五輪 accept/delta/complete 成功。
- 舊輪 start 已知／未知兩種情況，cancel 尚未完成時，新 request 正常發送。
- 舊 epoch 的晚到 feed/finish 不觸發新輪傳送或完成；取消目標仍為舊 epoch。
- ACK 早於 sendText resolve；不能誤判下一輪 BUSY。
- acceptance delivery 尚未完成，Engine 不帶 generation 取消；舊 delivery
  晚到後新輪仍留在同 Room。fixture 分別記錄 attempted send 與 delivered。
- acceptance ACK 後 generation 缺失／不相符：整場拒絕，不鬆綁任意取消。
- 已知 request、但從未送過該 event_type 的 stale ACK：整場拒絕。
- event_type/result 不匹配：整場拒絕。
- 活躍輪次遭 terminal rejection：只取消該 generation，下一輪仍成功。
- 在途本地取消與真正 transport failure 分類；後者不能偽裝正常取消。
- Provider 收到四個 turn-scoped failure 不重連、不釋放 Room，下一輪正常送出。
- 清理失敗、未確認持久化、空答案仍保留失敗，不回報完成。

SDK TypeScript 編譯及最終 client `tsc --noEmit` 均通過，退出碼 0。
不能以測試或型別檢查通過替代執行環境／真人驗收。

## 最終 artifact

- Historical artifact path (the 0.1.6 archive is no longer present in the current worktree): `vendor/voice/leaf-voice-text-bridge-0.1.6.tgz`
- SHA256：`D780AA39E5D2A31BF646A56BC13EC1A20EC89BAB873936E26816B1AA4CB11389`
- At the time of this 2026-10-09 receipt, `client/package.json` and its then-current lockfile pointed to 0.1.6. The current workspace instead pins 0.1.9 in the root `package-lock.json`; this does not establish the deployed version.
- archive SHA512 與 package-lock integrity 一致。
- SDK build dist 與 node_modules 安裝 dist 的 SHA256 一致：
  `9F22482C3C7A3B9DC964421F03835B0796B376A7C208124A3210A9D083AB9365`。
- 0.1.1／0.1.2／0.1.3／0.1.4／0.1.5 舊 SDK 包已實際刪除；不是停用或改名。
  本地 vendor/voice 僅保留 0.1.6。新映像建置先刪除舊 SDK 目錄、舊前端 dist
  與 0.1.1／0.1.2 包，再複製新產物；已在運行容器確認舊包不存在。
  舊不可變映像仍只作部署復原用途，不是正在執行的第二條語音路徑。

## 實際部署及服務恢復

- 基底鎖定原運行映像 `sha256:8dd62746d18a062016f8b6fd18c9f759b1e66aa790705c1f14a89a35b3fb64ad`。
  對照其 2130 個前端／共享產物檔案後，只覆蓋 Provider、requests、native、turn
  四個本次 runtime 檔及 SDK 0.1.6；沒有把共享 dirty checkout 的其他變更一併發布。
- 新不可變映像：`sha256:ef044fd28651b9f643bac705aa055baf21ff921f10297c71e34ec1b6130046d5`。
  使用既有 update-runtime-image.ps1 CAS 更新 pin，再用 root start-leaf-chat.ps1
  啟動；輸出 RUNTIME_READY、退出碼 0，運行 API healthy。
- API／web 配對檢查通過，33080／33090 HTTP 200，HTML SHA256 一致：
  `5a5adc3b23ec40105faad0b6c22b24aba7598ee2dd2933d64166cb5f7795b9d5`。
  運行 SDK 0.1.6、lockfile 及四檔雜湊與凍結建置輸入一致。
- 建置 receipt：`.codex-temp/voice-release-stage1-20261009/receipt.json`。
  前端建置成功；既有 Tailwind ambiguity、vendor eval、chunk size 與 PWA precache
  icon pattern 警告仍存在，不能將整個建置稱為零警告。
- 使用者明確授權後，執行 Engine 原有 admin-service.ps1 的 start、external-start、
  check、external-check，退出碼 0。既有 DB、migration、HTTP readiness、worker
  owned PID、SDK health、leaf-external-voice 註冊通過；沒有改 Engine 設定或程式。
  原有 static collect 的重複路徑提示仍存在，沒有假稱清除。
- Worker launch PID 17200，啟動台北時間 19:27:08；註冊紀錄
  `2026-10-09T11:27:13.239358Z`（台北 19:27:13.239358），agent name
  `leaf-external-voice`。這是服務啟動時間，不是 AI 語音回覆延遲。
- 使用既有可見 Chrome 頁面重載，Hillcrest 舊會話及附件按鈕正常顯示，
  Natural Voice Conversation 顯示 Off、switch=0，原生麥克風存在。
  截圖 `.codex-temp/voice-release-stage1-20261009/ready-off.jpg`。
  沒有建立瀏覽器程序，也沒有開啟麥克風或提交測試訊息。
- Engine 窗口確認目前沒有不改 Engine／不假造 STT 的 live 四次拒絕自動入口；
  現有 harness 是離線測試。四次拒絕 live 與聲學驗收仍標記未測。
  已向使用者請求此次實際麥克風／既有 STT、LLM 配額測試授權；待回覆。
- 上述只證明部署及服務存活；尚未證明同 Room 真實拒絕／取消恢復、完整聲音
  或 3200 ms 體感目標。
- 已嘗試清除本次舊映像抽取的 build 工作副本
  `.codex-temp/voice-build-c49e89bf804243b19185a9588d890923`；執行工具在命令執行前
  拒絕遞迴清除，因此該副本仍存在，不能宣稱所有暫存舊碼都已刪光。
  此副本不在運行路徑；原依賴 junction 及其他窗口暫存目錄均未刪除。

## 未完成與限制

### 新版真人回報：代理仍離房，驗收失敗

使用者新版截圖再次顯示 VOICE_AGENT_DISCONNECTED (media)。本輪服務日誌
核對 Room `ve-78480a8d-c6b1-4ae1-aeee-176d34ddd196`、job
`AJ_r2bK6xsdAqwn`：

- 台北 19:32:48.642：Python agent participant active；19:32:48.666 音軌發布。
- 19:32:59.984：agent 主動 CLIENT_REQUEST_LEAVE，存活 11.343566651 秒；
  同時 job 標為 JS_FAILED，error 為 agent worker left the room。
- 19:32:59.989：JS 瀏覽器才 CLIENT_REQUEST_LEAVE，比 agent 晚 5 ms。
- 根 worker PID 17200 仍存在，其 log 最後停在 19:32:48；未記錄本輪 close reason。

因此可證明 agent 先離房、瀏覽器後清理；不能推定特定協議錯誤、admission
過期或 TTS 失敗就是根因。11.34 秒是 agent 連線生命週期，不是語音延遲。
本窗口另外唯讀查核該 admission：created_at 11:32:47.416548Z、expires_at
12:02:47.416548Z、closed_at 11:33:00.361581Z。到期尚有約半小時，且 DB
關閉比 agent 離房晚約 378 ms，故不是本輪固定 admission 到期或 DB 先關閉。
已檢查 SDK 1.8.2 job lifecycle：正常已連線 entrypoint return 不會自動離房，
不能以加無限等待／keepalive 假修復。真正 shutdown reason 在 SDK DEBUG 訊息，
現有 INFO log 未保存；未授權修改 Engine 設定或程式，不能自行改記錄等級。
初始化另有 152／137 ms SSL context 事件迴圈阻塞警告，尚無證據與離房有因果。
瀏覽器另外記錄 LEAF_COMPOSER_REVISION_CONFLICT，不能在無對時證據下將它
認作代理離房原因。已直接將 room/job/時間順序交 Engine 窗口請教；本窗口
持續負責 RiverChat，不修改 Engine。完整修復與真人驗收仍為失敗／未通過。

- ESLint 的既有缺失依賴 `doctrine@2.1.0` 已從 npm cache 恢復，tarball
  integrity 與 lockfile 一致，未改依賴清單、lint 規則或繞過檢查。
  Provider 的 context/start 已穩定化並補齊 bootstrap effect 依賴；指定九個
  voice source/test 檔 lint --max-warnings 0 通過，沒有 error 或 warning。
- npm 安裝包含 lockfile 機械更新；共享 checkout 的既有變更不 reset、不 stage。
  本次發布已以鎖定基底及限定輸入核對，沒有將整個 dirty tree 當作本項修正。
- Engine 窗口已親自核對 0.1.6 source、hash、installed dist，並另外重跑
  14 項 SDK 測試，退出碼 0；確認 pre-accept cancel 契約阻擋已解除。
  這是 SDK 契約核對，並非代施工或真人聲音驗收。
- 先前受控部署檢查時 Docker CLI 無法連接
  `npipe:////./pipe/dockerDesktopLinuxEngine`，錯誤為找不到指定 pipe。
  當時 context 為 desktop-linux；本機查詢未見 Docker Desktop/backend 進程，
  33080／33090／3050 也未見 listening socket。
  之後使用者明確允許啟動 Docker Desktop；Docker 已啟動並自動恢復原容器。
  隨後完成上述新映像部署及另行授權的既有 Engine 服務恢復。
- 已部署第一階段，尚未真人語音驗收；不能宣稱 VOICE_AGENT_DISCONNECTED 或截音
  的所有成因已排除，也不能宣稱約三秒延遲已達成。
- 約三秒目前只作體感參考。正式 before/after 必須同起訖定義、同量測方法，
  不比較不同節點或不同時鐘的數字。

發布決定：第一階段指定離線測試及實際部署通過；全面修復／語音驗收仍未通過。
後續真人語音驗收不能以綠色單元測試或服務健康檢查取代。

## 最小關閉原因診斷（後續追查）

- 使用者在明確詢問「Engine 窗口只補關閉原因與錯誤摘要，不改語音參數」後
  回覆「繼續」。Engine 窗口已親自讀取本對話核對原始授權。
- Engine 窗口新增 external worker 官方 session error／close 及 JobContext
  shutdown callback 摘要；本窗口唯讀核對 source 與離線測試內容。
  不記錄逐字稿、憑證或 exception payload；未知原因明確遮蔽，不能猜成已知原因。
- Engine 窗口回報 57 項離線測試及 Ruff 通過。這是事件接線與隱私檢查，
  不是真實通話或延遲驗收。部署需先確認沒有活躍房間，只重啟既有 external worker。
- RiverChat 運行映像仍為上述 ef044fd；本輪沒有再次改 RiverChat runtime，
  也沒有調整 Engine 的 VAD、切段、打斷、等待門檻或任何毫秒參數。
- 歷史失敗缺少的 shutdown reason 不能補造；必須取得部署後同一 Room 的新紀錄，
  才能決定真正修正的位置。語音修復與 speech-end→first-audible 延遲仍未通過。
- Engine 窗口確認 list_rooms 沒有 ve- 房間後，只停止 owned external worker
  PID 17200 及其子程序；以既有 external-start／external-check 載入診斷。
  新 PID 191484，台北 19:44:17.3011533 啟動，19:44:19.550577 註冊
  leaf-external-voice（AW_LcnE2WCexDrB）。本窗口另行重跑 external-check，退出碼 0。
- 新日誌 `.runtime/external-worker-1791546257297102400.log`（Engine admin 目錄）
  已記錄 worker 註冊，目前尚無新的真實通話 close／error／shutdown 事件。
  本窗口另行核對 RiverChat API／web 配對仍為 HTTP 200、上述同一 HTML hash。
  原 3200、Docker、admin 未因本次診斷重啟；沒有建立任何瀏覽器程序或自動開麥。

## 2026-10-10 繼續核驗／服務恢復

- 本輪起初 Docker pipe 不存在，未見服務監聽；舊 external worker 已無新的通話
  close/error/shutdown 摘要。舊 log 最後在前一日晚間記錄 LiveKit 連線中斷，
  不能把該基礎服務停止紀錄當作先前單次通話斷線的根因。
- 經本輪執行權限核准，啟動既有 Docker Desktop，執行 root start-leaf-chat.ps1，
  輸出 RUNTIME_READY、退出碼 0；既有 admin-service.ps1 start／external-start／
  external-check 退出碼 0。沒有修改 Engine 程式、設定或毫秒參數。
- 在沙箱外另行核對 owned external worker PID 26648，台北 18:02:09 啟動，
  18:02:14.119434 註冊 leaf-external-voice（AW_9xbiEovRocmq）。
  沙箱內程序清單看不到該 PID，故以沙箱外實查及 wrapper health 為證據。
- Engine external_agent.py SHA256 仍為
  40C96EDBE8B0B417BA7BA519952A243B1558A00F19B854764A8DE82959B31C9A。
  RiverChat pair 檢查 HTTP 200／同一 5a5adc3b HTML hash，部署未再更換。
- 重跑 client/src/voice 範圍：18 suites／134 tests passed，55.122 秒，退出碼 0。
  此時間是離線測試執行時間，不是 speech-end→first-audible 延遲。
- 尚無新真人通話可供對時；沒有開麥、提交付費模型測試或建立瀏覽器程序。
  修復聲學驗收及 3200 ms 目標仍未通過，不能以服務恢復與離線測試替代。

## 2026-10-10 第二輪 VOICE_SUBMISSION_REFUSED 修正

- 使用者回報首輪有聲音，之後顯示 VOICE_SUBMISSION_REFUSED (native)。
  新 Engine 日誌 room ve-3fcc6d1b-1755-4c5f-b818-9904c5c0b9df／job AJ_NHAni8Xyc9F3
  在台北 18:13:40.038996 記錄 participant_disconnected，18:13:58.803516
  job shutdown reason_redacted；不能把隱去的原因猜成特定 Engine 錯誤。
- Source 確認 submitVoiceText 將 ask 明確 false 包成一般 Error；requests catch
  又以一般 VOICE_SUBMISSION_REFUSED 拒絕 started promise。Provider 將該一般
  Error 當整場故障而 close。這是已確認的錯誤範圍分類，不是 VAD／TTS 門檻問題。
- 已實際替換 submit.ts 的一般 Error 為帶 exact requestId 的 VoiceTurnError。
  requests.ts 保留原始例外，只對該明確拒絕在 bridge.reject 成功後結束單輪。
  transport reject 失敗及未知提交例外仍失敗，不吞錯、不聲稱有答案，不自動重送。
  沒有刪除 native ask 的 busy／history／preliminary-parent 等安全拒絕判定。
  ask false 的本輪具體 guard 原因尚未取得，不能斷言是哪個 guard 觸發。
- 回歸包含 Requests＋Provider 真正走四次 ask false→下一 exact generation 完成，
  同一 Room connect 次數仍為 1、mic 次數仍為 1、無 close/dispose；另驗證 transport
  失敗不能降級、原始 submission exception 不被改寫。
- 18 suites／138 tests passed（13.594 秒），TypeScript noEmit 退出碼 0，五個
  修改 source/test 檔 ESLint --max-warnings 0 退出碼 0。首輪 lint 因錯誤 cwd
  找不到 client/client/tsconfig.json；從 repo root 重跑，未改規則或略過檢查。
- 限定 release receipt：.codex-temp/voice-refusal-20261010/receipt.json。
  逐檔核對現行 ef044fd 基底的 2130 檔，僅覆蓋 requests.ts／submit.ts，build
  後確認其他輸入未變，沒有發布共享 checkout 其他變更。前端 build 成功，既有
  ambiguity／chunk／PWA icon 警告保留，沒有宣稱零警告。
- 新映像 sha256:924f0a478f4d64fbe43dfa5aca69542e8ef596feacf340db73dec647f5b4017b；
  CAS update-runtime-image＋root start 輸出 RUNTIME_READY，API healthy。
  API/web HTTP 200，同一 HTML hash 10eed1b93534eb55ef83eedf7031893ab1c0c3cfdd4414b4b414ab7d810ea3d5。
  requests.ts SHA256 d630a3ac2ead4cd7349db2c6d3180ac3ffb928d842e988a61aaca6cf3b4ef4e6；
  submit.ts SHA256 4e16437a7a75d475d81f1bae4b42824fc45414384e66c2feba655c7e89a8df3d。
  運行容器逐檔雜湊吻合。原前端 dist 已在新映像實際刪除後替換，非並行候選路徑。
- Engine 本輪沒有重啟或變更。没有新增／調整任何等待或音訊參數，沒有建立瀏覽器
  程序或開麥。新版真人「第二輪不掉房、後續有完整聲音」與首聲延遲尚待驗收。
