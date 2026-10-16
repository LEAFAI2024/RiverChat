# RiverChat voice idle handling — proposed, not enabled

## Goal

Avoid leaving a paid voice room open after the customer leaves, without interrupting an answer, approval, or tool run. This is a lifecycle feature, not a speech-latency adjustment.

## State and ownership

- RiverChat owns the visible call state and user-facing decision to keep or close its room.
- The existing Engine/LiveKit path owns speech detection, synthesis, and audio delivery. RiverChat must consume its existing speech/activity signals, not add a second VAD or generate audio outside the normal response path.
- A spoken idle check is an ordinary assistant turn through the existing text-to-speech route. If that route is unavailable, do not claim the customer heard the check.

## Proposed sequence

1. Start a 45-second idle interval only when the room is ready, the assistant has finished audible output, there is no pending LLM/tool/approval work, and no customer speech is active. Reset it on real customer speech or new authorized interaction.
2. At 45 seconds of uninterrupted customer silence, ask once, politely, whether the customer wants to continue. Keep the microphone usable during the check. Do not treat the assistant's own audio as customer activity.
3. If the customer responds at any point, remain in the same room, cancel the pending close, and restart the idle interval once the resulting turn and audio finish. If there is still no response 15 seconds after the reminder is audibly delivered, close the room through the existing Off path. The nominal silent interval is 60 seconds; prompt generation or delivery can extend it. Do not close during an in-flight turn.

## Required contract check before implementation

The current RiverChat integration does not expose enough correlated events to safely activate this proposal:

- `room.ts` records LiveKit `ActiveSpeakersChanged` transitions as `local.speech_activity_*` and `agent.audio_activity_*`. These are activity/level observations, not proof of customer speech. When caption ports are supplied, `transcription.ts` consumes `lk.transcription` segments and labels the local participant's segments as `user`; this is transcript text, not a dedicated real-time customer-speech activity/start/end signal in the inspected room/caption path.
- `agent.audio_activity_end`, `benchmark.remote_end`, and answer completion do not establish that a particular reminder has finished playing. The inspected client contract has no request-correlated public playback-finished event.
- The current integration receives turn requests through the existing Engine-to-client path; it does not define a supported client API for starting a proactive turn. Inventing a new `turn.request` or reusing an old request would require an explicit Engine contract. Approval, ongoing tools, pending native generation, interrupted reminder, Off, and late callbacks must be covered by that contract.
- `api.ts` confirms a control-plane close only when the returned session ID matches and state is `closed`; `room.dispose_complete` confirms local cleanup. These do not by themselves prove every media/worker resource is gone.

Before implementation, define the smallest supported proactive-reminder request and a request-correlated playback terminal event with the Engine owner. No Engine change or millisecond parameter change is authorized by this plan.

## Verification before enabling

- Idle-ready room: one prompt requested at 45 seconds, no repeated prompt, then a verified close 15 seconds after that prompt is audible if the customer remains silent.
- Customer speaks before or during the prompt: same-room conversation continues; no close.
- Assistant audio, slow LLM/tool run, or approval pending: no idle prompt or close.
- Disconnected room: no prompt; existing failure handling remains visible.
- Record event timestamps for idle start, prompt requested, first audible prompt, customer reply, and close acknowledgement. Manual browser listening is required before claiming spoken prompt success.

The exact spoken wording and Engine event contract remain open decisions; this document does not activate an idle timer or claim that a spoken reminder can already be produced.
