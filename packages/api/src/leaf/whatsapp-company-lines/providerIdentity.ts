import { WhatsAppCompanyLineError } from './types';
import type { VerifiedPhoneIdentityEvidence } from './types';

const phoneJidPattern = /^([1-9]\d{1,14})@s\.whatsapp\.net$/;
const e164Pattern = /^\+[1-9]\d{1,14}$/;

export interface WhatsAppPhoneIdentityObservation {
  /** Internal provider account reference; never a store path, credential, or session secret. */
  readonly providerAccountReference: string;
  readonly phoneNumber: string;
  readonly source: 'wacli_auth_status_v0.20.0';
  readonly observedAt: string;
}

export interface WhatsAppPhoneIdentityConfirmation {
  readonly tenantId: string;
  readonly lineId: string;
  readonly identityGeneration: number;
  readonly confirmedPhoneNumber: string;
  readonly confirmedByUserId: string;
  readonly verificationReference: string;
  readonly verifiedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireCanonicalTimestamp(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(Date.parse(value)).toISOString() !== value
  ) {
    throw new WhatsAppCompanyLineError('OBSERVATION_TIMESTAMP_INVALID');
  }
}

/**
 * Parses only the public JSON result of `wacli auth status --json`.
 * This function does not launch wacli or access its session store.
 * A returned observation is a candidate only; an authorized administrator must confirm it
 * before a trusted adapter creates verified line evidence or associates any source data.
 */
export function parseWacliPhoneIdentityObservation(
  output: unknown,
  context: {
    readonly providerAccountReference: string;
    readonly observedAt: string;
  },
): WhatsAppPhoneIdentityObservation {
  let status: unknown = output;
  if (typeof output === 'string') {
    try {
      status = JSON.parse(output) as unknown;
    } catch {
      throw new WhatsAppCompanyLineError('PROVIDER_STATUS_INVALID');
    }
  }
  if (!isRecord(status)) {
    throw new WhatsAppCompanyLineError('PROVIDER_STATUS_INVALID');
  }

  // wacli v0.20.0 wraps command output in { success, data, error }.
  // Accept only that exact successful envelope; never infer identity from a
  // partial/error response or from fields inherited through the prototype.
  const success = Object.getOwnPropertyDescriptor(status, 'success');
  const data = Object.getOwnPropertyDescriptor(status, 'data');
  const error = Object.getOwnPropertyDescriptor(status, 'error');
  if (
    !success ||
    !Object.prototype.hasOwnProperty.call(success, 'value') ||
    success.value !== true ||
    !data ||
    !Object.prototype.hasOwnProperty.call(data, 'value') ||
    !isRecord(data.value) ||
    !error ||
    !Object.prototype.hasOwnProperty.call(error, 'value') ||
    error.value !== null
  ) {
    throw new WhatsAppCompanyLineError('PROVIDER_STATUS_INVALID');
  }

  const providerData = data.value;
  const authenticated = Object.getOwnPropertyDescriptor(providerData, 'authenticated');
  if (!authenticated || !Object.prototype.hasOwnProperty.call(authenticated, 'value')) {
    throw new WhatsAppCompanyLineError('PROVIDER_STATUS_INVALID');
  }
  if (authenticated.value === false) {
    throw new WhatsAppCompanyLineError('PROVIDER_NOT_AUTHENTICATED');
  }
  if (authenticated.value !== true) {
    throw new WhatsAppCompanyLineError('PROVIDER_STATUS_INVALID');
  }

  const linkedJid = Object.getOwnPropertyDescriptor(providerData, 'linked_jid');
  if (!linkedJid || !Object.prototype.hasOwnProperty.call(linkedJid, 'value')) {
    throw new WhatsAppCompanyLineError('PHONE_IDENTITY_UNAVAILABLE');
  }
  if (typeof linkedJid.value !== 'string' || linkedJid.value.length === 0) {
    throw new WhatsAppCompanyLineError('PHONE_IDENTITY_UNAVAILABLE');
  }

  const match = phoneJidPattern.exec(linkedJid.value);
  if (!match) {
    throw new WhatsAppCompanyLineError('PHONE_IDENTITY_UNAVAILABLE');
  }
  const phoneNumber = `+${match[1]}`;
  if (!e164Pattern.test(phoneNumber)) {
    throw new WhatsAppCompanyLineError('PHONE_IDENTITY_UNAVAILABLE');
  }

  const conveniencePhone = Object.getOwnPropertyDescriptor(providerData, 'phone');
  if (
    conveniencePhone &&
    (!Object.prototype.hasOwnProperty.call(conveniencePhone, 'value') ||
      typeof conveniencePhone.value !== 'string' ||
      conveniencePhone.value !== match[1])
  ) {
    throw new WhatsAppCompanyLineError('PHONE_IDENTITY_AMBIGUOUS');
  }
  if (
    typeof context?.providerAccountReference !== 'string' ||
    context.providerAccountReference.length === 0 ||
    context.providerAccountReference.trim() !== context.providerAccountReference
  ) {
    throw new WhatsAppCompanyLineError('PROVIDER_ACCOUNT_REFERENCE_INVALID');
  }
  requireCanonicalTimestamp(context.observedAt);

  return {
    providerAccountReference: context.providerAccountReference,
    phoneNumber,
    source: 'wacli_auth_status_v0.20.0',
    observedAt: context.observedAt,
  };
}

