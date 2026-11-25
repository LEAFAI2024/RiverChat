export interface WhatsAppConnectionCreateInput {
  label: string;
  timeZone: string;
}

export interface WhatsAppConnectionConnectInput {
  consent: true;
}

export type WhatsAppConnectionPhase =
  'idle' | 'pairing' | 'connected' | 'reconnecting' | 'stopping' | 'stopped' | 'expired' | 'failed';

export interface WhatsAppOfflineSyncPreview {
  total: number;
  messages: number;
  receipts: number;
  notifications: number;
  appDataChanges: number;
}

/** Reconnect replay is observable, but WhatsApp does not prove that the local archive is complete. */
export interface WhatsAppConnectionRecovery {
  status:
    | 'gap_detected'
    | 'replay_pending'
    | 'replay_announced'
    | 'replay_received'
    | 'archive_captured'
    | 'capture_failed';
  coverage: 'unverified';
  disconnectedAt: string;
  reconnectedAt?: string;
  offlineSyncPreview?: WhatsAppOfflineSyncPreview;
  offlineSyncCount?: number;
  offlineSyncCompletedAt?: string;
  archiveCapture?: {
    captured: number;
    reconciled: number;
    sourceCursor: number;
    capturedAt: string;
  };
  errorCode?: string;
}

export type WhatsAppCapturePhase = 'idle' | 'capturing' | 'draining' | 'drained' | 'failed';

export interface WhatsAppCaptureStatus {
  phase: WhatsAppCapturePhase;
  sourceCursor?: number;
  completedAt?: string;
  errorCode?: string;
}

/** QR codes are credentials: owner-only, no-store, and never persisted in logs. */
export interface WhatsAppConnectionState {
  accountId: string;
  phase: WhatsAppConnectionPhase;
  desiredRunning: boolean;
  verifiedConnected: boolean;
  qrCode?: string;
  qrExpiresAt?: string;
  lastConnectedAt?: string;
  recovery?: WhatsAppConnectionRecovery;
  capture?: WhatsAppCaptureStatus;
  errorCode?: string;
}

export interface WhatsAppConnectionResponse {
  connection: WhatsAppConnectionState;
}

export interface WhatsAppConnectionCreateResponse extends WhatsAppConnectionResponse {
  account: { id: string; label: string; timeZone: string };
}
