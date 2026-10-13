import type {
  IdentityGenerationAudit,
  IdentifiedWhatsAppCompanyLine,
  LineAssignmentEvent,
  PendingWhatsAppCompanyLine,
  PhoneIdentityEvidence,
  StaffProfile,
  VerifiedPhoneIdentity,
  VerifiedPhoneIdentityEvidence,
  WhatsAppCompanyLine,
} from './types';
import { WhatsAppCompanyLineError } from './types';

const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const e164Pattern = /^\+[1-9]\d{1,14}$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function requireUuid(
  value: unknown,
  errorCode:
    | 'INVALID_LINE_ID'
    | 'INVALID_AUDIT_RECORD'
    | 'INVALID_STAFF_PROFILE_ID' = 'INVALID_AUDIT_RECORD',
): asserts value is string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new WhatsAppCompanyLineError(errorCode);
  }
}

function requireTimestamp(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(Date.parse(value)).toISOString() !== value
  ) {
    throw new WhatsAppCompanyLineError('INVALID_AUDIT_RECORD');
  }
}

function validateLineIdentity(line: WhatsAppCompanyLine): void {
  if (!line || typeof line !== 'object') {
    throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
  }
  if (typeof line.lineId !== 'string' || !uuidPattern.test(line.lineId)) {
    throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
  }
  if (!isNonEmptyString(line.tenantId)) {
    throw new WhatsAppCompanyLineError('INVALID_TENANT_ID');
  }
  if (!Number.isSafeInteger(line.identityGeneration) || line.identityGeneration < 1) {
    throw new WhatsAppCompanyLineError('INVALID_IDENTITY_GENERATION');
  }
  if (
    line.lifecycle !== 'pending_verification' &&
    line.lifecycle !== 'active' &&
    line.lifecycle !== 'disconnected' &&
    line.lifecycle !== 'retired'
  ) {
    throw new WhatsAppCompanyLineError('INVALID_LIFECYCLE_TRANSITION');
  }
  if (line.lifecycle !== 'pending_verification' && !line.phoneIdentity) {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_REQUIRED');
  }
}

function verifyEvidence(
  evidence: PhoneIdentityEvidence | undefined | null,
  scope: {
    readonly tenantId: string;
    readonly lineId: string;
    readonly identityGeneration: number;
  },
): VerifiedPhoneIdentity {
  if (!evidence || typeof evidence !== 'object') {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_REQUIRED');
  }
  if (evidence.verificationStatus === 'ambiguous') {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_AMBIGUOUS');
  }
  if (evidence.verificationStatus !== 'verified') {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_UNVERIFIED');
  }
  if (
    evidence.tenantId !== scope.tenantId ||
    evidence.lineId !== scope.lineId ||
    evidence.identityGeneration !== scope.identityGeneration
  ) {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_SCOPE_MISMATCH');
  }
  if (!e164Pattern.test(evidence.observedPhoneNumber)) {
    throw new WhatsAppCompanyLineError('PHONE_NUMBER_INVALID');
  }
  if (
    !isNonEmptyString(evidence.providerAccountReference) ||
    !isNonEmptyString(evidence.verifiedByUserId) ||
    !isNonEmptyString(evidence.verificationReference) ||
    !isNonEmptyString(evidence.sourceKind) ||
    !isNonEmptyString(evidence.sourceReference)
  ) {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_INVALID');
  }
  if (
    typeof evidence.verifiedAt !== 'string' ||
    !Number.isFinite(Date.parse(evidence.verifiedAt)) ||
    new Date(Date.parse(evidence.verifiedAt)).toISOString() !== evidence.verifiedAt
  ) {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_INVALID');
  }
  if (
    typeof evidence.observedAt !== 'string' ||
    !Number.isFinite(Date.parse(evidence.observedAt)) ||
    new Date(Date.parse(evidence.observedAt)).toISOString() !== evidence.observedAt
  ) {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_INVALID');
  }

  const verifiedEvidence: VerifiedPhoneIdentityEvidence = {
    verificationStatus: 'verified',
    tenantId: evidence.tenantId,
    lineId: evidence.lineId,
    identityGeneration: evidence.identityGeneration,
    providerAccountReference: evidence.providerAccountReference,
    observedPhoneNumber: evidence.observedPhoneNumber,
    observedAt: evidence.observedAt,
    sourceKind: evidence.sourceKind,
    sourceReference: evidence.sourceReference,
    verifiedAt: evidence.verifiedAt,
    verifiedByUserId: evidence.verifiedByUserId,
    verificationReference: evidence.verificationReference,
  };
  return {
    e164PhoneNumber: verifiedEvidence.observedPhoneNumber,
    evidence: verifiedEvidence,
  };
}

