import type { IPrivateMailboxDocument, PrivateMailboxIdentity } from '~/types/privateMailbox';
import { runAsSystem, tenantStorage, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { createPrivateMailboxModel } from '~/models/privateMailbox';

type Owner = { tenantId: string; userId: string };
type Credential = {
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  sealedCredential: string;
  revision: number;
};
type ConsumedSignInTicket = Credential & {
  tenantId: string;
  ownerUserId: string;
  id: string;
  active: boolean;
};

function validOwner(owner: Owner): boolean {
  return (
    typeof owner.tenantId === 'string' &&
    owner.tenantId.length > 0 &&
    owner.tenantId.trim() === owner.tenantId &&
    typeof owner.userId === 'string' &&
    owner.userId.length > 0 &&
    owner.userId.trim() === owner.userId
  );
}

function validateId(mongoose: typeof import('mongoose'), mailboxId: string): void {
  if (
    typeof mailboxId !== 'string' ||
    !/^[a-f0-9]{24}$/.test(mailboxId) ||
    !mongoose.isValidObjectId(mailboxId)
  ) {
    throw new Error('PRIVATE_MAILBOX_ID_INVALID');
  }
}

function validateCredential(value: string): void {
  if (
    typeof value !== 'string' ||
    !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)
  ) {
    throw new Error('PRIVATE_MAILBOX_CREDENTIAL_INVALID');
  }
}