/** Converts a server-read provider observation into evidence only after an explicit admin match. */
export function confirmWhatsAppPhoneIdentity(
  observation: WhatsAppPhoneIdentityObservation,
  confirmation: WhatsAppPhoneIdentityConfirmation,
): VerifiedPhoneIdentityEvidence {
  if (
    !observation ||
    typeof observation !== 'object' ||
    observation.source !== 'wacli_auth_status_v0.20.0' ||
    !e164Pattern.test(observation.phoneNumber) ||
    typeof observation.providerAccountReference !== 'string' ||
    observation.providerAccountReference.length === 0 ||
    observation.providerAccountReference.trim() !== observation.providerAccountReference
  ) {
    throw new WhatsAppCompanyLineError('PHONE_IDENTITY_UNAVAILABLE');
  }
  requireCanonicalTimestamp(observation.observedAt);
  if (
    !confirmation ||
    typeof confirmation !== 'object' ||
    typeof confirmation.tenantId !== 'string' ||
    confirmation.tenantId.length === 0 ||
    confirmation.tenantId.trim() !== confirmation.tenantId ||
    typeof confirmation.lineId !== 'string' ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(confirmation.lineId) ||
    !Number.isSafeInteger(confirmation.identityGeneration) ||
    confirmation.identityGeneration < 1 ||
    confirmation.confirmedPhoneNumber !== observation.phoneNumber
  ) {
    throw new WhatsAppCompanyLineError(
      confirmation?.confirmedPhoneNumber !== observation.phoneNumber
        ? 'PHONE_NUMBER_MISMATCH'
        : 'IDENTITY_EVIDENCE_INVALID',
    );
  }
  if (
    typeof confirmation.confirmedByUserId !== 'string' ||
    confirmation.confirmedByUserId.length === 0 ||
    confirmation.confirmedByUserId.trim() !== confirmation.confirmedByUserId ||
    typeof confirmation.verificationReference !== 'string' ||
    confirmation.verificationReference.length === 0 ||
    confirmation.verificationReference.trim() !== confirmation.verificationReference
  ) {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_INVALID');
  }
  requireCanonicalTimestamp(confirmation.verifiedAt);
  return {
    verificationStatus: 'verified',
    tenantId: confirmation.tenantId,
    lineId: confirmation.lineId,
    identityGeneration: confirmation.identityGeneration,
    providerAccountReference: observation.providerAccountReference,
    observedPhoneNumber: observation.phoneNumber,
    observedAt: observation.observedAt,
    sourceKind: observation.source,
    sourceReference: `${observation.source}:${observation.providerAccountReference}:${observation.observedAt}`,
    verifiedAt: confirmation.verifiedAt,
    verifiedByUserId: confirmation.confirmedByUserId,
    verificationReference: confirmation.verificationReference,
  };
}
