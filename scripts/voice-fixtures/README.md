# Audio fixtures for the formal RiverChat call

These WAV files are synthetic test input, not a browser test page or a fixed AI reply.
`sequence.wav` contains three unchanged copies of `input.wav`, separated by explicit silence.
`sequence.json` records file hashes and speech offsets; `sequence.test.mjs` verifies the bytes.

In the existing visible development RiverChat chat tab, load the retained test
conversation with `?voiceRecordingTest=1`. Run
`node scripts/voice-fixtures/sequence.mjs` to generate `sequence.wav`, then select
it in “Internal voice test”. Start Natural Voice Conversation,
then press “Play recording into this call” when the call is ready.
The file uses the formal Provider/native LLM/LiveKit room and one published input track;
physical microphone capture is not started in file mode. Off releases that source.
No automatic file playback, download, fixed answer, or separate test room exists here.

For two long replies, run `node scripts/voice-fixtures/continuous.mjs`, then select
the generated `scripts/voice-fixtures/continuous.wav` in the same internal test file picker. It
generates one finite WAV containing two byte-identical copies of `long.wav`, with
100 seconds of recorded silence between them and after the last copy. These are
test-input offsets, not runtime waits, microphone keepalive, or production millisecond
settings. Press Play only once and keep the same room open through both replies.
`continuous.json` stores the source/output hashes and exact offsets. This avoids
restarting a quiescent file source between questions; it does not establish that
physical microphone ICE is fixed.

Input file offsets plus the recorded `recording.file_start` are input timing evidence only.
Text send, ACK, audio-level activity, and received PCM must not be labelled physical
speaker onset without independently verified output audio.
