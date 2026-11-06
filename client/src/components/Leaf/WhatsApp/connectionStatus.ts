import type { WhatsAppConnectionState } from '../../../../../packages/data-provider/src/whatsappConnection';

export type WhatsAppConnectionDisplay =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnecting'
  | 'disconnected'
  | 'unavailable';

export function getWhatsAppConnectionDisplay(
  state: WhatsAppConnectionState | undefined,
  options: { loading: boolean; error: boolean },
): WhatsAppConnectionDisplay {
  if (options.error) return 'unavailable';
  if (!state) return options.loading ? 'connecting' : 'unavailable';
  if (state.verifiedConnected && state.desiredRunning) return 'connected';

  switch (state.phase) {
    case 'idle':
      return state.desiredRunning ? 'connecting' : 'disconnected';
    case 'pairing':
      return 'connecting';
    case 'reconnecting':
    case 'connected':
    case 'stopped':
      return state.desiredRunning ? 'reconnecting' : 'disconnected';
    case 'stopping':
      return 'disconnecting';
    case 'expired':
    case 'failed':
      return 'disconnected';
  }
}