function requireReason(value: unknown): asserts value is string {
  if (!isNonEmptyString(value)) {
    throw new WhatsAppCompanyLineError('INVALID_AUDIT_RECORD');
  }
}

/** Creates only an unassociated line; source records require a later verified identity. */
export function createPendingWhatsAppCompanyLine(input: {
  readonly lineId: string;
  readonly tenantId: string;
}): PendingWhatsAppCompanyLine {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.lineId !== 'string' ||
    !uuidPattern.test(input.lineId)
  ) {
    throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
  }
  if (!isNonEmptyString(input.tenantId)) {
    throw new WhatsAppCompanyLineError('INVALID_TENANT_ID');
  }
  return {
    lineId: input.lineId,
    tenantId: input.tenantId,
    identityGeneration: 1,
    lifecycle: 'pending_verification',
  };
}

export function validateStaffProfile(profile: StaffProfile): StaffProfile {
  if (!profile || typeof profile !== 'object') {
    throw new WhatsAppCompanyLineError('INVALID_STAFF_PROFILE');
  }
  requireUuid(profile.staffProfileId, 'INVALID_STAFF_PROFILE_ID');
  if (!isNonEmptyString(profile.tenantId) || !isNonEmptyString(profile.displayName)) {
    throw new WhatsAppCompanyLineError('INVALID_STAFF_PROFILE');
  }
  if (profile.platformUserId !== undefined && !isNonEmptyString(profile.platformUserId)) {
    throw new WhatsAppCompanyLineError('INVALID_PLATFORM_USER_ID');
  }
  if (profile.status !== 'active' && profile.status !== 'inactive') {
    throw new WhatsAppCompanyLineError('INVALID_STAFF_PROFILE');
  }
  return profile;
}

/**
 * Activates a line only from explicit, consistent verification evidence.
 * The trusted provider/admin adapter is responsible for authenticating the evidence source;
 * this domain contract checks required fields and consistency, not provider authenticity.
 */
export function verifyWhatsAppCompanyLineIdentity(
  line: WhatsAppCompanyLine,
  evidence: PhoneIdentityEvidence,
): IdentifiedWhatsAppCompanyLine {
  validateLineIdentity(line);
  if (line.lifecycle !== 'pending_verification') {
    throw new WhatsAppCompanyLineError('INVALID_LIFECYCLE_TRANSITION');
  }
  const phoneIdentity = verifyEvidence(evidence, line);
  return { ...line, lifecycle: 'active', phoneIdentity };
}

/** Existing stored data remains attributable to verified, disconnected, or retired generations. */
export function requireVerifiedIdentityForData(line: WhatsAppCompanyLine): VerifiedPhoneIdentity {
  validateLineIdentity(line);
  if (line.lifecycle === 'pending_verification') {
    throw new WhatsAppCompanyLineError('LINE_IDENTITY_NOT_VERIFIED');
  }
  const verifiedIdentity = verifyEvidence(line.phoneIdentity?.evidence, line);
  if (line.phoneIdentity.e164PhoneNumber !== verifiedIdentity.e164PhoneNumber) {
    throw new WhatsAppCompanyLineError('PHONE_NUMBER_MISMATCH');
  }
  return verifiedIdentity;
}

