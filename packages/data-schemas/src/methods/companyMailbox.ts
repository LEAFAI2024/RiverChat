import type { Types } from 'mongoose';
import type {
  CompanyMailboxAdminRecord,
  CompanyMailboxGrantDTO,
  CompanyMailboxGrantEventDTO,
  CompanyMailboxProviderIdentity,
  ICompanyMailbox,
  ICompanyMailboxDocument,
} from '~/types/companyMailbox';
import { createCompanyMailboxModel } from '~/models/companyMailbox';
import { createGroupModel } from '~/models/group';
import { createUserModel } from '~/models/user';

export type CreateCompanyMailboxInput = Omit<
  CompanyMailboxAdminRecord,
  'id' | 'createdAt' | 'updatedAt' | 'credentialPresent' | 'grants' | 'grantHistory'
> & {
  /** Internal preallocated ID used when a shared address claim is acquired first. */
  id?: string;
  encryptedAuthSecret: string;
  credentialPresent: boolean;
  connectionIdentity: CompanyMailboxProviderIdentity;
  connectionVerified: boolean;
  roundcubeConfigVersion?: 1;
  grants?: CompanyMailboxGrantDTO[];
  grantHistory?: CompanyMailboxGrantEventDTO[];
};

export type UpdateCompanyMailboxInput = {
  id: string;
  tenantId: string;
  expectedRevision: number;
  updatedBy: string;
  fields: Partial<
    Pick<
      CompanyMailboxAdminRecord,
      | 'displayName'
      | 'emailAddress'
      | 'authUsername'
      | 'credentialPresent'
      | 'connectionVerified'
      | 'active'
    >
  > & {
    encryptedAuthSecret?: string;
    grants?: CompanyMailboxGrantDTO[];
    connectionIdentity?: CompanyMailboxProviderIdentity;
    roundcubeConfigVersion?: 1;
  };
  grantEvents?: CompanyMailboxGrantEventDTO[];
};

export type AssignedCompanyMailbox = Pick<
  CompanyMailboxAdminRecord,
  'id' | 'displayName' | 'emailAddress' | 'active' | 'grants'
>;

export type CompanyMailboxGroup = { id: string; name: string };
export type CompanyMailboxGroupDetails = { id: string; tenantId: string; memberIds: string[] };
export type CompanyMailboxGroupMember = {
  id: string;
  sourceId?: string;
  name: string;
  email: string;
};

export type CompanyMailboxMethods = {
  createCompanyMailbox: (input: CreateCompanyMailboxInput) => Promise<CompanyMailboxAdminRecord>;
  listCompanyMailboxes: (tenantId: string) => Promise<CompanyMailboxAdminRecord[]>;
  listCompanyMailboxesForUser: (
    tenantId: string,
    userId: string,
  ) => Promise<AssignedCompanyMailbox[]>;
  findCompanyMailboxById: (
    id: string,
    tenantId: string,
  ) => Promise<CompanyMailboxAdminRecord | null>;
  updateCompanyMailbox: (
    input: UpdateCompanyMailboxInput,
  ) => Promise<CompanyMailboxAdminRecord | null>;
  listCompanyMailboxGroups: (filter: {
    tenantId: string;
    limit: number;
    offset: number;
  }) => Promise<CompanyMailboxGroup[]>;
  countCompanyMailboxGroups: (filter: { tenantId: string }) => Promise<number>;
  findCompanyMailboxGroupById: (
    id: string,
    tenantId: string,
  ) => Promise<CompanyMailboxGroupDetails | null>;
  findCompanyMailboxGroupMembers: (
    tenantId: string,
    memberIds: string[],
  ) => Promise<CompanyMailboxGroupMember[]>;
};

