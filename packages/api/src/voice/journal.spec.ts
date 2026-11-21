import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createVoiceJournal, voiceJournalBatch } from './journal';

it('accepts bounded network metrics and rejects addresses in voice diagnostics', () => {
  const event = {
    event_id: '12345678-1234-4234-8234-123456789abc',
    event: 'network.sample',
    timestamp: '2026-11-09T14:00:00.000Z',
    elapsed_ms: 1000,
    net_packets_received: 10,
    net_packets_lost: 1,
    net_jitter_ms: 12,
    net_rtt_ms: 25,
    net_jitter_buffer_delay_ms: 20,
    net_jitter_buffer_emitted: 8,
    input_text_bytes: 68,
    input_context_bytes: 72,
    input_item_count: 1,
    input_message_id: '12345678-1234-4234-8234-123456789abc',
    bytes_sent: 123,
    sample_rms: 0.1,
  };
  const batch = { conversation_id: '12345678-1234-4234-8234-123456789abc', events: [event] };
  expect(voiceJournalBatch.safeParse(batch).success).toBe(true);
  expect(voiceJournalBatch.parse(batch).events[0]).toEqual(event);
  for (const invalid of [
    { net_rtt_ms: -1 },
    { net_packets_received: 1.5 },
    { net_jitter_ms: Infinity },
  ]) {
    expect(
      voiceJournalBatch.safeParse({ ...batch, events: [{ ...event, ...invalid }] }).success,
    ).toBe(false);
  }
  expect(
    voiceJournalBatch.safeParse({ ...batch, events: [{ ...event, address: 'private' }] }).success,
  ).toBe(false);
});

const owner = {
  tenantId: 'tenant-1',
  riverUserId: 'river-1',
  leafUserId: 'leaf-1',
  sessionId: 'session-1',
};
const sessionId = '12345678-1234-4234-8234-123456789abc';
const conversationId = '906c17f1-c7ad-51d9-97ef-c1f40b9490d1';
const event = {
  event_id: 'ddac9758-395b-4235-94f2-e5f94fe2b564',
  event: 'native.cancel_start',
  timestamp: '2026-10-10T17:24:23.000Z',
  elapsed_ms: 250,
  engine_initiated: true,
};

it('preserves bounded microphone counters in mixed batches and durable journal reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'riverchat-sender-journal-'));
  try {
    const events = [
      event,
      { ...event, bytes_sent: 0 },
      { ...event, packets_sent: Number.MAX_SAFE_INTEGER },
      { ...event, bytes_sent: 120, packets_sent: 20 },
    ];
    const parsed = voiceJournalBatch.parse({ conversation_id: conversationId, events });
    expect(parsed.events).toEqual(events);
    await createVoiceJournal(root).append(owner, sessionId, conversationId, parsed.events);
    const rows = await createVoiceJournal(root).read(owner, sessionId, 0);
    expect(rows.map((row) => row.event)).toEqual(events);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['bytes_sent', 'packets_sent'])(
  'rejects invalid %s without accepting a mixed batch',
  (key) => {
    for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '12', null]) {
      expect(
        voiceJournalBatch.safeParse({
          conversation_id: conversationId,
          events: [event, { ...event, [key]: value }],
        }).success,
      ).toBe(false);
    }
    expect(
      voiceJournalBatch.safeParse({
        conversation_id: conversationId,
        events: [{ ...event, [key]: 1, unapproved_counter: 2 }],
      }).success,
    ).toBe(false);
  },
);

