const assert = require('node:assert/strict');
const test = require('node:test');
const { distribution, summarize } = require('./voice-timing.cjs');

const session = '11111111-1111-4111-8111-111111111111';
const conversation = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const cancelled = '44444444-4444-4444-8444-444444444444';
const entry = (request_id, event) => ({
  voice_session_id: session,
  conversation_id: conversation,
  event: { request_id, event },
});
const engine = (request_id, phase, timestamp) => ({
  voice_session_id: session,
  request_id,
  phase,
  timestamp,
  message: phase === 'request_sent' ? 'voice_turn_request_sent' : 'voice_turn_timing',
});

test('keeps cancelled and missing audio requests in the denominator without inventing zero latency', () => {
  const result = summarize(
    [entry(first, 'answer.completed'), entry(cancelled, 'native.cancel_start')],
    [
      engine(first, 'request_sent', '2026-10-20T20:00:00Z'),
      engine(first, 'first_text_received', '2026-10-20T20:00:02Z'),
    ],
    session,
    conversation,
  );
  assert.equal(result.totalRequests, 2);
  assert.equal(result.cancelledRequests, 1);
  assert.equal(result.missingFirstTtsFrame, 2);
  assert.equal(result.firstText.meanMs, 2000);
  assert.deepEqual(result.firstTtsFrame, { count: 0 });
});

test('joins only the exact request and session, not the closest timestamp', () => {
  const result = summarize(
    [entry(first, 'answer.completed')],
    [
      engine(cancelled, 'first_text_received', '2026-10-20T20:00:00Z'),
      {
        ...engine(first, 'tts_first_audio_frame', '2026-10-20T20:00:01Z'),
        voice_session_id: cancelled,
      },
    ],
    session,
    conversation,
  );
  assert.equal(result.firstText.count, 0);
  assert.equal(result.firstTtsFrame.count, 0);
});

test('rejects wrong scope, ambiguous phases and negative durations', () => {
  assert.throws(() => summarize([], [], '', conversation), /EXACT_SCOPE_REQUIRED/);
  assert.throws(() => summarize([], [], session, conversation), /NO_MATCHING_REQUESTS/);
  const journal = [entry(first, 'answer.completed')];
  assert.throws(
    () =>
      summarize(
        journal,
        [
          engine(first, 'request_sent', '2026-10-20T20:00:02Z'),
          engine(first, 'first_text_received', '2026-10-20T20:00:01Z'),
        ],
        session,
        conversation,
      ),
    /NEGATIVE_TIMING_INTERVAL/,
  );
  assert.throws(
    () =>
      summarize(
        journal,
        [
          engine(first, 'request_sent', '2026-10-20T20:00:00Z'),
          engine(first, 'request_sent', '2026-10-20T20:00:02Z'),
        ],
        session,
        conversation,
      ),
    /AMBIGUOUS_TIMING_PHASE/,
  );
});

test('reports mean and nearest-rank p50/p95 including the slow tail', () => {
  const result = distribution([100, 200, 300, 4000]);
  assert.equal(result.meanMs, 1150);
  assert.equal(result.p50Ms, 200);
  assert.equal(result.p95Ms, 4000);
  assert.throws(() => distribution([NaN]), /INVALID_TIMING_SAMPLE/);
});
