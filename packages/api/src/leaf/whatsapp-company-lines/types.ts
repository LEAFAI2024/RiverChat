export type IdentityVerificationStatus = 'verified' | 'unverified' | 'ambiguous';

/**
 * A trusted adapter must authenticate the provider/admin source before minting evidence whose
 * verificationStatus is `verified`. This contract records evidence; it does not authenticate it.
 */
export interface PhoneIdentityEvidence {
  readonly verificationStatus: IdentityVerificationStatus;
  readonly tenantId: string;
  readonly lineId: string;
  readonly identityGeneration: number;
  readonly providerAccountReference: string;
  readonly observedPhoneNumber: string;
  readonly observedAt: string;
  readonly sourceKind: string;
  readonly sourceReference: string;
  readonly verifiedAt: string;
  readonly verifiedByUserId: string;
  readonly verificationReference: string;
}

export interface VerifiedPhoneIdentityEvidence extends PhoneIdentityEvidence {
  readonly verificationStatus: 'verified';
}

export interface VerifiedPhoneIdentity {
  readonly e164PhoneNumber: string;
  readonly evidence: VerifiedPhoneIdentityEvidence;
}

interface CompanyLineIdentity {
  readonly lineId: string;
  readonly tenantId: string;
  readonly identityGeneration: number;
}

export interface PendingWhatsAppCompanyLine extends CompanyLineIdentity {
  readonly lifecycle: 'pending_verification';
  readonly phoneIdentity?: never;
}

export interface IdentifiedWhatsAppCompanyLine extends CompanyLineIdentity {
  readonly lifecycle: 'active' | 'disconnected' | 'retired';
  readonly phoneIdentity: VerifiedPhoneIdentity;
}

export type WhatsAppCompanyLine = PendingWhatsAppCompanyLine | IdentifiedWhatsAppCompanyLine;

export interface IdentityGenerationAudit {
  readonly auditId: string;
  readonly action: 'identity_generation_rolled_over';
  readonly lineId: string;
  readonly tenantId: string;
  readonly previousGeneration: number;
  readonly nextGeneration: number;
  readonly changedByUserId: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface LineAssignmentEvent {
  readonly auditId: string;
  readonly lineId: string;
  readonly tenantId: string;
  readonly previousStaffProfileId: string | null;
  readonly assignedStaffProfileId: string | null;
  readonly changedByUserId: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface StaffProfile {
  /** A tenant-owned assignment target; this profile does not itself grant platform access. */
  readonly staffProfileId: string;
  readonly tenantId: string;
  readonly displayName: string;
  readonly platformUserId?: string;
  readonly status: 'active' | 'inactive';
}

export type { WhatsAppCompanyPolicy } from 'librechat-data-provider';

export type WhatsAppCompanyLineErrorCode =
  | 'INVALID_LINE_ID'
  | 'INVALID_TENANT_ID'
  | 'INVALID_IDENTITY_GENERATION'
  | 'IDENTITY_EVIDENCE_REQUIRED'
  | 'IDENTITY_EVIDENCE_AMBIGUOUS'
  | 'IDENTITY_EVIDENCE_UNVERIFIED'
  | 'IDENTITY_EVIDENCE_INVALID'
  | 'IDENTITY_EVIDENCE_SCOPE_MISMATCH'
  | 'PHONE_NUMBER_INVALID'
  | 'PHONE_NUMBER_MISMATCH'
  | 'LINE_IDENTITY_NOT_VERIFIED'
  | 'INVALID_LIFECYCLE_TRANSITION'
  | 'IDENTITY_GENERATION_CHANGE_REQUIRED'
  | 'IDENTITY_GENERATION_EXHAUSTED'
  | 'INVALID_AUDIT_RECORD'
  | 'ASSIGNMENT_SCOPE_MISMATCH'
  | 'ASSIGNMENT_HISTORY_DISCONTINUOUS'
  | 'ASSIGNMENT_TIMESTAMP_DECREASED'
  | 'INVALID_STAFF_PROFILE_ID'
  | 'INVALID_STAFF_PROFILE'
  | 'UNKNOWN_STAFF_PROFILE'
  | 'AMBIGUOUS_STAFF_PROFILE'
  | 'STAFF_PROFILE_TENANT_MISMATCH'
  | 'STAFF_PROFILE_INACTIVE'
  | 'PLATFORM_USER_OFFBOARDED'
  | 'PROVIDER_STATUS_INVALID'
  | 'PROVIDER_NOT_AUTHENTICATED'
  | 'PHONE_IDENTITY_UNAVAILABLE'
  | 'PHONE_IDENTITY_AMBIGUOUS'
  | 'PROVIDER_ACCOUNT_REFERENCE_INVALID'
  | 'OBSERVATION_TIMESTAMP_INVALID'
  | 'DUPLICATE_AUDIT_ID'
  | 'COMPANY_LINE_NOT_FOUND'
  | 'COMPANY_LINE_GENERATION_NOT_FOUND'
  | 'DATABASE_RECORD_INVALID'
  | 'CHAT_NOT_FOUND'
  | 'MESSAGE_NOT_FOUND'
  | 'CURSOR_INVALID'
  | 'SOURCE_CURSOR_STALE'
  | 'SOURCE_CAPTURE_LOCK_REQUIRED'
  | 'DATABASE_WRITE_CONFLICT'
  | 'INVALID_DISPLAY_NAME'
  | 'INVALID_PLATFORM_USER_ID'
  | 'INVALID_SOURCE_PROVENANCE'
  | 'ANALYSIS_WORK_INVALID'
  | 'ANALYSIS_CHECKPOINT_INVALID'
  | 'ANALYSIS_WORK_LEASE_CONFLICT'
  | 'MIGRATION_LEDGER_INVALID'
  | 'MIGRATION_LEDGER_CONFLICT'
  | 'LEGACY_SOURCE_SCOPE_UNAVAILABLE';

export class WhatsAppCompanyLineError extends Error {
  constructor(readonly code: WhatsAppCompanyLineErrorCode) {
    super(code);
    this.name = 'WhatsAppCompanyLineError';
  }
}