export function disconnectWhatsAppCompanyLine(
  line: WhatsAppCompanyLine,
): IdentifiedWhatsAppCompanyLine {
  validateLineIdentity(line);
  if (line.lifecycle !== 'active') {
    throw new WhatsAppCompanyLineError('INVALID_LIFECYCLE_TRANSITION');
  }
  requireVerifiedIdentityForData(line);
  return { ...line, lifecycle: 'disconnected' };
}

export function reconnectWhatsAppCompanyLine(
  line: WhatsAppCompanyLine,
  evidence: PhoneIdentityEvidence,
): IdentifiedWhatsAppCompanyLine {
  validateLineIdentity(line);
  if (line.lifecycle !== 'disconnected') {
    throw new WhatsAppCompanyLineError('INVALID_LIFECYCLE_TRANSITION');
  }
  const existingIdentity = requireVerifiedIdentityForData(line);
  const currentEvidence = verifyEvidence(evidence, line);
  if (
    existingIdentity.e164PhoneNumber !== currentEvidence.e164PhoneNumber ||
    existingIdentity.evidence.providerAccountReference !==
      currentEvidence.evidence.providerAccountReference
  ) {
    throw new WhatsAppCompanyLineError('IDENTITY_GENERATION_CHANGE_REQUIRED');
  }
  return { ...line, lifecycle: 'active', phoneIdentity: currentEvidence };
}

export function rollOverWhatsAppCompanyLineIdentity(
  line: WhatsAppCompanyLine,
  input: {
    readonly auditId: string;
    readonly changedByUserId: string;
    readonly reason: string;
    readonly occurredAt: string;
  },
): {
  readonly previousGeneration: IdentifiedWhatsAppCompanyLine;
  readonly nextGeneration: PendingWhatsAppCompanyLine;
  readonly audit: IdentityGenerationAudit;
} {
  validateLineIdentity(line);
  if (line.lifecycle !== 'active' && line.lifecycle !== 'disconnected') {
    throw new WhatsAppCompanyLineError('INVALID_LIFECYCLE_TRANSITION');
  }
  requireVerifiedIdentityForData(line);
  requireUuid(input?.auditId);
  requireReason(input?.changedByUserId);
  requireReason(input?.reason);
  requireTimestamp(input?.occurredAt);
  if (line.identityGeneration === Number.MAX_SAFE_INTEGER) {
    throw new WhatsAppCompanyLineError('IDENTITY_GENERATION_EXHAUSTED');
  }

  const nextGenerationNumber = line.identityGeneration + 1;
  const previousGeneration: IdentifiedWhatsAppCompanyLine = { ...line, lifecycle: 'retired' };
  const nextGeneration: PendingWhatsAppCompanyLine = {
    lineId: line.lineId,
    tenantId: line.tenantId,
    identityGeneration: nextGenerationNumber,
    lifecycle: 'pending_verification',
  };
  const audit: IdentityGenerationAudit = {
    auditId: input.auditId,
    action: 'identity_generation_rolled_over',
    lineId: line.lineId,
    tenantId: line.tenantId,
    previousGeneration: line.identityGeneration,
    nextGeneration: nextGenerationNumber,
    changedByUserId: input.changedByUserId,
    reason: input.reason,
    occurredAt: input.occurredAt,
  };
  return { previousGeneration, nextGeneration, audit };
}

