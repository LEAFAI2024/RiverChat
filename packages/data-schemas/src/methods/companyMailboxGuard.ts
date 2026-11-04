import type { MailboxAddressClaimMethods } from '~/types/mailboxAddressClaim';
import type { CompanyMailboxMethods } from './companyMailbox';
import { canonicalizeMailboxAddress } from './mailboxAddressClaim';
import { setMailboxAddressClaimState } from './claimState';

export class CompanyMailboxAddressError extends Error {
  readonly code = 'COMPANY_MAILBOX_ADDRESS_CONFLICT';
  constructor() {
    super('COMPANY_MAILBOX_ADDRESS_CONFLICT');
  }
}

type ClaimMethods = Pick<
  MailboxAddressClaimMethods,
  'claimMailboxAddress' | 'findMailboxAddressClaim' | 'updateMailboxAddressClaimState'
>;

/** All company mailbox mutations use the same fence as migration and private mailbox writes. */
export function guardCompanyMailboxWrites(
  mongoose: typeof import('mongoose'),
  methods: CompanyMailboxMethods,
  claims: ClaimMethods,
  withFence: <T>(tenantId: string, operation: () => Promise<T>) => Promise<T>,
): CompanyMailboxMethods {
  return {
    ...methods,
    async createCompanyMailbox(input) {
      if (input.id !== undefined && !/^[a-f0-9]{24}$/.test(input.id)) {
        throw new TypeError('COMPANY_MAILBOX_OBJECT_ID_INVALID');
      }
      const emailAddress = canonicalizeMailboxAddress(input.emailAddress);
      const result = await withFence(input.tenantId, async () => {
        const id = input.id ?? new mongoose.Types.ObjectId().toString();
        const reserved = await claims.claimMailboxAddress({
          tenantId: input.tenantId,
          emailAddress,
          mailboxType: 'company',
          mailboxId: id,
        });
        if (reserved.kind === 'conflict' || reserved.claim.state !== 'active') {
          return { ok: false as const };
        }
        if (reserved.kind === 'already_claimed') {
          const existing = await methods.findCompanyMailboxById(id, input.tenantId);
          if (existing) {
            if (canonicalizeMailboxAddress(existing.emailAddress) !== emailAddress) {
              throw new Error('COMPANY_MAILBOX_ADDRESS_CLAIM_IDENTITY_INVALID');
            }
            return { ok: true as const, value: existing };
          }
        }
        try {
          const value = await methods.createCompanyMailbox({ ...input, id, emailAddress });
          return { ok: true as const, value };
        } catch (writeError) {
          let existing;
          try {
            existing = await methods.findCompanyMailboxById(id, input.tenantId);
          } catch {
            throw writeError;
          }
          if (existing) {
            if (canonicalizeMailboxAddress(existing.emailAddress) !== emailAddress) {
              throw new Error('COMPANY_MAILBOX_ADDRESS_CLAIM_IDENTITY_INVALID');
            }
            return { ok: true as const, value: existing };
          }
          await setMailboxAddressClaimState(claims, reserved.claim, 'disabled');
          throw writeError;
        }
      });
      if (!result.ok) throw new CompanyMailboxAddressError();
      return result.value;
    },
    async updateCompanyMailbox(input) {
      const emailAddress =
        input.fields.emailAddress === undefined
          ? undefined
          : canonicalizeMailboxAddress(input.fields.emailAddress);
      const result = await withFence(input.tenantId, async () => {
        const current = await methods.findCompanyMailboxById(input.id, input.tenantId);
        if (!current || current.revision !== input.expectedRevision)
          return { ok: true as const, value: null };
        const oldAddress = canonicalizeMailboxAddress(current.emailAddress);
        const oldClaimResult = await claims.findMailboxAddressClaim({
          tenantId: input.tenantId,
          emailAddress: oldAddress,
        });
        if (
          oldClaimResult.kind !== 'found' ||
          oldClaimResult.claim.mailboxType !== 'company' ||
          oldClaimResult.claim.mailboxId !== input.id ||
          oldClaimResult.claim.ownerUserId !== undefined ||
          oldClaimResult.claim.state !== 'active'
        ) {
          return { ok: false as const };
        }

        if (!emailAddress || emailAddress === oldAddress) {
          const value = await methods.updateCompanyMailbox({
            ...input,
            fields: { ...input.fields, ...(emailAddress === undefined ? {} : { emailAddress }) },
          });
          return { ok: true as const, value };
        }

        const reserved = await claims.claimMailboxAddress({
          tenantId: input.tenantId,
          emailAddress,
          mailboxType: 'company',
          mailboxId: input.id,
        });
        if (reserved.kind === 'conflict' || reserved.claim.state !== 'active') {
          return { ok: false as const };
        }

        const completeRename = async () =>
          setMailboxAddressClaimState(claims, oldClaimResult.claim, 'disabled');
        try {
          const value = await methods.updateCompanyMailbox({
            ...input,
            fields: { ...input.fields, emailAddress },
          });
          if (!value) {
            await setMailboxAddressClaimState(claims, reserved.claim, 'disabled');
            return { ok: true as const, value: null };
          }
          await completeRename();
          return { ok: true as const, value };
        } catch (writeError) {
          let latest;
          try {
            latest = await methods.findCompanyMailboxById(input.id, input.tenantId);
          } catch {
            throw writeError;
          }
          if (
            latest &&
            latest.revision === input.expectedRevision + 1 &&
            canonicalizeMailboxAddress(latest.emailAddress) === emailAddress
          ) {
            await completeRename();
            return { ok: true as const, value: latest };
          }
          if (
            latest &&
            latest.revision === input.expectedRevision &&
            canonicalizeMailboxAddress(latest.emailAddress) === oldAddress
          ) {
            await setMailboxAddressClaimState(claims, reserved.claim, 'disabled');
          }
          throw writeError;
        }
      });
      if (!result.ok) throw new CompanyMailboxAddressError();
      return result.value;
    },
  };
}
