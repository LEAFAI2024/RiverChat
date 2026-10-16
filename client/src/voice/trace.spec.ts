import { createVoiceTrace } from './trace';
import type { TurnRequest } from '@leaf/voice-text-bridge';

const request: TurnRequest = {
  contract_version: '1',
  type: 'turn.request',
  voice_session_id: 'session',
  request_id: 'request',
  platform_context_ref: 'conversation',
  text: 'private speech',
};
function setup() {
  const output = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const bridge = {
    accept: jest.fn().mockResolvedValue(undefined),
    delta: jest.fn().mockResolvedValue(undefined),
    complete: jest.fn().mockResolvedValue(undefined),
    fail: jest.fn().mockResolvedValue(undefined),
    reject: jest.fn().mockResolvedValue(undefined),
  };
  return { output, bridge, trace: createVoiceTrace(request, bridge) };
}
afterEach(() => jest.restoreAllMocks());
it('records bounded local timings without recording speech or answer text', async () => {
  const { output, bridge, trace } = setup();
  await trace.bridge.accept('request', 'generation');
  for (let i = 0; i < 40; i++) await trace.bridge.delta('request', 'private answer');
  await trace.bridge.complete('request');
  const serialized = output.mock.calls.find(([label]) => label === '[NaturalVoice] Turn trace')![1];
  const summary = JSON.parse(serialized);
  expect(summary).toMatchObject({
    voice_session_id: 'session',
    request_id: 'request',
    generation_ref: 'generation',
    terminal: 'answer.completed',
    delta_count: 40,
    delta_bytes: 560,
  });
  expect(summary.events).toHaveLength(64);
  expect(summary.discarded_events).toBeGreaterThan(0);
  expect(summary.send_total_ms).toBeGreaterThanOrEqual(0);
  expect(serialized).not.toContain('private');
  expect(serialized).not.toContain('ack_received');
  expect(bridge.delta).toHaveBeenCalledTimes(40);
  trace.finish('ignored_second_terminal');
  expect(output.mock.calls.filter(([label]) => label === '[NaturalVoice] Turn trace')).toHaveLength(
    1,
  );
  expect(output.mock.calls.filter(([label]) => label === '[NaturalVoice] Event')).toHaveLength(86);
});
it('preserves transport failure rather than returning success', async () => {
  const { output, bridge, trace } = setup();
  const failure = new Error('VOICE_TRANSPORT_FAILED');
  bridge.delta.mockRejectedValue(failure);
  await expect(trace.bridge.delta('request', 'private answer')).rejects.toBe(failure);
  expect(
    JSON.parse(output.mock.calls.find(([label]) => label === '[NaturalVoice] Turn trace')![1]),
  ).toMatchObject({
    terminal: 'send_failed',
    error_code: 'VOICE_TRANSPORT_FAILED',
  });
});
it('does not delay transport behind a diagnostic acknowledgement', async () => {
  const { trace, bridge } = setup();
  let resolve: () => void = () => {
    throw new Error('NOT_INITIALIZED');
  };
  bridge.delta.mockReturnValue(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  const sending = trace.bridge.delta('request', 'answer');
  expect(bridge.delta).toHaveBeenCalledWith('request', 'answer');
  resolve();
  await sending;
  trace.finish('cancelled');
});