it('reads actual appended log files after replacing the service instance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'riverchat-voice-journal-'));
  try {
    await createVoiceJournal(root).append(owner, sessionId, conversationId, [event]);
    await createVoiceJournal(root).append(owner, sessionId, conversationId, [
      { ...event, event_id: '5db17c62-05ec-47c9-afef-6491a7b54e13', event: 'answer.completed' },
    ]);
    const rows = await createVoiceJournal(root).read(owner, sessionId, 0);
    expect(rows).toHaveLength(2);
    expect(rows[0].event).toEqual(event);
    expect(rows[0].conversation_id).toBe(conversationId);
    expect(Number.isFinite(Date.parse(rows[0].received_at))).toBe(true);
    expect(await createVoiceJournal(root).read(owner, sessionId, 1)).toHaveLength(1);
    await expect(
      createVoiceJournal(root).read({ ...owner, riverUserId: 'other' }, sessionId, 0),
    ).rejects.toThrow();
    const file = join(root, 'not-a-directory');
    await writeFile(file, 'occupied');
    await expect(
      createVoiceJournal(file).append(owner, sessionId, conversationId, [event]),
    ).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('occupied');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('preserves callback provenance without claiming an Engine cancellation cause', () => {
  const { engine_initiated: _legacy, ...metadata } = event;
  const callback = { ...metadata, bridge_callback_initiated: true };
  const parsed = voiceJournalBatch.parse({
    conversation_id: conversationId,
    events: [callback, event],
  });
  expect(parsed.events[0]).toEqual(callback);
  expect(parsed.events[0]).not.toHaveProperty('engine_initiated');
  expect(parsed.events[1]).toEqual(event);
  expect(
    voiceJournalBatch.safeParse({
      conversation_id: conversationId,
      events: [{ ...callback, bridge_callback_initiated: 'turn.cancel' }],
    }).success,
  ).toBe(false);
});

it('accepts bounded failure correlation metadata and rejects unknown diagnostic values', () => {
  const correlatedFailure = {
    ...event,
    event: 'failure.bridge',
    failure_phase: 'bridge',
    request_id: 'd7a83972-a2ad-493e-9d8e-392a0f2f4920',
    error_code: 'VOICE_TURN_CANCELLED',
    failure_scope: 'turn',
    session_state: 'closing',
    notice_decision: 'ignored_cancel',
  };
  const parsed = voiceJournalBatch.parse({
    conversation_id: conversationId,
    events: [correlatedFailure],
  });
  expect(parsed.events[0]).toEqual(correlatedFailure);
  expect(
    voiceJournalBatch.parse({
      conversation_id: conversationId,
      events: [{ ...correlatedFailure, session_state: 'off', notice_decision: 'shown_no_session' }],
    }).events[0].notice_decision,
  ).toBe('shown_no_session');
  for (const invalid of [
    { ...correlatedFailure, failure_scope: 'request-body' },
    { ...correlatedFailure, failure_phase: 'route-handler' },
    { ...correlatedFailure, session_state: 'connecting' },
    { ...correlatedFailure, notice_decision: 'show-stack' },
  ])
    expect(
      voiceJournalBatch.safeParse({ conversation_id: conversationId, events: [invalid] }).success,
    ).toBe(false);
});

it('rejects raw speech, missing timestamps, nonfinite times and oversized batches', () => {
  expect(
    voiceJournalBatch.safeParse({ conversation_id: conversationId, events: [event] }).success,
  ).toBe(true);
  for (const invalid of [
    { ...event, text: 'Hello' },
    { ...event, timestamp: undefined },
    { ...event, elapsed_ms: NaN },
    { ...event, elapsed_ms: -1 },
  ])
    expect(
      voiceJournalBatch.safeParse({ conversation_id: conversationId, events: [invalid] }).success,
    ).toBe(false);
  expect(
    voiceJournalBatch.safeParse({ conversation_id: conversationId, events: Array(33).fill(event) })
      .success,
  ).toBe(false);
});

it('preserves observed playback state and rejects invalid media measurements', () => {
  const playback = {
    ...event,
    event: 'playback.playing',
    audio_current_time: 1.25,
    audio_ready_state: 4,
    audio_paused: false,
    sample_interval_ms: 16.7,
  };
  const result = voiceJournalBatch.parse({ conversation_id: conversationId, events: [playback] });
  expect(result.events[0]).toEqual(playback);
  for (const invalid of [
    { ...playback, audio_current_time: NaN },
    { ...playback, audio_current_time: -1 },
    { ...playback, audio_ready_state: 5 },
    { ...playback, audio_ready_state: 1.5 },
    { ...playback, sample_interval_ms: -1 },
    { ...playback, sample_interval_ms: NaN },
  ]) {
    expect(
      voiceJournalBatch.safeParse({ conversation_id: conversationId, events: [invalid] }).success,
    ).toBe(false);
  }
});

it('persists numeric input/playback correlation without accepting audio content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'riverchat-voice-levels-'));
  const diagnostics = {
    ...event,
    event: 'benchmark.input_output_correlation',
    request_id: '953ef2e5-d9a5-4cca-9d00-7f996791d210',
    sample_rms: 0.025,
    sample_peak: 0.12,
    input_output_envelope_correlation: 0.87,
    input_output_lag_ms: -46.5,
  };
  try {
    const parsed = voiceJournalBatch.parse({
      conversation_id: conversationId,
      events: [diagnostics],
    });
    await createVoiceJournal(root).append(owner, sessionId, conversationId, parsed.events);
    const rows = await createVoiceJournal(root).read(owner, sessionId, 0);
    expect(rows[0].event).toMatchObject(diagnostics);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  for (const invalid of [
    { ...diagnostics, input_output_envelope_correlation: 1.1 },
    { ...diagnostics, sample_rms: -0.1 },
    { ...diagnostics, pcm: 'raw audio must not be journaled' },
  ]) {
    expect(
      voiceJournalBatch.safeParse({ conversation_id: conversationId, events: [invalid] }).success,
    ).toBe(false);
  }
});