function toAdminRecord(
  mailbox: ICompanyMailboxDocument | (ICompanyMailbox & { _id: Types.ObjectId }),
): CompanyMailboxAdminRecord {
  const row = (
    'toObject' in mailbox ? mailbox.toObject({ versionKey: false }) : mailbox
  ) as ICompanyMailbox & { _id: Types.ObjectId };
  if (typeof row.tenantId !== 'string' || !row.tenantId.trim()) {
    throw new Error('COMPANY_MAILBOX_TENANT_ID_MISSING');
  }
  return {
    id: row._id.toString(),
    tenantId: row.tenantId,
    displayName: row.displayName,
    emailAddress: row.emailAddress,
    authUsername: row.authUsername,
    credentialPresent: Boolean(row.credentialPresent),
    connectionVerified: row.connectionVerified === true,
    grants: (row.grants ?? []).map((grant) => ({
      groupId: grant.groupId.toString(),
      userIds: grant.userIds.map((userId) => userId.toString()),
    })),
    grantHistory: (row.grantHistory ?? []).map((event) => ({
      groupId: event.groupId.toString(),
      addedUserIds: event.addedUserIds.map((userId) => userId.toString()),
      removedUserIds: event.removedUserIds.map((userId) => userId.toString()),
      changedBy: event.changedBy.toString(),
      reason: event.reason,
      occurredAt: new Date(event.occurredAt).toISOString(),
    })),
    active: row.active,
    revision: row.revision,
    createdBy: row.createdBy.toString(),
    updatedBy: row.updatedBy.toString(),
    ...(row.createdAt ? { createdAt: new Date(row.createdAt).toISOString() } : {}),
    ...(row.updatedAt ? { updatedAt: new Date(row.updatedAt).toISOString() } : {}),
  };
}

function toObjectId(mongoose: typeof import('mongoose'), id: string): Types.ObjectId {
  if (!mongoose.isValidObjectId(id)) throw new TypeError('COMPANY_MAILBOX_OBJECT_ID_INVALID');
  return new mongoose.Types.ObjectId(id);
}

function toGrant(mongoose: typeof import('mongoose'), grant: CompanyMailboxGrantDTO) {
  return {
    groupId: toObjectId(mongoose, grant.groupId),
    userIds: grant.userIds.map((id) => toObjectId(mongoose, id)),
  };
}

function toGrantEvent(mongoose: typeof import('mongoose'), event: CompanyMailboxGrantEventDTO) {
  return {
    groupId: toObjectId(mongoose, event.groupId),
    addedUserIds: event.addedUserIds.map((id) => toObjectId(mongoose, id)),
    removedUserIds: event.removedUserIds.map((id) => toObjectId(mongoose, id)),
    changedBy: toObjectId(mongoose, event.changedBy),
    reason: event.reason,
    occurredAt: new Date(event.occurredAt),
  };
}