/** Caller supplies only verified server-side owner identities and authenticated ciphertext. */
export function createPrivateMailboxMethods(
  mongoose: typeof import('mongoose'),
  verifyCredential: (owner: Owner, mailboxId: string, value: string) => Promise<boolean>,
) {
  const PrivateMailbox = createPrivateMailboxModel(mongoose);
  const ownerFilter = (owner: Owner) => {
    if (!owner || !validOwner(owner)) throw new Error('PRIVATE_MAILBOX_OWNER_INVALID');
    const context = tenantStorage.getStore();
    if (
      !context ||
      context.tenantId === SYSTEM_TENANT_ID ||
      context.tenantId !== owner.tenantId ||
      context.userId !== owner.userId
    ) {
      throw new Error('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
    }
    return { tenantId: owner.tenantId, ownerUserId: owner.userId };
  };
  const filter = (owner: Owner, mailboxId: string) => {
    const scope = ownerFilter(owner);
    validateId(mongoose, mailboxId);
    return { _id: mailboxId, ...scope, active: true };
  };
  const identity = (record: IPrivateMailboxDocument): PrivateMailboxIdentity => ({
    id: record._id.toString(),
    tenantId: record.tenantId,
    ownerUserId: record.ownerUserId,
    emailAddress: record.emailAddress,
    authMode: record.authMode,
    active: record.active,
    revision: record.revision,
  });

  return {
    /** Lists only active mailbox summaries for the verified owner. */
    async list(owner: Owner): Promise<PrivateMailboxIdentity[]> {
      const scope = ownerFilter(owner);
      const records = await PrivateMailbox.find({ ...scope, active: true })
        .sort({ emailAddress: 1, _id: 1 })
        .limit(26)
        .exec();
      return records.map(identity);
    },

    /** The ID is allocated by trusted server code before sealing the credential to it. */
    async create(
      owner: Owner,
      input: {
        id: string;
        emailAddress: string;
        authMode: 'password' | 'oauth2';
        sealedCredential: string;
      },
    ): Promise<PrivateMailboxIdentity> {
      const criteria = filter(owner, input.id);
      validateCredential(input.sealedCredential);
      if ((await verifyCredential(owner, input.id, input.sealedCredential)) !== true) {
        throw new Error('PRIVATE_MAILBOX_CREDENTIAL_INVALID');
      }
      const record = await PrivateMailbox.create({
        ...criteria,
        emailAddress: input.emailAddress,
        authMode: input.authMode,
        sealedCredential: input.sealedCredential,
        revision: 1,
      });
      return identity(record);
    },

    async find(owner: Owner, mailboxId: string): Promise<PrivateMailboxIdentity | null> {
      const record = await PrivateMailbox.findOne(filter(owner, mailboxId));
      return record ? identity(record) : null;
    },

    /** Missing preference keeps the existing CRS policy behaviour for connected mailboxes. */
    async readReviewMode(
      owner: Owner,
      mailboxId: string,
    ): Promise<'risk_policy' | 'manual_review' | null> {
      const record = await PrivateMailbox.findOne(filter(owner, mailboxId)).select('aiReviewMode');
      if (!record) return null;
      if (record.aiReviewMode === undefined || record.aiReviewMode === 'risk_policy')
        return 'risk_policy';
      if (record.aiReviewMode === 'manual_review') return 'manual_review';
      throw new Error('PRIVATE_MAILBOX_REVIEW_MODE_INVALID');
    },

    async writeReviewMode(
      owner: Owner,
      mailboxId: string,
      mode: 'risk_policy' | 'manual_review',
    ): Promise<boolean> {
      if (mode !== 'risk_policy' && mode !== 'manual_review')
        throw new Error('PRIVATE_MAILBOX_REVIEW_MODE_INVALID');
      const result = await PrivateMailbox.updateOne(
        filter(owner, mailboxId),
        { $set: { aiReviewMode: mode } },
        { runValidators: true },
      );
      return result.matchedCount === 1;
    },

    async readCredential(
      owner: Owner,
      mailboxId: string,
      revision: number,
    ): Promise<Credential | null> {
      if (!Number.isSafeInteger(revision) || revision < 1)
        throw new Error('PRIVATE_MAILBOX_REVISION_INVALID');
      const record = await PrivateMailbox.findOne({ ...filter(owner, mailboxId), revision }).select(
        '+sealedCredential',
      );
      if (!record) return null;
      if (typeof record.sealedCredential !== 'string')
        throw new Error('PRIVATE_MAILBOX_CREDENTIAL_MISSING');
      return {
        emailAddress: record.emailAddress,
        authMode: record.authMode,
        sealedCredential: record.sealedCredential,
        revision: record.revision,
      };
    },

    async replaceCredential(
      owner: Owner,
      mailboxId: string,
      revision: number,
      sealedCredential: string,
    ): Promise<PrivateMailboxIdentity | null> {
      if (!Number.isSafeInteger(revision) || revision < 1)
        throw new Error('PRIVATE_MAILBOX_REVISION_INVALID');
      const criteria = filter(owner, mailboxId);
      validateCredential(sealedCredential);
      if ((await verifyCredential(owner, mailboxId, sealedCredential)) !== true) {
        throw new Error('PRIVATE_MAILBOX_CREDENTIAL_INVALID');
      }
      const record = await PrivateMailbox.findOneAndUpdate(
        { ...criteria, revision },
        {
          $set: { sealedCredential },
          $unset: { signInTicketHash: 1, signInTicketExpiresAt: 1 },
          $inc: { revision: 1 },
        },
        { new: true, runValidators: true },
      );
      return record ? identity(record) : null;
    },

    async revoke(owner: Owner, mailboxId: string, revision: number): Promise<boolean> {
      if (!Number.isSafeInteger(revision) || revision < 1)
        throw new Error('PRIVATE_MAILBOX_REVISION_INVALID');
      const result = await PrivateMailbox.updateOne(
        { ...filter(owner, mailboxId), revision },
        {
          $set: { active: false },
          $unset: {
            sealedCredential: 1,
            signInTicketHash: 1,
            signInTicketExpiresAt: 1,
          },
          $inc: { revision: 1 },
        },
      );
      return result.modifiedCount === 1;
    },

    /** Store only a hash; issuing another ticket invalidates every previous ticket. */
    async issueSignInTicket(
      owner: Owner,
      mailboxId: string,
      revision: number,
      ticketHash: string,
      expiresAt: Date,
    ): Promise<boolean> {
      if (!Number.isSafeInteger(revision) || revision < 1) {
        throw new Error('PRIVATE_MAILBOX_REVISION_INVALID');
      }
      if (
        !/^[a-f0-9]{64}$/.test(ticketHash) ||
        !(expiresAt instanceof Date) ||
        !Number.isFinite(expiresAt.getTime())
      ) {
        throw new Error('PRIVATE_MAILBOX_SIGN_IN_TICKET_INVALID');
      }
      const lifetime = expiresAt.getTime() - Date.now();
      if (lifetime < 1 || lifetime > 120_000) {
        throw new Error('PRIVATE_MAILBOX_SIGN_IN_TICKET_INVALID');
      }
      const result = await PrivateMailbox.updateOne(
        { ...filter(owner, mailboxId), revision },
        { $set: { signInTicketHash: ticketHash, signInTicketExpiresAt: expiresAt } },
      );
      return result.modifiedCount === 1;
    },

    /** Redeem a bearer ticket atomically across tenants; the 256-bit ticket is the authority. */
    async consumeSignInTicket(
      mailboxId: string,
      ticketHash: string,
      now: Date,
    ): Promise<ConsumedSignInTicket | null> {
      validateId(mongoose, mailboxId);
      if (
        !/^[a-f0-9]{64}$/.test(ticketHash) ||
        !(now instanceof Date) ||
        !Number.isFinite(now.getTime())
      ) {
        throw new Error('PRIVATE_MAILBOX_SIGN_IN_TICKET_INVALID');
      }
      return runAsSystem(async () => {
        const record = await PrivateMailbox.findOneAndUpdate(
          {
            _id: mailboxId,
            active: true,
            signInTicketHash: ticketHash,
            signInTicketExpiresAt: { $gt: now },
          },
          { $unset: { signInTicketHash: 1, signInTicketExpiresAt: 1 } },
          { new: true },
        ).select('+sealedCredential');
        if (!record || typeof record.sealedCredential !== 'string') return null;
        return {
          id: record._id.toString(),
          tenantId: record.tenantId,
          ownerUserId: record.ownerUserId,
          active: record.active,
          emailAddress: record.emailAddress,
          authMode: record.authMode,
          sealedCredential: record.sealedCredential,
          revision: record.revision,
        };
      });
    },
  };
}
