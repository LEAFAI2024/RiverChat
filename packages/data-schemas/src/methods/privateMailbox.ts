import type { IPrivateMailboxDocument, PrivateMailboxIdentity } from '~/types/privateMailbox';
import { tenantStorage, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { createPrivateMailboxModel } from '~/models/privateMailbox';

type Owner = { tenantId: string; userId: string };
type Credential = {
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  sealedCredential: string;
  revision: number;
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
        { $set: { sealedCredential }, $inc: { revision: 1 } },
        { new: true, runValidators: true },
      );
      return record ? identity(record) : null;
    },

    async revoke(owner: Owner, mailboxId: string, revision: number): Promise<boolean> {
      if (!Number.isSafeInteger(revision) || revision < 1)
        throw new Error('PRIVATE_MAILBOX_REVISION_INVALID');
      const result = await PrivateMailbox.updateOne(
        { ...filter(owner, mailboxId), revision },
        { $set: { active: false }, $unset: { sealedCredential: 1 }, $inc: { revision: 1 } },
      );
      return result.modifiedCount === 1;
    },
  };
}
