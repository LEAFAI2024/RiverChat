import { voiceNetworkStats } from './network';

it('extracts only audio counters and selected connection timing', () => {
  const report = new Map<string, unknown>([
    [
      'audio',
      {
        type: 'inbound-rtp',
        kind: 'audio',
        packetsReceived: 12,
        packetsLost: 2,
        jitter: 0.012,
        jitterBufferDelay: 0.3,
        jitterBufferEmittedCount: 20,
        address: 'private',
      },
    ],
    [
      'pair',
      { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.04 },
    ],
    ['video', { type: 'inbound-rtp', kind: 'video', packetsReceived: 99 }],
  ]) as unknown as RTCStatsReport;
  expect(voiceNetworkStats(report)).toEqual({
    net_packets_received: 12,
    net_packets_lost: 2,
    net_jitter_ms: 12,
    net_jitter_buffer_delay_ms: 300,
    net_jitter_buffer_emitted: 20,
    net_rtt_ms: 40,
  });
});

it('does not invent missing or invalid measurements', () => {
  const report = new Map([
    ['audio', { type: 'inbound-rtp', kind: 'audio', jitter: -1 }],
  ]) as unknown as RTCStatsReport;
  expect(voiceNetworkStats(report)).toEqual({});
});
