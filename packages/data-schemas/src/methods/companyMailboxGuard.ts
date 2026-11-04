import type { MailboxAddressClaimMethods } from '~/types/mailboxAddressClaim';
import type { CompanyMailboxMethods } from './companyMailbox';
import { canonicalizeMailboxAddress } from './mailboxAddressClaim';

export class CompanyMailboxAddressError extends Error {
  readonly code = 'COMPANY_MAILBOX_ADDRESS_CONFLICT';
  constructor() {
    super('COMPANY_MAILBOX_ADDRESS_CONFLICT');
  }
}

/** All company mailbox mutations use the same fence as migration and private mailbox writes. */
export function guardCompanyMailboxWrites(
  mongoose: typeof import('mongoose'),
  methods: CompanyMailboxMethods,
  claims: Pick<MailboxAddressClaimMethods, 'claimMailboxAddress' | 'findMailboxAddressClaim'>,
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
        if (reserved.kind !== 'claimed') return { ok: false as const };
        const value = await methods.createCompanyMailbox({ ...input, id, emailAddress });
        return { ok: true as const, value };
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
        const existing = await claims.findMailboxAddressClaim({
          tenantId: input.tenantId,
          emailAddress: current.emailAddress,
        });
        if (
          existing.kind !== 'found' ||
          existing.claim.mailboxType !== 'company' ||
          existing.claim.mailboxId !== input.id ||
          existing.claim.ownerUserId !== undefined ||
          existing.claim.state !== 'active'
        ) {
          return { ok: false as const };
        }
        if (emailAddress && emailAddress !== canonicalizeMailboxAddress(current.emailAddress)) {
          const reserved = await claims.claimMailboxAddress({
            tenantId: input.tenantId,
            emailAddress,
            mailboxType: 'company',
            mailboxId: input.id,
          });
          if (reserved.kind === 'conflict' || reserved.claim.state !== 'active') {
            return { ok: false as const };
          }
        }
        const value = await methods.updateCompanyMailbox({
          ...input,
          fields: { ...input.fields, ...(emailAddress === undefined ? {} : { emailAddress }) },
        });
        return { ok: true as const, value };
      });
      if (!result.ok) throw new CompanyMailboxAddressError();
      return result.value;
    },
  };
}
