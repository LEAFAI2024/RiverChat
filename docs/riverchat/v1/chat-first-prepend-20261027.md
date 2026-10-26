# P2 首批歷史載入：定位調查與原生量測候選

狀態：原生量測候選已被真實 Chrome 反證，不得單獨整合；同步量測修正已提交，聚焦測試及 client 型別通過，真頁驗收未完成。

本文件是施工進度，不修改 RC-V1-BUILD-001 的原規格，也不代表 P0–P4 完成。

## 後續真頁驗證與根因（2026-10-27）

以下更新取代舊候選的修復判定；下方原始批次結果保留為歷史驗證範圍。

- 現場 D 版本 `4c19c3fb95c094a6c160972b4ca15c750552b491`，實際入口 bundle
  `assets/index.JtvxrW6Z.js`。重新整理首次貼底差距約 0.256px；停止輸入後首次 40→59 載入，
  六個保留訊息仍一起位移約 −227.596px。
- 同一現有可見 Chrome session 的獨立分頁，僅替換小型虛擬列表 Script response，選用與
  `37e1d81c…` 等效的原生量測；六個保留訊息仍位移約 −227.949px。
  因此該候選不是修復，已通知 BB 保持 HOLD。未改服務、登入、資料或其他分頁。
- 保留原量測 callback，以限制筆數的核心分支診斷比對快速載入與分頁內 750ms 網路延遲。
  快例保留列誤差約 +0.096px；慢例重現 −227.596px。
  延遲只施加於測試分頁，不是服務回應時間測量。
- 慢例 row18 首次量測讀取 `itemStart=4678.541950`，但當時 offset 為 `4677.139709`，
  因而判定不補償其 `−227.812492px` 高度差。該 start 落後前一列的 `−265.408649px` 更新；
  快速 RO 批次有提前刷新 layout，未發生漏補償。
- 已讀實際安裝的 virtual-core 3.19.7 與未安裝的上游 3.19.8 原始碼，兩者均只在
  `_resizeBatch.sync` 時於 `resizeItem` 前刷新，不能宣稱升級已修好。
  子代理 Nash 已唯讀覆核同步局部變數的時序與上述數值。
- 現有測試最短列 80px，高於 scrollMargin 56px，漏掉現場 54.6px 的邊界。
  新增 19 列前綴、倒數第二列 54.6px、末列 92.2px、原首列 54.6px 的停止捲動回歸；
  聚焦回歸已執行，確實在錨點斷言失敗：預期 56px、實際 −172px，差 228px；
  列高度與總高度斷言已通過，非前置條件失敗。Jest exit 1（1 failed、29 skipped），
  耗時 8.041 秒；guard 全程 13.362 秒、768MiB old-space、1536MiB Job，
  peak job commit 338,780,160 bytes，來源 pin 一致、Job 結束無程序、cleanup verified。

最小修正已寫入、聚焦測試通過：保留原小數高度量測，在量測 callback 先透過公開 `getTotalSize()`
刷新核心 layout，避免讀到落後位置。不使用私人 API、手動捲動補償或額外計時器。
舊路徑的新增回歸已證明失敗，修正後完整 List suite 30 項通過（exit 0，Jest 20.511 秒）。
同一 guard 界限下全程 31.381 秒，peak job commit 357,220,352 bytes，來源 pin 一致、
cleanup verified、Job 無剩餘程序，收據 `list-compact-green01-result.json`。
子代理確認未見公開刷新路徑的遞迴或直接捲動寫入；未把此單測當作真頁驗收。
之後僅將 callback 註解改為 core cached starts，沒有改變執行邏輯。
接著須跑新版本型別、正常提交、真頁四項、最終提交子代理與整合後驗證。
本次亦移除候選新引入的整數取整測試要求，恢復既有 80.4px 小數量測契約。

新版本完整 client `tsc --noEmit` 第一次在 180 秒期限中止，沒有編譯完成的 exit code 或診斷輸出，
不能稱通過。3072MiB old-space、4096MiB Job 下峰值 2,276,458,496 bytes；來源 pin 一致，
Job 無剩餘程序、cleanup verified。收據 `client-types-compact01-result.json` 保留原失敗；
另準備同記憶體限制、360 秒的獨立後續檢查，依 BB 的 W 重型作業後排程，不修改 tsconfig。

BB 後續將 Host 與 Docker 分開排程，允許立即接續 types→hook。同一源碼的第二次完整
`tsc --noEmit` 已 exit 0，93.159 秒、peak job commit 3,155,025,920 bytes，來源 pin 一致、
cleanup verified、Job 無剩餘程序。沒有改 tsconfig 或擴大記憶體；
收據 `client-types-compact02-result.json`。BB 的 fresh 12GiB 條件在此程序啟動後才抵達，
實測其執行中仍有 13,494MiB，另明標 post-GO，不能冒稱本次已有 pre-GO gate；
後續 hook 和聚焦 runner 均加入 fresh 12GiB pre-GO 檢查。

