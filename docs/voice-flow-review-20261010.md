# RiverChat / LEAF Voice Engine flow: source-backed review draft

This is an as-read diagram, not an approved redesign or acoustic acceptance result. RiverChat owns browser capture/playback, native submission, SSE forwarding and generation cancellation. Engine owns recognition/endpointing/interruption, external-answer consumption, TTS segmentation and Kokoro. Repeated turns remain in the same connected room; a new request/generation is not a new room.

```mermaid
sequenceDiagram
    actor U as 使用者
    participant B as RiverChat 瀏覽器／SDK
    participant E as LEAF Voice Engine／同一 Room
    participant S as ElevenLabs STT
    participant R as RiverChat 原生 Chat／SSE
    participant L as LLM
    participant K as Kokoro
    Note over B,E: 開始通話：绑定 chat／Group，建立一次 session／Room
    B->>E: WebRTC 麥克風音訊
    Note over U,E: T0 目標：人實際說完；VAD 時刻只是估計
    E->>S: 串流收音供辨識
    S-->>E: 辨識文字
    Note over E: Engine 判斷輪次；ExternalAnswerLLM 是橋介面，不是真實 LLM 供應商
    E->>B: turn.request：request_id＋文字
    B->>R: ask：同一 chat，提交這一輪
    R->>L: 原生 LLM 請求
    R-->>B: 確認 generation＋主回答 part
    B->>E: turn.accepted：generation_ref
    loop LLM 尚未完成，持續輸出
        L-->>R: 新增回答文字
        R-->>B: SSE 主回答增量
        B->>E: answer.delta：只送新增文字＋seq
        Note over B,E: SDK 0.1.7 等待 event.result 接收確認；不是可聽聲音
        Note over E: bridge.receive 先把文字放入 pending queue
        par 收件流程
            E-->>B: await event.result ACK 送出；目前不含 delta seq
        and 回答消費／聲音流程
            Note over E,K: 累積後切段；不是每一 delta 都合成一段
            E->>K: 自訂 tokenizer 輸出文字段，送 TTS
            K-->>E: 合成音訊
            E-->>B: 同一 Room 的 WebRTC 助理音軌
            B-->>U: T1 目標：本輪首個可聽見的 AI 聲音
        end
        opt 任一輪處理／播放期间發生插話取消
            Note over E: LiveKit 語音流程停止當輪播放
            Note over E: bridge.stream finally 清舊 pending 槽
            E->>B: await turn.cancel：舊 request；generation_ref 有值才附
            Note over B: 同步 fence／釋放舊槽，隔離晚到結果
            B->>R: await 取消精確舊 generation
            Note over B,E: 停止播放與 turn.cancel 不是同一事件；同一 Room 留存
        end
    end
    R-->>B: 原生回答完成／持久化結果
    B->>E: 排空新增文字後 answer.completed
    Note over U,E: 下一輪仍使用同一 Room；體感延遲＝T1−T0
    opt 使用者 Off／真實連線故障
        Note over B: abort 啟動流程；stopNative 與 disposeMedia 並行
        B->>R: 取消尚在執行的原生請求
        Note over B: 音軌／SDK cleanup；Room disconnect
        Note over B: 等待舊啟動 settle 後再次 disposeMedia
        B->>R: POST admission/sessionId/close（已有 admission 才做）
        R-->>B: 驗證回應 state=closed 與 session ID
        Note over B,R: 全部清理確認後才恢復原生麥克風入口；失敗仍是失敗
    end
```

## Source evidence

- `client/src/voice/Provider.tsx`: session/room ownership, native requests, failure classification and cleanup.
- `requests.ts`, `submit.ts`, `native.ts`, `turn.ts`: exact native generation/main-answer binding; persisted completion; old-generation cancellation.
- `answer.ts`: single delivery pump, cumulative-to-new-text suffix, ACK-gated delivery and wire byte bounds; not a second TTS tokenizer.
- `vendor/voice/text-bridge/leaf-voice.ts`: SDK 0.1.7 waits for the matching event.result with one outbound event in flight. ACK does not provide delta seq; one outstanding event is required for correlation. It confirms reception, not TTS or playback.
- `room.ts`, `media.ts`: one LiveKit Room and verified agent audio track, playback readiness and resource release.
- Read-only Engine `agent/src/external_agent.py`: ElevenLabs realtime STT, AgentSession interruption/endpointing, StreamAdapter with Kokoro and `BoundedSentenceTokenizer(max_chars=40,min_chars=24)`; incoming queue maxsize 6, ordered consumption including ACK send.
- Read-only Engine `external_answer.py`: turn.request, queued incremental answer consumption, cancelled-stream turn.cancel; ExternalAnswerLLM is a LiveKit bridge interface, not an external model provider.
- Read-only Engine `bounded_sentence_tokenizer.py`: repo-custom tokenizer built with LiveKit tokenizer/Blingfire and StreamAdapter interfaces; not an official Kokoro/LiveKit 40-character default.
- RiverChat `session.ts` and `api.ts`: exact local cleanup sequencing and validated platform close response.

