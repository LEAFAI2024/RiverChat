import type { Model, Types } from 'mongoose';
import type {
  CompanyMailboxGrantEvent,
  ICompanyMailbox,
  ICompanyMailboxDocument,
} from '~/types/companyMailbox';

export type CreateCompanyMailboxInput = Omit<
  ICompanyMailbox,
  'tenantId' | 'grants' | 'grantHistory' | 'createdAt' | 'updatedAt'
> & {
  tenantId: string;
  grants?: ICompanyMailbox['grants'];
  grantHistory?: ICompanyMailbox['grantHistory'];
};

export type UpdateCompanyMailboxInput = {
  id: Types.ObjectId;
  tenantId: string;
  expectedRevision: number;
  updatedBy: Types.ObjectId;
  fields: Partial<
    Pick<
      ICompanyMailbox,
      | 'displayName'
      | 'emailAddress'
      | 'imapHost'
      | 'imapPort'
      | 'imapSecure'
      | 'smtpHost'
      | 'smtpPort'
      | 'smtpSecure'
      | 'authUsername'
      | 'encryptedAuthSecret'
      | 'credentialPresent'
      | 'grants'
      | 'active'
    >
  >;
  grantEvents?: CompanyMailboxGrantEvent[];
};

export type CompanyMailboxMethods = {
  createCompanyMailbox: (input: CreateCompanyMailboxInput) => Promise<ICompanyMailboxDocument>;
  listCompanyMailboxes: (tenantId: string) => Promise<ICompanyMailboxDocument[]>;
  listCompanyMailboxesForUser: (
    tenantId: string,
    userId: Types.ObjectId,
  ) => Promise<ICompanyMailboxDocument[]>;
  findCompanyMailboxById: (
    id: Types.ObjectId,
    tenantId: string,
  ) => Promise<ICompanyMailboxDocument | null>;
  updateCompanyMailbox: (
    input: UpdateCompanyMailboxInput,
  ) => Promise<ICompanyMailboxDocument | null>;
};

export function createCompanyMailboxMethods(
  mongoose: typeof import('mongoose'),
): CompanyMailboxMethods {
  const Mailbox = mongoose.models.CompanyMailbox as Model<ICompanyMailboxDocument>;

  async function createCompanyMailbox(input: CreateCompanyMailboxInput) {
    return Mailbox.create(input);
  }

  async function listCompanyMailboxes(tenantId: string) {
    return Mailbox.find({ tenantId }).sort({ displayName: 1, _id: 1 }).exec();
  }

  async function listCompanyMailboxesForUser(tenantId: string, userId: Types.ObjectId) {
    return Mailbox.find({ tenantId, active: true, 'grants.userIds': userId })
      .sort({ displayName: 1, _id: 1 })
      .exec();
  }

  async function findCompanyMailboxById(id: Types.ObjectId, tenantId: string) {
    return Mailbox.findOne({ _id: id, tenantId }).exec();
  }

  async function updateCompanyMailbox(input: UpdateCompanyMailboxInput) {
    const update: Record<string, unknown> = {
      $set: { ...input.fields, updatedBy: input.updatedBy },
      $inc: { revision: 1 },
    };
    if (input.grantEvents?.length) {
      update.$push = { grantHistory: { $each: input.grantEvents } };
    }
    return Mailbox.findOneAndUpdate(
      {
        _id: input.id,
        tenantId: input.tenantId,
        revision: input.expectedRevision,
      },
      update,
      { new: true, runValidators: true },
    ).exec();
  }

  return {
    createCompanyMailbox,
    listCompanyMailboxes,
    listCompanyMailboxesForUser,
    findCompanyMailboxById,
    updateCompanyMailbox,
  };
}