正常 source commit：`00402f753a5241e9ce8892b2b993d184d8176969`，僅上述兩個源碼路徑。
Git commit 與所有受影響正常 static hooks exit 0，35.172 秒；外層來源 postcheck 因正常
formatter 將 spec 兩個高度斷言換行而 exit 1，保留原收據、不改稱整個 wrapper 通過。
已逐項核對 List 未變、spec 僅排版，並在最終提交重跑完整 30 項：exit 0、Jest 3.467 秒、
guard 5.707 秒、來源 pin 一致、cleanup verified。收據 `list-00402f7-final01-result.json`。
最終 source SHA 的子代理覆核與真頁驗收另列，不以舊候選的結果代替。

Nash 已直接覆核 `00402f753a5241e9ce8892b2b993d184d8176969` 及最終 30 項收據，
source QC 無阻擋項，可交 BB 作受控 Chrome 候選；不是 live 驗收。
因本提交接在原生量測實驗之後，BB 必須原子套用 `37e1d81c…` 與 `00402f753…`，
或採起始 e865→00402 的兩源碼檔完整淨差；不得單獨落入 37，亦不可在舊 callback 尚在時
只加上新 callback，造成重複 `measureElement`。已另外輸出兩源碼檔的淨 patch，
進度文件分開提交，不混入產品程式批次。

服務恢復後本輪 Chrome 已核對 D 的 entry script 與小型 adapter 原始 SHA；但目標 Script 回應
未被診斷截取捕獲，因此沒有套用修正、不算真頁修復驗收。未碰 Document 回應或登入。
本輪三個測試分頁已全部移除並確認消失，CUA kernel 官方 reset；
收據 `fresh-starts-interception-unapplied01.json`。

原始證據：`small-native-settled-refutation01.json`、`core-trace-first-prepend02.json`、
`core-slow-trace-first-prepend03.json`、`core-slow-root-evidence03.json`，均位於本任務 `_records`。
測試分頁皆已關閉，最後一份 `core-slow-cleanup03-final.json` 確認其消失；CUA kernel
已官方 reset，並依 BB 的 F 維護 attempt02 通知保持關閉。120 則直接快取觀察、10,000 則
真頁歷史與記憶體釋放仍未驗收，Lighthouse 未執行。

## 來源與範圍

- 工作樹：`D:\LIN_RD\_worktrees\LibreChat\c-chat-first-prepend-20261027`。
- 分支：`codex/c-chat-first-prepend-20261027`。
- 起始版本：`e8653929014c08deda66ae61571225b0ffe277e6`。
- 獨立程式提交：`37e1d81c76c3287514befc1a4763639cd12e7943`，正常 hook 完成。
- 原始程式範圍：`client/src/components/Chat/Messages/Thread/List.tsx` 與其 `__tests__/List.spec.tsx`。
- 未修改登入、API、Memory、交接、提醒或其他窗口的工作樹。

## 真實缺陷與調查

既有可見 Chrome 聊天室在首次上翻、40 筆擴充為 59 個可見分支節點後，六個保留訊息的座標一起位移約 228px。
將歷史 GET 暫停後，三次量測都停在 `scrollTop = 0` 且座標一致；停止輸入再放行，仍發生位移。
另以頂部導航加 0.2 頁的小幅滾輪重現，故不能只歸因於大幅滾輪。

原版本的 bundle 為 `index.B8ABVmVg.js`。已核對實際載入的虛擬列表核心與 CSS 原生錨定規則。
受控列高度測試四輪分別通過 23、27、27、28 項，但沒有重現真頁缺陷，不能當成修復證據。

## 本批候選修改

`List.tsx` 僅移除自訂 `getBoundingClientRect().height` 量測覆寫，沿用現有
`@tanstack/react-virtual` 3.14.22／`virtual-core` 3.19.7 的原生量測。
預設路徑在同步量測時重用已有尺寸，並以 ResizeObserver 更新；邊框盒尺寸會取整數。
沒有新增手動 `scrollTop` 補償、套件、切換開關或另一套定位流程。

這是待真頁驗證的候選，尚未證明是約 228px 位移的根因或修復。

測試邊界補上首次 observe 的尺寸通知及 `offsetHeight`。子代理指出既有節點變高時可能沒有真正送出
ResizeObserver 通知；因此 growth、取消後 resize、重新貼底測試現在明確送出通知，先驗證核心總高度變化，
再檢查捲動。另加入 80.4px 多列取整與真正貼底 resize 案例。