export function recordWhatsAppLineAssignment(
  line: WhatsAppCompanyLine,
  history: readonly LineAssignmentEvent[],
  staffProfiles: readonly StaffProfile[],
  input: {
    readonly auditId: string;
    readonly assignedStaffProfileId: string | null;
    readonly changedByUserId: string;
    readonly reason: string;
    readonly occurredAt: string;
  },
): {
  readonly line: WhatsAppCompanyLine;
  readonly assignmentHistory: readonly LineAssignmentEvent[];
} {
  validateLineIdentity(line);
  if (!Array.isArray(history) || !Array.isArray(staffProfiles)) {
    throw new WhatsAppCompanyLineError('INVALID_AUDIT_RECORD');
  }

  const auditIds = new Set<string>();
  let previousStaffProfileId: string | null = null;
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const event of history) {
    if (!event || typeof event !== 'object') {
      throw new WhatsAppCompanyLineError('INVALID_AUDIT_RECORD');
    }
    if (event.lineId !== line.lineId || event.tenantId !== line.tenantId) {
      throw new WhatsAppCompanyLineError('ASSIGNMENT_SCOPE_MISMATCH');
    }
    requireUuid(event.auditId);
    if (auditIds.has(event.auditId)) {
      throw new WhatsAppCompanyLineError('DUPLICATE_AUDIT_ID');
    }
    auditIds.add(event.auditId);
    if (event.previousStaffProfileId !== null) {
      requireUuid(event.previousStaffProfileId, 'INVALID_STAFF_PROFILE_ID');
    }
    if (event.assignedStaffProfileId !== null) {
      requireUuid(event.assignedStaffProfileId, 'INVALID_STAFF_PROFILE_ID');
    }
    if (event.previousStaffProfileId !== previousStaffProfileId) {
      throw new WhatsAppCompanyLineError('ASSIGNMENT_HISTORY_DISCONTINUOUS');
    }
    requireReason(event.changedByUserId);
    requireReason(event.reason);
    requireTimestamp(event.occurredAt);
    const eventTimestamp = Date.parse(event.occurredAt);
    if (eventTimestamp < previousTimestamp) {
      throw new WhatsAppCompanyLineError('ASSIGNMENT_TIMESTAMP_DECREASED');
    }
    previousTimestamp = eventTimestamp;
    previousStaffProfileId = event.assignedStaffProfileId;
  }

  requireUuid(input?.auditId);
  if (auditIds.has(input.auditId)) {
    throw new WhatsAppCompanyLineError('DUPLICATE_AUDIT_ID');
  }
  if (input.assignedStaffProfileId !== null) {
    requireUuid(input.assignedStaffProfileId, 'INVALID_STAFF_PROFILE_ID');
    const candidates = staffProfiles.filter(
      (profile) =>
        profile &&
        typeof profile === 'object' &&
        typeof profile.staffProfileId === 'string' &&
        profile.staffProfileId.toLowerCase() === input.assignedStaffProfileId,
    );
    if (candidates.length === 0) {
      throw new WhatsAppCompanyLineError('UNKNOWN_STAFF_PROFILE');
    }
    if (candidates.length > 1) {
      throw new WhatsAppCompanyLineError('AMBIGUOUS_STAFF_PROFILE');
    }
    const [profile] = candidates;
    requireUuid(profile.staffProfileId, 'INVALID_STAFF_PROFILE_ID');
    if (
      !isNonEmptyString(profile.tenantId) ||
      !isNonEmptyString(profile.displayName) ||
      (profile.platformUserId !== undefined && !isNonEmptyString(profile.platformUserId)) ||
      (profile.status !== 'active' && profile.status !== 'inactive')
    ) {
      throw new WhatsAppCompanyLineError('INVALID_STAFF_PROFILE');
    }
    if (profile.tenantId !== line.tenantId) {
      throw new WhatsAppCompanyLineError('STAFF_PROFILE_TENANT_MISMATCH');
    }
    if (profile.status !== 'active') {
      throw new WhatsAppCompanyLineError('STAFF_PROFILE_INACTIVE');
    }
  }
  requireReason(input.changedByUserId);
  requireReason(input.reason);
  requireTimestamp(input.occurredAt);
  if (Date.parse(input.occurredAt) < previousTimestamp) {
    throw new WhatsAppCompanyLineError('ASSIGNMENT_TIMESTAMP_DECREASED');
  }

  const event: LineAssignmentEvent = {
    auditId: input.auditId,
    lineId: line.lineId,
    tenantId: line.tenantId,
    previousStaffProfileId,
    assignedStaffProfileId: input.assignedStaffProfileId,
    changedByUserId: input.changedByUserId,
    reason: input.reason,
    occurredAt: input.occurredAt,
  };
  return { line, assignmentHistory: [...history, event] };
}
