import { WhatsAppCompanyLineError } from './types';

const phoneJidPattern = /^([1-9]\d{1,14})@s\.whatsapp\.net$/;
const e164Pattern = /^\+[1-9]\d{1,14}$/;

export interface WhatsAppPhoneIdentityObservation {
  /** Internal provider account reference; never a store path, credential, or session secret. */
  readonly providerAccountReference: string;
  readonly phoneNumber: string;
  readonly source: 'wacli_auth_status_v0.20.0';
  readonly observedAt: string;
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
  const authenticated = Object.getOwnPropertyDescriptor(status, 'authenticated');
  if (!authenticated || !Object.prototype.hasOwnProperty.call(authenticated, 'value')) {
    throw new WhatsAppCompanyLineError('PROVIDER_STATUS_INVALID');
  }
  if (authenticated.value !== true) {
    throw new WhatsAppCompanyLineError('PROVIDER_NOT_AUTHENTICATED');
  }
  const linkedJid = Object.getOwnPropertyDescriptor(status, 'linked_jid');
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

  const conveniencePhone = Object.getOwnPropertyDescriptor(status, 'phone');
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