最終提交前的子代理唯讀複核確認測試已驗證實際 RO delivery 與核心尺寸變化，未發現確定的新 runtime 阻塞。
但複核也指出：多個 frame 後的穩定結果不能排除 RO 到達前的瞬間位移；fractional prepend 的瀏覽器行為仍須實測。
此複核不是實際聊天室驗收。

正常提交後，Nash（`01a1758e-a6b7-7511-a6f3-4f3b9aad29a6`）另直接檢查
`37e1d81c76c3287514befc1a4763639cd12e7943`，確認只有上述兩路徑、locale mock 一致、
末例斷言未弱化、RO 與定位斷言仍保留。結論為可作受控 Chrome 候選、source QC 無阻擋項；
尚無 live 修復證據，不能宣稱已修復。

## 已執行的驗證

所有執行均使用本工作樹由自身 lockfile 安裝的依賴。

| 項目 | 實際命令／封裝 | 結果 |
| --- | --- | --- |
| 候選聚焦測試 | `qa/run-core-tests.ps1 -PacketPath qa/list-native01.json`，Jest `--runInBand --watch=false --runTestsByPath` 指定 `List.spec.tsx` | 29 通過，exit 0，來源 pin 一致，程序清理完成 |
| 提交後聚焦測試 | 同 runner，`qa/list-final01.json`，對應程式提交 `37e1d81c…` | 29 通過，exit 0，4.36 秒，來源 pin 一致，程序清理完成 |
| 共用套件建置 | `npm run build:packages`，`qa/build-packages01.json` | exit 0，23.7 秒，程序清理完成 |
| client 型別 | client 工作目錄執行自身 `node_modules/typescript/bin/tsc --noEmit`，`qa/client-types01.json` | exit 0，97.3 秒，沒有以建置代替型別檢查 |
| 前端建置 | `vite build --outDir D:/LIN_RD/_tmp/LibreChat/c-chat-first-prepend-20261027/frontend-dist --mode production`，`qa/frontend01.json` | exit 0，18.4 秒，輸出位於工作樹外 |
| 可見 Chrome 預覽 | Vite preview `127.0.0.1:33127`，代理既有 API 33090 | 載入 `index.BS88nTWw.js`，但顯示 LEAF access locked，未取得訊息列表，不能算捲動驗收 |

各 runner 的日誌、結果、來源 pin、實測 JSON／圖片及程序清理證據保存在
`D:\LIN_RD\_records\LibreChat\c-chat-first-prepend-20261027`。
`qa` 封裝位於同名 `_tmp` 任務目錄，不屬於產品執行路徑。

型別及兩段 build 對應正常 hook 前的來源 pin；依協調的資源排程沒有重複執行 full tsc／build。
正常 hook 另將 List 的 Tailwind class 順序及 spec 格式調整；spec 的測試按鈕使用既有本地化 key，
最後 keyboard/input 案例將原 helper 斷言直接展開，斷言條件未放寬。上表提交後聚焦測試覆蓋最終程式版本。
預覽 bundle 仍是 hook 前產物，不冒稱已由最終提交重建。

第一次正常 hook 因 spec 的 JSX 字串及 helper-only 斷言 lint 失敗，exit 1，未繞過。
修正後第二次 git commit exit 0，34.6 秒；外層不可變來源檢查因正常 formatter 更動兩檔而 exit 1，
差異已逐項核對，另保存最終 pin 並重跑聚焦測試。兩次程序清理均完成。

第一個依賴安裝嘗試因外部執行封裝的跳脫字元移植錯誤而失敗；npm 子程序未啟動。
原失敗紀錄保留；修正後第二次獨立安裝 exit 0，來源與本地依賴連結均驗證完成。

## 預覽阻塞與清理

獨立預覽埠未能取得有效 LEAF 授權。沒有登出、操作登入、複製 token 或更動授權來繞過阻塞。
預覽程序 session 14183 以 Ctrl+C 停止；exit 1 是有意中止，不是測試成功。
已確認根程序 63648、已知子程序、33127 監聽及本批測試分頁均消失，CUA kernel 已重設。
正式 API／服務 33090 未切換。

## 尚未完成與下一步

1. 由 BB 協調可用的既有授權測試入口或同源受控候選，避免更動登入與權限。
2. 在該候選重測重整、停止輸入後首次上翻、回到底部、失敗後人工重試；記錄保留訊息座標與實際 bundle。
3. 候選若仍位移，撤回此實驗並繼續定位，不把聚焦測試通過改稱修復。
4. 針對最終程式提交完成子代理複核，交 BB 協調受控同源候選及整合後真頁重測。正常 hook 及獨立程式提交已完成。
5. 120 則正文快取、10,000 則正常應用歷史、實際記憶體釋放及 Lighthouse 仍有未驗收項目。

本批不宣告已部署、聊天室已修復，或完整 P2 已通過。
