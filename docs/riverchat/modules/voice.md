# M10 Voice

### Fenced cleanup rollout

`VOICE_ENGINE_FENCING_V2=true` enables fenced user/admin close and the admission cleanup
scheduler for the single configured `LEAF_TENANT_ID`. It is disabled by default; disabling
it stops automatic admission cleanup but leaves existing v1 voice admission, join, and close
in place. The switch does not convert active sessions to v2 until close is claimed.

Deploy and verify an Engine that supports the complete v2 capability contract before
enabling the switch. The scheduler obtains the configured tenant's server-side credential,
checks the v2 capability response, and refuses cleanup on any capability or connection
failure; it never falls back to the legacy unfenced scheduler. Only admissions already
marked for cleanup or with an abandoned explicit close claim are considered. Expiry by
itself is not evidence that a call has ended, so expiry-only admissions are not cleaned.
Engine media-close confirmation must be verified before an admission is finalized. During
rollout, retain the v1 Engine routes for existing voice sessions; after a session transitions
to v2, the Engine must reject v1 join/close for that session. Multi-tenant scheduler coverage,
Engine deployment, and end-to-end verification require separate confirmation.

For the local native runtime, `voice-compose.yaml` maps the protected release setting
`RIVERCHAT_VOICE_FENCING_V2` to the API switch, defaulting to `false`. The voice overlay
is included only when its CA and network are available. The local proxy and Engine have
independent lifecycles; configuring this switch does not start them or prove cold-start
recovery. Enable it only after the Engine and stored credential pass the v2 capability
check and after legacy-session and concurrent cleanup verification.

複查：2026-10-17。未啟用麥克風、連Engine或測試通話。流程見 [W22](../workflows/chat-access-runtime.md)。

| 子模組 | 頁面與能力 | 實作／接通 | 驗收 |
|---|---|---|---|
| S01 原生語音 | 聊天錄音、Speech STT/TTS設定與播放 | Audio/Input/Speech與後端STT服務存在，provider另配 | 真實錄音/轉文字/播放待驗收 |
| S02 Natural Voice | 聊天選項/按鈕、狀態、caption/End | Provider/session/room與server admission已接線 | 外部Engine/LiveKit實際可用性待驗收 |
| S03 回合/回答綁定 | 語音文字提交原生聊天、回答輸出與取消 | submit/requests/turn/Output、generation binding | 部分文字、重接、錯綁/重播與並發待驗收 |
| S04 設定/日誌 | Group/global開關、Engine配置/test、admission events | voice admin/store/journal已實作 | 角色權與撤銷清理待驗收 |
| S05 收尾 | closing/closed/failed、媒體dispose、server close/reconcile | client lifecycle與server admissions有狀態處理 | 麥克風/房間/Engine確實釋放待驗收 |

## 加入條件與AI

admission要求LEAF身份、Origin、本人conversation、單一READY room與正確Group、Group開關、模型或Agent權限。bootstrap接受openAI或agents的嚴格輸入並建立授權新對話；不能由此宣稱所有endpoint、all-group或背景聊天均支援。

聲音轉為文字使用原生模型/工具/歷史，回答透過既有生成綁定送回播放；語音不增加資料/寫入權。前端state有off/starting/ready/speaking/closing/failed；session另有closed。關閉需client media與server Engine均完成，HTTP請求成功不能代替實際無聲/無麥克風佔用證據。

## API與檔案

Voice router有POST admission、GET admission/:sessionId、POST join/close、GET/POST events；掛載位置以login runtime為準。admin voice有engine/global/groups設定與engine/test；Engine金鑰只由server處理，本輪未讀取。

- [Provider](../../../client/src/voice/Provider.tsx)、[session](../../../client/src/voice/session.ts)、[room](../../../client/src/voice/room.ts)、[Output](../../../client/src/voice/Output.tsx)、[requests](../../../client/src/voice/requests.ts)：前端生命週期與原生回合。
- [http](../../../packages/api/src/voice/http.ts)、[bootstrap](../../../packages/api/src/voice/bootstrap.ts)、[admissions](../../../packages/api/src/voice/admissions.ts)、[client](../../../packages/api/src/voice/client.ts)：准入與Engine契約。
- [admin](../../../packages/api/src/voice/admin.ts)、[settings](../../../packages/api/src/voice/settings.ts)、[credentials](../../../packages/api/src/voice/credentials.ts)、[journal](../../../packages/api/src/voice/journal.ts)。
- [admin route](../../../api/server/routes/admin/voice.js)、[Audio](../../../client/src/components/Audio)、[STTService](../../../api/server/services/Files/Audio/STTService.js)。
- [Voice OpenSpec](../../../openspec/changes/leaf-natural-voice-conversation)、[既有主線報告](../../../openspec/voice-mainline-20261011)：歷史對照，不代替當前通話驗收。

當前已接線但運行配置未查；需同版本全流程通話、失權/切Group、取消、End、網路中斷與資源清理證據。不宣稱毫秒延遲或音訊品質已達標。
