import type { Document } from 'mongoose';

export type MailboxAddressType = 'company' | 'private';
export type MailboxAddressClaimState = 'active' | 'disabled' | 'revoked';

export interface IMailboxAddressClaim {
  tenantId: string;
  canonicalAddress: string;
  mailboxType: MailboxAddressType;
  mailboxId: string;
  ownerUserId?: string;
  state: MailboxAddressClaimState;
  revision: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IMailboxAddressClaimDocument extends IMailboxAddressClaim, Document {}

export interface MailboxAddressClaimRecord extends IMailboxAddressClaim {
  id: string;
}

export interface ClaimMailboxAddressInput {
  tenantId: string;
  emailAddress: string;
  mailboxType: MailboxAddressType;
  mailboxId: string;
  ownerUserId?: string;
}

export interface UpdateMailboxAddressClaimStateInput {
  tenantId: string;
  emailAddress: string;
  mailboxType: MailboxAddressType;
  mailboxId: string;
  ownerUserId?: string;
  expectedRevision: number;
  state: MailboxAddressClaimState;
}

export type ClaimMailboxAddressResult =
  | { kind: 'claimed'; claim: MailboxAddressClaimRecord }
  | { kind: 'already_claimed'; claim: MailboxAddressClaimRecord }
  | { kind: 'conflict' };

export type FindMailboxAddressClaimResult =
  | { kind: 'found'; claim: MailboxAddressClaimRecord }
  | { kind: 'not_found' };

export type UpdateMailboxAddressClaimStateResult =
  | { kind: 'updated'; claim: MailboxAddressClaimRecord }
  | { kind: 'not_found' }
  | { kind: 'revision_conflict' }
  | { kind: 'owner_mismatch' };

export interface MailboxAddressClaimMethods {
  claimMailboxAddress: (input: ClaimMailboxAddressInput) => Promise<ClaimMailboxAddressResult>;
  findMailboxAddressClaim: (input: {
    tenantId: string;
    emailAddress: string;
  }) => Promise<FindMailboxAddressClaimResult>;
  updateMailboxAddressClaimState: (
    input: UpdateMailboxAddressClaimStateInput,
  ) => Promise<UpdateMailboxAddressClaimStateResult>;
}