## Questions for joint review

1. Verify exact ordering/overlap of native generation acceptance and SSE first delta, and Engine reception/TTS first segment. Diagram shows intended streaming overlap, not measured evidence that every real turn achieves it.
2. Tokenizer uses Python `len` Unicode character counts, including whitespace/punctuation, not words/tokens/UTF-8 bytes/seconds. When the buffer reaches 40, early splitting searches backwards for whitespace from the last eligible position down to index 24 (index 39 when length is exactly 40; index 40 can be searched when longer). Complete sentences and flush tails may be shorter than 24. Long whitespace-free words/Chinese do not have a guaranteed 40-character upper bound. No parameter adjustment proposed. Do not shorten LLM answers or add a RiverChat segmenter.
3. Identify the first blocked incoming stream/ACK and whether RiverChat local send completion can outpace Engine consumption. Keep queue capacity, all deadlines and segmentation unchanged until measured cause is established.
4. Confirm interruption stops Engine speech and cancels exactly the old native generation without affecting the room or new turn; reject four times then next success remains required.
5. Measure human speech end to actual first audible output for the same turn. VAD speech-end is an estimate; audio-element `playing` or track attachment does not prove each turn's first audible sample. Need per-speech/turn identity and first non-silent audio sample evidence; these traces do not exist yet. The human in this RiverChat thread explicitly reported historical ~2.3s, current ~3s and anticipated ~3.2s on another server. Thus 3.2s is this round's user-provided expectation, not a measured result or a newly assigned long-term Engine goal. Advisor mentions 2.1–2.5s as Engine's existing goal; retain that attribution rather than overwrite the human's current test expectation.
6. Trace must link room/session/request/generation/seq where actually available; capture browser send start/end, Engine reader/ACK/TTS timings without inventing missing timestamps. No transcript/key/ticket logging or per-token console spam.

## Historical observed problem, not assumed cause

User conversation response 12/14/16 is empty; response 20 is truncated. Room c945cf6a job AJ_fLm8qPGtRBQa logs SESSION_CLOSED then transport overloaded shutdown summary. No per-message request correlation was captured, so not all blanks can be attributed to this room or to recognition failure. See `voice-diagnostics-20261010.md` for deployment/test evidence and limitations.

Engine advisor reviewed the first draft and requested the clarifications now incorporated above. ACK and TTS can overlap because synchronous bridge.receive precedes awaited ACK send. Interruption panel is shown inside active processing, but can also occur outside an answer.delta iteration: it is not tied to a specific delta. Current server VAD 0.4s, endpoint min 0.6/max 1.5s and preemptive false were only inspected, not changed; adding those values does not calculate end-to-end latency.

Only documentation changed for this revision. No runtime, Engine parameter or protocol change. Updated diagram still requires joint confirmation and real acoustic acceptance.

## Node audit implementation, 2026-10-10

RiverChat now keeps one answer pump rather than a promise per SSE snapshot; the obsolete 65-pending-snapshot failure is physically removed. First text is retained, subsequent pending snapshots coalesce, and each SDK send still awaits its ACK. A 200-snapshot delayed-acceptance test preserves the exact text. This is not a new TTS segmentation policy.

The requests owner now releases only its exact old slot when answer.completed enters the SDK terminal path; its unsettled promise remains in the existing retiring set for Off cleanup. A regression previously failed with VOICE_TURN_COMPLETED during closure and now passes: inline next turn is admitted and Off waits for the pending old terminal.

19 voice suites / 156 tests pass; scoped production build and image hash inspection pass. These are offline and artifact checks, not ASR/acoustic acceptance. Engine code, parameters and services were not changed. See voice-node-audit-20261010.md for per-node evidence and publication state.
