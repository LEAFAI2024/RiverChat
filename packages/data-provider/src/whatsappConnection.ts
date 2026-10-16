export interface WhatsAppConnectionCreateInput {
  label: string;
  timeZone: string;
}

export interface WhatsAppConnectionConnectInput {
  consent: true;
}

export type WhatsAppConnectionPhase =
  'idle' | 'pairing' | 'connected' | 'reconnecting' | 'stopping' | 'stopped' | 'expired' | 'failed';

/** QR codes are credentials: owner-only, no-store, and never persisted in logs. */
export interface WhatsAppConnectionState {
  accountId: string;
  phase: WhatsAppConnectionPhase;
  desiredRunning: boolean;
  verifiedConnected: boolean;
  qrCode?: string;
  qrExpiresAt?: string;
  lastConnectedAt?: string;
  errorCode?: string;
}

export interface WhatsAppConnectionResponse {
  connection: WhatsAppConnectionState;
}

export interface WhatsAppConnectionCreateResponse extends WhatsAppConnectionResponse {
  account: { id: string; label: string; timeZone: string };
}