export function createCompanyMailboxMethods(
  mongoose: typeof import('mongoose'),
): CompanyMailboxMethods {
  const Mailbox = createCompanyMailboxModel(mongoose);
  const Group = createGroupModel(mongoose);
  const User = createUserModel(mongoose);

  async function createCompanyMailbox(input: CreateCompanyMailboxInput) {
    const { id, ...fields } = input;
    if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id))) {
      throw new TypeError('COMPANY_MAILBOX_OBJECT_ID_INVALID');
    }
    const row = await Mailbox.create({
      ...fields,
      ...(id ? { _id: toObjectId(mongoose, id) } : {}),
      createdBy: toObjectId(mongoose, input.createdBy),
      updatedBy: toObjectId(mongoose, input.updatedBy),
      grants: (input.grants ?? []).map((grant) => toGrant(mongoose, grant)),
      grantHistory: (input.grantHistory ?? []).map((event) => toGrantEvent(mongoose, event)),
    });
    return toAdminRecord(row);
  }

  async function listCompanyMailboxes(tenantId: string) {
    const rows = await Mailbox.find({ tenantId }).sort({ displayName: 1, _id: 1 }).lean().exec();
    return rows.map((row) => toAdminRecord(row as ICompanyMailbox & { _id: Types.ObjectId }));
  }

  async function listCompanyMailboxesForUser(
    tenantId: string,
    userId: string,
  ): Promise<AssignedCompanyMailbox[]> {
    if (!mongoose.isValidObjectId(userId)) throw new TypeError('COMPANY_MAILBOX_USER_ID_INVALID');
    const actorId = toObjectId(mongoose, userId);
    const rows = await Mailbox.find({ tenantId, active: true, 'grants.userIds': actorId })
      .select('_id displayName emailAddress active grants')
      .sort({ displayName: 1, _id: 1 })
      .lean()
      .exec();
    return rows.map((row) => ({
      id: row._id.toString(),
      displayName: row.displayName,
      emailAddress: row.emailAddress,
      active: row.active,
      grants: row.grants.map((grant) => ({
        groupId: grant.groupId.toString(),
        userIds: grant.userIds.map((id) => id.toString()),
      })),
    }));
  }

  async function findCompanyMailboxById(id: string, tenantId: string) {
    const row = await Mailbox.findOne({ _id: toObjectId(mongoose, id), tenantId })
      .lean()
      .exec();
    return row ? toAdminRecord(row as ICompanyMailbox & { _id: Types.ObjectId }) : null;
  }

  async function updateCompanyMailbox(input: UpdateCompanyMailboxInput) {
    const fields = { ...input.fields } as Record<string, unknown>;
    if (input.fields.grants)
      fields.grants = input.fields.grants.map((grant) => toGrant(mongoose, grant));
    if (input.fields.encryptedAuthSecret !== undefined)
      fields.encryptedAuthSecret = input.fields.encryptedAuthSecret;
    const row = await Mailbox.findOneAndUpdate(
      {
        _id: toObjectId(mongoose, input.id),
        tenantId: input.tenantId,
        revision: input.expectedRevision,
      },
      {
        $set: { ...fields, updatedBy: toObjectId(mongoose, input.updatedBy) },
        $inc: { revision: 1 },
        ...(input.grantEvents?.length
          ? {
              $push: {
                grantHistory: {
                  $each: input.grantEvents.map((event) => toGrantEvent(mongoose, event)),
                },
              },
            }
          : {}),
      },
      { new: true, runValidators: true },
    )
      .lean()
      .exec();
    return row ? toAdminRecord(row as ICompanyMailbox & { _id: Types.ObjectId }) : null;
  }

  async function listCompanyMailboxGroups(filter: {
    tenantId: string;
    limit: number;
    offset: number;
  }) {
    const rows = await Group.find({ tenantId: filter.tenantId })
      .select('_id name')
      .sort({ name: 1, _id: 1 })
      .skip(filter.offset)
      .limit(filter.limit)
      .lean()
      .exec();
    return rows.map((row) => ({ id: row._id.toString(), name: row.name }));
  }

  async function countCompanyMailboxGroups(filter: { tenantId: string }) {
    return Group.countDocuments({ tenantId: filter.tenantId }).exec();
  }

  async function findCompanyMailboxGroupById(id: string, tenantId: string) {
    const row = await Group.findOne({ _id: toObjectId(mongoose, id), tenantId })
      .select('_id tenantId memberIds')
      .lean()
      .exec();
    if (!row || typeof row.tenantId !== 'string' || !row.tenantId.trim()) return null;
    return { id: row._id.toString(), tenantId: row.tenantId, memberIds: row.memberIds ?? [] };
  }

  async function findCompanyMailboxGroupMembers(tenantId: string, memberIds: string[]) {
    if (!memberIds.length) return [];
    const objectIds = memberIds
      .filter((id) => mongoose.isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    const rows = await User.find({
      tenantId,
      $or: [
        ...(objectIds.length ? [{ _id: { $in: objectIds } }] : []),
        { idOnTheSource: { $in: memberIds } },
      ],
    })
      .select('_id idOnTheSource name email')
      .lean()
      .exec();
    return rows.map((row) => ({
      id: row._id.toString(),
      ...(row.idOnTheSource ? { sourceId: row.idOnTheSource } : {}),
      name: row.name ?? '',
      email: row.email ?? '',
    }));
  }

  return {
    createCompanyMailbox,
    listCompanyMailboxes,
    listCompanyMailboxesForUser,
    findCompanyMailboxById,
    updateCompanyMailbox,
    listCompanyMailboxGroups,
    countCompanyMailboxGroups,
    findCompanyMailboxGroupById,
    findCompanyMailboxGroupMembers,
  };
}
