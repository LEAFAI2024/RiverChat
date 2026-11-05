import type { Model } from 'mongoose';
import type {
  FindMailboxAddressClaimResult,
  MailboxAddressClaimRecord,
} from '~/types/mailboxAddressClaim';
import type { ICompanyMailboxDocument } from '~/types/companyMailbox';
import type { IPrivateMailboxDocument } from '~/types/privateMailbox';
import type { MailboxBackfillClaim } from './mailboxBackfill';
import { MAILBOX_ADDRESS_CLAIMS_COLLECTION } from '~/schema/mailboxAddressClaim';
import { createMailboxWriteFenceModel } from '~/models/mailboxWriteFence';
import { createMailboxAddressClaimMethods } from './mailboxAddressClaim';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { createMailboxWriteBlocker } from './mailboxWriteFence';
import { planMailboxBackfill } from './mailboxBackfill';

function toMigrationClaimRecord(value: unknown): MailboxAddressClaimRecord {
  if (typeof value !== 'object' || value === null) {
    throw new Error('MAILBOX_MIGRATION_CLAIM_INVALID');
  }
  const row = value as Record<string, unknown>;
  const id = row._id;
  if (
    typeof id !== 'object' ||
    id === null ||
    !('toString' in id) ||
    typeof id.toString !== 'function' ||
    typeof row.tenantId !== 'string' ||
    typeof row.canonicalAddress !== 'string' ||
    (row.mailboxType !== 'company' && row.mailboxType !== 'private') ||
    typeof row.mailboxId !== 'string' ||
    (row.ownerUserId !== undefined && typeof row.ownerUserId !== 'string') ||
    (row.state !== 'active' && row.state !== 'disabled' && row.state !== 'revoked') ||
    typeof row.revision !== 'number' ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    (row.createdAt !== undefined && !(row.createdAt instanceof Date)) ||
    (row.updatedAt !== undefined && !(row.updatedAt instanceof Date))
  ) {
    throw new Error('MAILBOX_MIGRATION_CLAIM_INVALID');
  }
  return {
    id: id.toString(),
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

/**
 * Run only after every legacy writer has been drained and the tenant fence is blocked.
 * Partial claims are deliberately retained; rerunning resumes without enabling writers.
 */
export function createMailboxClaimMigration(mongoose: typeof import('mongoose')) {
  const companies: Model<ICompanyMailboxDocument> = mongoose.models.CompanyMailbox;
  const personal: Model<IPrivateMailboxDocument> = mongoose.models.PrivateMailbox;
  const fence = createMailboxWriteFenceModel(mongoose);
  if (!companies || !personal || !fence || !mongoose.models.MailboxAddressClaim) {
    throw new Error('MAILBOX_MIGRATION_MODEL_MISSING');
  }
  const claims = createMailboxAddressClaimMethods(mongoose);
  return async (
    tenantId: string,
    options: { dryRun?: boolean } = {},
  ): Promise<
    | { migrated: number }
    | {
        dryRun: true;
        fenceState: 'missing' | 'ready' | 'blocked';
        fenceIndexReady: boolean;
        companyMailboxes: number;
        privateMailboxes: number;
        claimsToCreate: number;
        claimsToDisable: number;
      }
  > => {
    if (!tenantId || tenantId === SYSTEM_TENANT_ID || getTenantId() !== tenantId) {
      throw new Error('MAILBOX_MIGRATION_CONTEXT_INVALID');
    }
    const dryRun = options.dryRun === true;
    if (!dryRun) await fence.init();
    let indexes;
    try {
      indexes = await fence.listIndexes();
    } catch (error) {
      const namespaceMissing =
        typeof error === 'object' && error !== null && 'code' in error && error.code === 26;
      if (!dryRun || !namespaceMissing) throw error;
      indexes = [];
    }
    const fenceIndexReady = indexes.some(
      (index) =>
        index.unique === true &&
        index.sparse !== true &&
        !index.partialFilterExpression &&
        (!index.collation || index.collation.locale === 'simple') &&
        index.key.tenantId === 1 &&
        Object.keys(index.key).length === 1,
    );
    if (!dryRun && !fenceIndexReady) throw new Error('MAILBOX_WRITE_FENCE_INDEX_MISSING');
    async function assertBlocked(): Promise<void> {
      const found = await fence.exists({
        tenantId,
        state: 'blocked',
        lockToken: { $exists: false },
      });
      if (!found) throw new Error('MAILBOX_MIGRATION_FENCE_NOT_BLOCKED');
    }
    async function inventory(): Promise<MailboxBackfillClaim[]> {
      const [companyRows, privateRows] = await Promise.all([
        companies.find({ tenantId }).select('_id tenantId emailAddress active').lean().exec(),
        personal
          .find({ tenantId })
          .select('_id tenantId ownerUserId emailAddress active')
          .lean()
          .exec(),
      ]);
      const plan = planMailboxBackfill(
        [
          ...companyRows.map((row) => ({
            kind: 'company',
            tenantId: row.tenantId,
            mailboxId: row._id.toString(),
            emailAddress: row.emailAddress,
            active: row.active,
          })),
          ...privateRows.map((row) => ({
            kind: 'private',
            tenantId: row.tenantId,
            mailboxId: row._id.toString(),
            ownerUserId: row.ownerUserId,
            emailAddress: row.emailAddress,
            active: row.active,
          })),
        ],
        true,
      );
      if (!plan.ok || plan.claims.some((row) => row.tenantId !== tenantId)) {
        throw new Error('MAILBOX_MIGRATION_INVENTORY_CONFLICT');
      }
      return plan.claims;
    }
    const fenceState = await fence.findOne({ tenantId }).select('state +lockToken').lean().exec();
    if (fenceState && Object.prototype.hasOwnProperty.call(fenceState, 'lockToken')) {
      throw new Error('MAILBOX_MIGRATION_FENCE_BUSY');
    }
    if (!dryRun) await assertBlocked();
    const rows = await inventory();
    const database = mongoose.connection.db;
    if (!database) throw new Error('MAILBOX_MIGRATION_DATABASE_UNAVAILABLE');
    const dryRunClaims = dryRun
      ? await database
          .collection(MAILBOX_ADDRESS_CLAIMS_COLLECTION)
          .find({ tenantId, canonicalAddress: { $in: rows.map((row) => row.emailAddress) } })
          .toArray()
      : undefined;
    const dryRunClaimsByAddress = new Map<string, MailboxAddressClaimRecord[]>();
    for (const rawClaim of dryRunClaims ?? []) {
      const claim = toMigrationClaimRecord(rawClaim);
      const records = dryRunClaimsByAddress.get(claim.canonicalAddress) ?? [];
      records.push(claim);
      dryRunClaimsByAddress.set(claim.canonicalAddress, records);
    }
    let claimsToCreate = 0;
    let claimsToDisable = 0;
    function matches(row: MailboxBackfillClaim, claim: MailboxAddressClaimRecord): boolean {
      return (
        claim.tenantId === tenantId &&
        claim.canonicalAddress === row.emailAddress &&
        claim.mailboxType === row.kind &&
        claim.mailboxId === row.mailboxId &&
        claim.ownerUserId === (row.kind === 'private' ? row.ownerUserId : undefined)
      );
    }
    for (const row of rows) {
      const candidates = dryRunClaimsByAddress.get(row.emailAddress) ?? [];
      if (candidates.length > 1) throw new Error('MAILBOX_MIGRATION_CLAIM_CONFLICT');
      let found: FindMailboxAddressClaimResult;
      if (dryRunClaims === undefined) {
        found = await claims.findMailboxAddressClaim({
          tenantId,
          emailAddress: row.emailAddress,
        });
      } else if (candidates[0]) {
        found = { kind: 'found', claim: candidates[0] };
      } else {
        found = { kind: 'not_found' };
      }
      if (
        found.kind === 'found' &&
        (!matches(row, found.claim) || (row.active && found.claim.state !== 'active'))
      ) {
        throw new Error('MAILBOX_MIGRATION_CLAIM_CONFLICT');
      }
      if (found.kind === 'not_found') claimsToCreate += 1;
      else if (!row.active && found.claim.state === 'active') claimsToDisable += 1;
    }
    if (dryRun) {
      return {
        dryRun: true,
        fenceState: fenceState?.state ?? 'missing',
        fenceIndexReady,
        companyMailboxes: rows.filter((row) => row.kind === 'company').length,
        privateMailboxes: rows.filter((row) => row.kind === 'private').length,
        claimsToCreate,
        claimsToDisable,
      };
    }
    for (const row of rows) {
      await assertBlocked();
      const input = {
        tenantId,
        emailAddress: row.emailAddress,
        mailboxId: row.mailboxId,
        mailboxType: row.kind,
        ...(row.kind === 'private' ? { ownerUserId: row.ownerUserId } : {}),
      };
      const result = await claims.claimMailboxAddress(input);
      if (
        result.kind === 'conflict' ||
        !matches(row, result.claim) ||
        (row.active && result.claim.state !== 'active')
      ) {
        throw new Error('MAILBOX_MIGRATION_CLAIM_CONFLICT');
      }
      if (!row.active && result.claim.state === 'active') {
        const changed = await claims.updateMailboxAddressClaimState({
          ...input,
          expectedRevision: result.claim.revision,
          state: 'disabled',
        });
        if (changed.kind !== 'updated') throw new Error('MAILBOX_MIGRATION_CLAIM_CONFLICT');
      }
    }
    await assertBlocked();
    const after = await inventory();
    const fingerprint = (items: MailboxBackfillClaim[]) =>
      items.map((row) => JSON.stringify(row)).sort();
    if (JSON.stringify(fingerprint(rows)) !== JSON.stringify(fingerprint(after))) {
      throw new Error('MAILBOX_MIGRATION_INVENTORY_CHANGED');
    }
    await assertBlocked();
    return { migrated: rows.length };
  };
}

/** Cutover command: stop writers, migrate every tenant mailbox claim, then open the fence. */
export function createMailboxClaimCutover(mongoose: typeof import('mongoose')) {
  const fence = createMailboxWriteFenceModel(mongoose);
  const block = createMailboxWriteBlocker(mongoose);
  const migrate = createMailboxClaimMigration(mongoose);
  return async (tenantId: string): Promise<{ migrated: number }> => {
    await block(tenantId);
    const result = await migrate(tenantId);
    if (!('migrated' in result)) throw new Error('MAILBOX_MIGRATION_CUTOVER_RESULT_INVALID');
    const opened = await fence
      .updateOne(
        { tenantId, state: 'blocked', lockToken: { $exists: false } },
        { $set: { state: 'ready' } },
      )
      .exec();
    if (opened.modifiedCount !== 1) throw new Error('MAILBOX_WRITE_FENCE_OPEN_FAILED');
    return result;
  };
}
