import type { PoolClient } from 'pg';
import type { WhatsAppUploadEvidence, WhatsAppUploadTypeDetector } from './uploadSecurity';

export type WhatsAppSendAuthorize = (client: PoolClient) => Promise<void>;

export interface WhatsAppResolvedUpload extends WhatsAppUploadEvidence {
  uploadId: string;
  filename: string;
  stagingRoot: string;
  detectFileType: WhatsAppUploadTypeDetector;
  voice?: true;
  derivedVoice?: WhatsAppVoiceArtifact;
}

export interface WhatsAppVoiceEncoderConfig {
  executablePath: string;
  executableSha256: string;
  /** Conversion deadline only: 30 seconds when omitted, maximum 60 seconds. */
  timeoutMs?: number;
}

export interface WhatsAppVoiceArtifact extends WhatsAppUploadEvidence {
  tenantId: string;
  riverUserId: string;
  accountId: string;
  uploadId: string;
  clientRequestId: string;
  stagingRoot: string;
  sourceSha256: string;
  sourceByteLength: number;
  encoderSha256: string;
}
