import type {
  ClaimMailboxAddressInput,
  ClaimMailboxAddressResult,
  FindMailboxAddressClaimResult,
  IMailboxAddressClaimDocument,
  MailboxAddressClaimMethods,
  MailboxAddressClaimRecord,
  UpdateMailboxAddressClaimStateInput,
  UpdateMailboxAddressClaimStateResult,
} from '~/types/mailboxAddressClaim';
import { createMailboxAddressClaimModel } from '~/models/mailboxAddressClaim';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

export type { MailboxAddressClaimMethods } from '~/types/mailboxAddressClaim';

export class MailboxAddressClaimUnavailableError extends Error {
  readonly code = 'MAILBOX_ADDRESS_CLAIM_STORE_UNAVAILABLE';
  readonly cause: unknown;

  constructor(cause: unknown) {
    super('Mailbox address claim storage is unavailable');
    this.name = 'MailboxAddressClaimUnavailableError';
    this.cause = cause;
  }
}

export function canonicalizeMailboxAddress(emailAddress: string): string {
  if (typeof emailAddress !== 'string') throw new TypeError('MAILBOX_ADDRESS_REQUIRED');
  const canonicalAddress = emailAddress.trim().toLowerCase();
  const separator = canonicalAddress.indexOf('@');
  const localPart = canonicalAddress.slice(0, separator);
  const domain = canonicalAddress.slice(separator + 1);
  const domainLabels = domain.split('.');
  if (
    !canonicalAddress ||
    canonicalAddress.length > 320 ||
    separator <= 0 ||
    canonicalAddress.indexOf('@') !== canonicalAddress.lastIndexOf('@') ||
    localPart.length > 64 ||
    domain.length > 255 ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(localPart) ||
    domainLabels.length < 2 ||
    domainLabels.some(
      (label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
    ) ||
    !/[a-z]/i.test(domainLabels[domainLabels.length - 1] ?? '')
  ) {
    throw new TypeError('MAILBOX_ADDRESS_INVALID');
  }
  return canonicalAddress;
}

function bindTenantId(requestedTenantId: string): string {
  const activeTenantId = getTenantId();
  if (!activeTenantId || activeTenantId === SYSTEM_TENANT_ID) {
    throw new TypeError('MAILBOX_ADDRESS_TENANT_CONTEXT_REQUIRED');
  }
  const normalizedTenantId = requestedTenantId.trim();
  if (normalizedTenantId !== activeTenantId) {
    throw new TypeError('MAILBOX_ADDRESS_TENANT_MISMATCH');
  }
  return activeTenantId;
}

function validateIdentity(input: {
  tenantId: string;
  mailboxType: 'company' | 'private';
  mailboxId: string;
  ownerUserId?: string;
}): void {
  if (typeof input.tenantId !== 'string' || !input.tenantId.trim())
    throw new TypeError('MAILBOX_ADDRESS_TENANT_REQUIRED');
  if (input.tenantId.trim().length > 128) throw new TypeError('MAILBOX_ADDRESS_TENANT_INVALID');
  if (input.mailboxType !== 'company' && input.mailboxType !== 'private')
    throw new TypeError('MAILBOX_ADDRESS_TYPE_INVALID');
  if (
    typeof input.mailboxId !== 'string' ||
    !input.mailboxId.trim() ||
    input.mailboxId.trim().length > 128
  )
    throw new TypeError('MAILBOX_ADDRESS_MAILBOX_ID_REQUIRED');
  if (input.mailboxType === 'private' && (!input.ownerUserId || !input.ownerUserId.trim()))
    throw new TypeError('MAILBOX_ADDRESS_PRIVATE_OWNER_REQUIRED');
  if (input.ownerUserId?.trim() && input.ownerUserId.trim().length > 128)
    throw new TypeError('MAILBOX_ADDRESS_OWNER_INVALID');
}

function toRecord(row: IMailboxAddressClaimDocument): MailboxAddressClaimRecord {
  return {
    id: row._id.toString(),
    tenantId: row.tenantId,
    canonicalAddress: row.canonicalAddress,
    mailboxType: row.mailboxType,
    mailboxId: row.mailboxId,
    ...(row.ownerUserId ? { ownerUserId: row.ownerUserId } : {}),
    state: row.state,
    revision: row.revision,
    ...(row.createdAt ? { createdAt: new Date(row.createdAt) } : {}),
    ...(row.updatedAt ? { updatedAt: new Date(row.updatedAt) } : {}),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export function createMailboxAddressClaimMethods(
  mongoose: typeof import('mongoose'),
): MailboxAddressClaimMethods {
  const Claim = createMailboxAddressClaimModel(mongoose);
  let indexReady: Promise<void> | undefined;

  async function ensureUniqueAddressIndex(): Promise<void> {
    indexReady ??= (async () => {
      await Claim.init();
      const indexes = await Claim.listIndexes();
      const uniqueAddressIndex = indexes.some(
        (index) =>
          index.unique === true &&
          index.sparse !== true &&
          !index.partialFilterExpression &&
          (!index.collation || index.collation.locale === 'simple') &&
          index.key.tenantId === 1 &&
          index.key.canonicalAddress === 1 &&
          Object.keys(index.key).length === 2,
      );
      if (!uniqueAddressIndex) throw new Error('MAILBOX_ADDRESS_UNIQUE_INDEX_MISSING');
    })();
    try {
      await indexReady;
    } catch (error) {
      indexReady = undefined;
      throw new MailboxAddressClaimUnavailableError(error);
    }
  }

  async function findByCanonicalAddress(
    tenantId: string,
    canonicalAddress: string,
  ): Promise<IMailboxAddressClaimDocument | null> {
    try {
      await ensureUniqueAddressIndex();
      return await Claim.findOne({ tenantId, canonicalAddress }).exec();
    } catch (error) {
      throw new MailboxAddressClaimUnavailableError(error);
    }
  }

  async function claimMailboxAddress(
    input: ClaimMailboxAddressInput,
  ): Promise<ClaimMailboxAddressResult> {
    validateIdentity(input);
    const tenantId = bindTenantId(input.tenantId);
    const canonicalAddress = canonicalizeMailboxAddress(input.emailAddress);
    const claim = {
      tenantId,
      canonicalAddress,
      mailboxType: input.mailboxType,
      mailboxId: input.mailboxId.trim(),
      ...(input.ownerUserId?.trim() ? { ownerUserId: input.ownerUserId.trim() } : {}),
      state: 'active' as const,
    };
    try {
      await ensureUniqueAddressIndex();
      const row = await Claim.create(claim);
      return { kind: 'claimed', claim: toRecord(row) };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw new MailboxAddressClaimUnavailableError(error);
    }

    const existing = await findByCanonicalAddress(claim.tenantId, canonicalAddress);
    if (
      existing &&
      existing.mailboxType === claim.mailboxType &&
      existing.mailboxId === claim.mailboxId &&
      existing.ownerUserId === claim.ownerUserId &&
      existing.state === 'active'
    ) {
      return { kind: 'already_claimed', claim: toRecord(existing) };
    }
    if (
      existing &&
      existing.state !== 'active' &&
      existing.mailboxType === claim.mailboxType &&
      (claim.mailboxType === 'company' || existing.ownerUserId === claim.ownerUserId)
    ) {
      try {
        const reassigned = await Claim.findOneAndUpdate(
          {
            tenantId: claim.tenantId,
            canonicalAddress,
            state: existing.state,
            revision: existing.revision,
          },
          {
            $set: claim,
            ...(claim.ownerUserId ? {} : { $unset: { ownerUserId: 1 } }),
            $inc: { revision: 1 },
          },
          { new: true, runValidators: true },
        ).exec();
        if (reassigned) return { kind: 'claimed', claim: toRecord(reassigned) };
      } catch (error) {
        throw new MailboxAddressClaimUnavailableError(error);
      }
      const latest = await findByCanonicalAddress(claim.tenantId, canonicalAddress);
      if (
        latest &&
        latest.mailboxType === claim.mailboxType &&
        latest.mailboxId === claim.mailboxId &&
        latest.ownerUserId === claim.ownerUserId &&
        latest.state === 'active'
      ) {
        return { kind: 'already_claimed', claim: toRecord(latest) };
      }
    }
    return { kind: 'conflict' };
  }

  async function findMailboxAddressClaim(input: {
    tenantId: string;
    emailAddress: string;
  }): Promise<FindMailboxAddressClaimResult> {
    if (typeof input.tenantId !== 'string' || !input.tenantId.trim())
      throw new TypeError('MAILBOX_ADDRESS_TENANT_REQUIRED');
    const tenantId = bindTenantId(input.tenantId);
    const canonicalAddress = canonicalizeMailboxAddress(input.emailAddress);
    const row = await findByCanonicalAddress(tenantId, canonicalAddress);
    return row ? { kind: 'found', claim: toRecord(row) } : { kind: 'not_found' };
  }

  async function updateMailboxAddressClaimState(
    input: UpdateMailboxAddressClaimStateInput,
  ): Promise<UpdateMailboxAddressClaimStateResult> {
    validateIdentity(input);
    const tenantId = bindTenantId(input.tenantId);
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)
      throw new TypeError('MAILBOX_ADDRESS_REVISION_INVALID');
    const canonicalAddress = canonicalizeMailboxAddress(input.emailAddress);
    const filter = {
      tenantId,
      canonicalAddress,
      mailboxType: input.mailboxType,
      mailboxId: input.mailboxId.trim(),
      ...(input.ownerUserId?.trim() ? { ownerUserId: input.ownerUserId.trim() } : {}),
      revision: input.expectedRevision,
    };
    let row: IMailboxAddressClaimDocument | null;
    try {
      await ensureUniqueAddressIndex();
      row = await Claim.findOneAndUpdate(
        filter,
        { $set: { state: input.state }, $inc: { revision: 1 } },
        { new: true, runValidators: true },
      ).exec();
    } catch (error) {
      throw new MailboxAddressClaimUnavailableError(error);
    }
    if (row) return { kind: 'updated', claim: toRecord(row) };

    const existing = await findByCanonicalAddress(filter.tenantId, canonicalAddress);
    if (!existing) return { kind: 'not_found' };
    if (
      existing.mailboxType !== filter.mailboxType ||
      existing.mailboxId !== filter.mailboxId ||
      existing.ownerUserId !== filter.ownerUserId
    ) {
      return { kind: 'owner_mismatch' };
    }
    return { kind: 'revision_conflict' };
  }

  return {
    claimMailboxAddress,
    findMailboxAddressClaim,
    updateMailboxAddressClaimState,
  };
}
