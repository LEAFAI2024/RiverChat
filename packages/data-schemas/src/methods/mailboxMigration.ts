import type { Model } from 'mongoose';
import type { MailboxAddressClaimRecord } from '~/types/mailboxAddressClaim';
import type { ICompanyMailboxDocument } from '~/types/companyMailbox';
import type { IPrivateMailboxDocument } from '~/types/privateMailbox';
import type { MailboxBackfillClaim } from './mailboxBackfill';
import { createMailboxAddressClaimMethods } from './mailboxAddressClaim';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { planMailboxBackfill } from './mailboxBackfill';

/**
 * Run only after every legacy writer has been drained and the tenant fence is blocked.
 * Partial claims are deliberately retained; rerunning resumes without enabling writers.
 */
export function createMailboxClaimMigration(mongoose: typeof import('mongoose')) {
  const companies: Model<ICompanyMailboxDocument> = mongoose.models.CompanyMailbox;
  const personal: Model<IPrivateMailboxDocument> = mongoose.models.PrivateMailbox;
  const fence = mongoose.models.MailboxWriteFence;
  if (!companies || !personal || !fence || !mongoose.models.MailboxAddressClaim) {
    throw new Error('MAILBOX_MIGRATION_MODEL_MISSING');
  }
  const claims = createMailboxAddressClaimMethods(mongoose);
  return async (tenantId: string): Promise<{ migrated: number }> => {
    if (!tenantId || tenantId === SYSTEM_TENANT_ID || getTenantId() !== tenantId) {
      throw new Error('MAILBOX_MIGRATION_CONTEXT_INVALID');
    }
    await fence.init();
    const indexes = await fence.listIndexes();
    if (
      !indexes.some(
        (index) =>
          index.unique === true &&
          index.sparse !== true &&
          !index.partialFilterExpression &&
          (!index.collation || index.collation.locale === 'simple') &&
          index.key.tenantId === 1 &&
          Object.keys(index.key).length === 1,
      )
    ) {
      throw new Error('MAILBOX_WRITE_FENCE_INDEX_MISSING');
    }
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
    await assertBlocked();
    const rows = await inventory();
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
      const found = await claims.findMailboxAddressClaim({
        tenantId,
        emailAddress: row.emailAddress,
      });
      if (
        found.kind === 'found' &&
        (!matches(row, found.claim) || (row.active && found.claim.state !== 'active'))
      ) {
        throw new Error('MAILBOX_MIGRATION_CLAIM_CONFLICT');
      }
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
