import { getAgentMessageReceipt } from './agentMessageReceiptParser';

const makeToolCall = (status: string, message = 'hello') => ({
  name: 'send_agent_message',
  args: JSON.stringify({ recipient: 'Staff Agent', message }),
  output: JSON.stringify({ status }),
  runStepStatus: 'completed',
});

describe('getAgentMessageReceipt', () => {
  it('shows a prepared historical send as unconfirmed while preserving its running lifecycle', () => {
    const prepared = {
      ...makeToolCall('unknown'),
      runStepStatus: 'running',
      output: '{"status":"unknown","code":"SEND_OUTCOME_UNCONFIRMED"}',
    };
    expect(getAgentMessageReceipt(prepared, false, false)).toEqual({
      state: 'unknown',
      message: 'hello',
      recipient: 'Staff Agent',
    });
    expect(getAgentMessageReceipt(prepared, true, false)).toEqual({ state: 'pending' });
    expect(prepared.runStepStatus).toBe('running');
    expect(
      getAgentMessageReceipt(
        { ...makeToolCall('accepted'), runStepStatus: 'running' },
        false,
        false,
      ),
    ).toEqual({ state: 'unverified' });
    expect(
      getAgentMessageReceipt(
        { ...makeToolCall('unknown'), runStepStatus: 'running' },
        false,
        false,
      ),
    ).toEqual({ state: 'unverified' });
  });
  it.each(['accepted', 'not_sent', 'unknown'] as const)(
    'shows the original body only for a completed, server-authored %s result',
    (status) => {
      expect(getAgentMessageReceipt(makeToolCall(status), false, false)).toEqual({
        state: status,
        message: 'hello',
        recipient: 'Staff Agent',
      });
    },
  );

  it('does not treat partial arguments as a sent message', () => {
    expect(
      getAgentMessageReceipt(
        { name: 'send_agent_message', args: '{"message":"partial body"' },
        true,
        false,
      ),
    ).toEqual({ state: 'pending' });
  });

  it('does not project client-authored tool parts as server receipts', () => {
    expect(getAgentMessageReceipt(makeToolCall('accepted'), false, true)).toEqual({
      state: 'unverified',
    });
    expect(getAgentMessageReceipt(makeToolCall('accepted'), false, undefined)).toEqual({
      state: 'unverified',
    });
  });

  it('does not show a body for an incomplete or malformed result', () => {
    expect(
      getAgentMessageReceipt(
        { ...makeToolCall('accepted'), runStepStatus: undefined },
        false,
        false,
      ),
    ).toEqual({ state: 'unverified' });
    expect(
      getAgentMessageReceipt({ ...makeToolCall('accepted'), output: '{bad json' }, false, false),
    ).toEqual({ state: 'unverified' });
    expect(getAgentMessageReceipt(makeToolCall('queued'), false, false)).toEqual({
      state: 'unverified',
    });
  });

  it('preserves whitespace in the actual sent body', () => {
    expect(
      getAgentMessageReceipt(makeToolCall('accepted', ' line one\nline two '), false, false),
    ).toEqual({ state: 'accepted', message: ' line one\nline two ', recipient: 'Staff Agent' });
  });

  it.each(['failed', 'cancelled'])('does not project a body after a %s step', (runStepStatus) => {
    expect(
      getAgentMessageReceipt({ ...makeToolCall('accepted'), runStepStatus }, false, false),
    ).toEqual({ state: 'unverified' });
  });

  it('requires the exact tool and valid recipient arguments', () => {
    expect(
      getAgentMessageReceipt({ ...makeToolCall('accepted'), name: 'another_tool' }, false, false),
    ).toEqual({ state: 'unverified' });
    expect(
      getAgentMessageReceipt(
        { ...makeToolCall('accepted'), args: '{"message":"hello"}' },
        false,
        false,
      ),
    ).toEqual({ state: 'unverified' });
  });

  it('keeps the executed body identical after a streamed completion is persisted and reloaded', () => {
    const part = makeToolCall('accepted', ' exact\nresult ');
    expect(getAgentMessageReceipt({ ...part, output: undefined }, true, false)).toEqual({
      state: 'pending',
    });
    const completed = getAgentMessageReceipt(part, true, false);
    const restored = getAgentMessageReceipt(JSON.parse(JSON.stringify(part)), false, false);
    expect(completed).toEqual({
      state: 'accepted',
      message: ' exact\nresult ',
      recipient: 'Staff Agent',
    });
    expect(restored).toEqual(completed);
  });
});
