# Wiki 來源摘要

以下是 Wiki 研究窗口的唯讀回報摘要，不是逐字引用或原文備份。核對日 2026-09-29；窗口 `01a0e20a-4189-7f30-b76d-144ee2c4efd6`。完整路徑、版本與狀態見 manifest。沒有取得原文 hash，也沒有驗證查閱日以後的更新。

## org-functions

SOP-1.1-MY000001 V1.4，Draft，Effective 2026-07-22，Review In Review／Release Draft。

- §1.1.0.3–4：Position、Level、Role、Reports-To、authority、system access 是不同屬性。
- §1.1.3.4：Role、access、notification 不取代正式 Position／reporting。
- §1.1.5.1.4：相關人員資料需 authorized manager／Admin／HR 確認。
- §1.1.6.1.2：Level 不自動授予批准、財務或系統存取權。
- §1.1.6.3.1–3：AI 使用核准組織資料，不能從姓名、職稱等推測上下級；缺漏與衝突要標示。

## position-levels

SOP-1.1-MY000001-APP-A V1.1，Draft，Effective 2026-07-22。

A.2.4–6 將 Site／Operational Management 列為 L4、Supervisory／Executive／Professional 列為 L5、Operational／Administrative Support 列為 L6。A.2.7 說明職稱本身不決定 Level；A.6.4 明定分類不取代 access control。不可據此給 user3 Level。

## position-mapping

SOP-1.1-MY000001-APP-B V1.1，Draft，Effective 2026-07-22。

B.2 的 mapping 包含 site/property、Position、Level、Reports-To、Operational/Functional Role、effective date/status。B.5 是示例，不是 user3 任職證明。未讀回 user3 的 authoritative active assignment。

## role-mindset

References 的使用者提供文件；查閱回報指出沒有明確 Version／Status／Effective metadata。正文 Purpose 明確說不是 Job Description，也不是 SOP。

- Building／Site Manager：追蹤 owner、期限、pending reason、escalation；Risk → Urgency → Impact → Dependency → Commitment；通知或開工單不是完成；關注重複投訴、設備故障、vendor delay、backlog 等。
- MO Staff：把溝通轉為可追蹤 action，核實事實、分類、明確下一位 owner，不承諾未核准政策或日期，轉交後仍跟進。
- Admin：資料準確、完整、可追溯；涉及金錢、access、approval、個資的异常需升級。
- Technical／Maintenance：記錄 reported、found、done、replaced、test result、current condition、further action；不可只寫 Done；超出能力與授權需升級。
- 沒有獨立 Security role 章節，不可用 MO Staff 取代 Security 職掌。

以上是角色行為參考，不證明某位使用者的性格、能力或實際任職。

## profile-standard

User_Profile_Standard V1.0，Draft，AI operating/template governance。不是實際個人檔案。要求來源可追溯、分類 FACT／PREFERENCE／PATTERN／CONTEXT 與 confidence；禁止 gossip、猜測動機、性格／情緒標籤、以單次事件推定長期模式。

References 的標準與 Kamal 擷取的 `User_Profile/` 必須分開；後者本次沒有讀取。

## work-order

SOP-2.3-MY000001 V1.6，Released，Effective 2026-07-31。

涵蓋現場維修、維護及實體作業。AI dispatch 可考慮 skills、attendance、location、workload、priority、Criticality／RUI／overdue；高風險、安全、法律、財務、住戶爭議與管理敏感事項需 managerial approval。AI draft、內部通知與狀態不代表客戶對外回覆已核准；相關治理指向 SOP-1.29。工單需 owner、期限、證據、RUI、escalation 及審核追溯紀錄，回報記載至少保留三年。

本包没有 RUI 公式、閾值、實際分數或全套批准矩陣，不能自行補算或執行派工。

## security-safety

SOP-2.9-MY000001 V1.0，Released，Effective 2025-10-09。

涵蓋門禁、visitor／contractor access、巡邏、CCTV、incident reporting；credentials 透過核准系統管理，不複製／共用，過期權限撤銷；巡邏需 route／schedule／evidence，事件須即時通報；CCTV 隱私及保存期限受規範。AI 是偵測辅助，不取代人員判斷與治理。

## Skill 索引與未取得內容

已觀察 `Skill/catalog.yaml`、`common-decision-framework.md` 及 bl-001 到 bl-096 索引。候選 bl-040（CCTV 隱私）、055（risk/urgency/escalation）、057（task/owner）、059（closure/reopen）、071（security conduct/patrol）、077（credential loss/deactivation）、091（personal data）僅作查閱入口，不聲稱已讀取或安裝完整 Skill。

下一步應按問題取回所需 Skill 原文與適用 SOP，核對版本、範圍與核准狀態，再建立可執行的 Skill；索引標題本身不足以執行。
