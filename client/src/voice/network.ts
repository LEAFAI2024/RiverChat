/** Extract cumulative WebRTC counters without storing addresses, audio or transcript content. */
export function voiceNetworkStats(report: RTCStatsReport): Record<string, number> {
  const result: Record<string, number> = {};
  const add = (key: string, value: unknown, scale = 1, integer = false, signed = false) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || (!signed && value < 0)) return;
    if (integer && !Number.isInteger(value)) return;
    result[key] = value * scale;
  };
  report.forEach((entry: RTCStats) => {
    const row = entry as RTCStats & Record<string, unknown>;
    if (row.type === 'inbound-rtp' && (row.kind === 'audio' || row.mediaType === 'audio')) {
      add('net_packets_received', row.packetsReceived, 1, true);
      add('net_packets_lost', row.packetsLost, 1, true, true);
      add('net_jitter_ms', row.jitter, 1000);
      add('net_jitter_buffer_delay_ms', row.jitterBufferDelay, 1000);
      add('net_jitter_buffer_emitted', row.jitterBufferEmittedCount, 1, true);
    }
    if (row.type === 'candidate-pair' && row.state === 'succeeded' && row.nominated === true) {
      add('net_rtt_ms', row.currentRoundTripTime, 1000);
    }
  });
  return result;
}
