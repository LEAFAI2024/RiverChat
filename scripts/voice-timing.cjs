const fs = require('node:fs');

function readJsonLines(path) {
  return fs
    .readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`INVALID_JSON_LINE:${index + 1}`);
      }
    });
}

function distribution(values) {
  if (!values.length) return { count: 0 };
  if (!values.every((value) => Number.isFinite(value) && value >= 0)) {
    throw new Error('INVALID_TIMING_SAMPLE');
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    meanMs: values.reduce((sum, value) => sum + value, 0) / values.length,
    p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
  };
}

function summarize(journal, engine, sessionId, conversationId) {
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!uuid.test(sessionId) || !uuid.test(conversationId)) throw new Error('EXACT_SCOPE_REQUIRED');
  const turns = new Map();
  for (const row of journal) {
    if (row.voice_session_id !== sessionId || row.conversation_id !== conversationId) continue;
    const event = row.event;
    if (!event?.request_id) continue;
    if (!uuid.test(event.request_id)) throw new Error('INVALID_REQUEST_ID');
    const turn = turns.get(event.request_id) ?? { requestId: event.request_id, events: [] };
    turn.events.push(event);
    turns.set(event.request_id, turn);
  }
  if (!turns.size) throw new Error('NO_MATCHING_REQUESTS');
  const observed = new Map();
  for (const row of engine) {
    if (row.voice_session_id !== sessionId || !turns.has(row.request_id)) continue;
    const phase = row.message === 'voice_turn_request_sent' ? 'request_sent' : row.phase;
    if (!['request_sent', 'first_text_received', 'tts_first_audio_frame'].includes(phase)) continue;
    const timestamp = Date.parse(row.observed_at_utc ?? row.timestamp);
    if (!Number.isFinite(timestamp)) throw new Error('INVALID_EVENT_TIMESTAMP');
    const phases = observed.get(row.request_id) ?? {};
    if (phases[phase] !== undefined && phases[phase] !== timestamp) {
      throw new Error('AMBIGUOUS_TIMING_PHASE');
    }
    phases[phase] = timestamp;
    observed.set(row.request_id, phases);
  }
  const rows = [...turns.values()].map((turn) => {
    const timing = observed.get(turn.requestId);
    const duration = (phase) => {
      if (timing?.request_sent === undefined || timing[phase] === undefined) return undefined;
      const value = timing[phase] - timing.request_sent;
      if (value < 0) throw new Error('NEGATIVE_TIMING_INTERVAL');
      return value;
    };
    const cancelled = turn.events.some((event) => event.event === 'native.cancel_start');
    const completed = turn.events.some((event) => event.event === 'answer.completed');
    const failureCodes = [
      ...new Set(
        turn.events.flatMap((event) => (event.error_code === undefined ? [] : [event.error_code])),
      ),
    ];
    return {
      requestId: turn.requestId,
      textCompleted: completed,
      cancelled,
      failureCodes,
      requestToFirstTextMs: duration('first_text_received'),
      requestToFirstTtsFrameMs: duration('tts_first_audio_frame'),
    };
  });
  const metric = (key) =>
    distribution(rows.flatMap((row) => (row[key] === undefined ? [] : [row[key]])));
  return {
    sessionId,
    conversationId,
    boundary: 'Engine turn.request sent to same-request first text / first TTS frame',
    notMeasured: [
      'physical speech end',
      'browser audible playback',
      'full spoken-answer completion',
    ],
    quantile: 'nearest-rank',
    totalRequests: rows.length,
    cancelledRequests: rows.filter((row) => row.cancelled).length,
    textCompletedRequests: rows.filter((row) => row.textCompleted).length,
    requestsWithFailureCode: rows.filter((row) => row.failureCodes.length).length,
    missingFirstText: rows.filter((row) => row.requestToFirstTextMs === undefined).length,
    missingFirstTtsFrame: rows.filter((row) => row.requestToFirstTtsFrameMs === undefined).length,
    firstText: metric('requestToFirstTextMs'),
    firstTtsFrame: metric('requestToFirstTtsFrameMs'),
    rows,
  };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 6) throw new Error('JOURNAL_ENGINE_SESSION_CONVERSATION_REQUIRED');
    const [, , journal, engine, session, conversation] = process.argv;
    console.log(
      JSON.stringify(
        summarize(readJsonLines(journal), readJsonLines(engine), session, conversation),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(JSON.stringify({ status: 'TIMING_ANALYSIS_FAILED', code: error.message }));
    process.exitCode = 1;
  }
}

module.exports = { distribution, summarize };
