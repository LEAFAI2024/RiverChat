import type { Model, Types } from 'mongoose';
import type {
  INextcloudFileResource,
  INextcloudFileResourceDocument,
  NextcloudFileResourceRecord,
} from '~/types/nextcloudFileResource';

export type NextcloudFileResourceInput = Omit<
  NextcloudFileResourceRecord,
  'id' | 'credentialPresent'
> & { encryptedAppPassword: string };

export type UpdateNextcloudFileResourceInput = {
  id: string;
  tenantId: string;
  expectedRevision: number;
  updatedBy: string;
  fields: Partial<
    Pick<
      NextcloudFileResourceRecord,
      | 'projectId'
      | 'serverUrl'
      | 'displayName'
      | 'username'
      | 'rootPath'
      | 'credentialPresent'
      | 'active'
    >
  > & { encryptedAppPassword?: string };
};

export type NextcloudFileResourceMethods = {
  createNextcloudFileResource: (
    input: NextcloudFileResourceInput,
  ) => Promise<NextcloudFileResourceRecord>;
  listNextcloudFileResources: (tenantId: string) => Promise<NextcloudFileResourceRecord[]>;
  findNextcloudFileResourceById: (
    tenantId: string,
    id: string,
  ) => Promise<NextcloudFileResourceRecord | null>;
  updateNextcloudFileResource: (
    input: UpdateNextcloudFileResourceInput,
  ) => Promise<NextcloudFileResourceRecord | null>;
  findNextcloudFileResourceForProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<(NextcloudFileResourceRecord & { encryptedAppPassword: string }) | null>;
};

function toRecord(
  row: INextcloudFileResourceDocument | (INextcloudFileResource & { _id: Types.ObjectId }),
): NextcloudFileResourceRecord {
  const value = (
    'toObject' in row ? row.toObject({ versionKey: false }) : row
  ) as INextcloudFileResource & { _id: Types.ObjectId };
  return {
    id: value._id.toString(),
    tenantId: value.tenantId,
    projectId: value.projectId,
    serverUrl: value.serverUrl,
    displayName: value.displayName,
    username: value.username,
    rootPath: value.rootPath,
    credentialPresent: value.credentialPresent,
    active: value.active,
    revision: value.revision,
    createdBy: value.createdBy.toString(),
    updatedBy: value.updatedBy.toString(),
  };
}

export function createNextcloudFileResourceMethods(
  mongoose: typeof import('mongoose'),
): NextcloudFileResourceMethods {
  const Resource = mongoose.models.NextcloudFileResource as Model<INextcloudFileResourceDocument>;
  const objectId = (id: string) => {
    if (!mongoose.isValidObjectId(id)) throw new TypeError('NEXTCLOUD_FILE_RESOURCE_ACTOR_INVALID');
    return new mongoose.Types.ObjectId(id);
  };

  async function createNextcloudFileResource(input: NextcloudFileResourceInput) {
    const createdBy = objectId(input.createdBy);
    const row = await Resource.create({
      ...input,
      createdBy,
      updatedBy: objectId(input.updatedBy),
    });
    return toRecord(row);
  }

  async function listNextcloudFileResources(tenantId: string) {
    const rows = await Resource.find({ tenantId }).sort({ projectId: 1 }).lean().exec();
    return rows.map((row) => toRecord(row as INextcloudFileResource & { _id: Types.ObjectId }));
  }

  async function findNextcloudFileResourceById(tenantId: string, id: string) {
    const row = await Resource.findOne({ tenantId, _id: objectId(id) })
      .lean()
      .exec();
    return row ? toRecord(row as INextcloudFileResource & { _id: Types.ObjectId }) : null;
  }

  async function updateNextcloudFileResource(input: UpdateNextcloudFileResourceInput) {
    const row = await Resource.findOneAndUpdate(
      { _id: objectId(input.id), tenantId: input.tenantId, revision: input.expectedRevision },
      {
        $set: { ...input.fields, updatedBy: objectId(input.updatedBy) },
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true },
    )
      .lean()
      .exec();
    return row ? toRecord(row as INextcloudFileResource & { _id: Types.ObjectId }) : null;
  }

  async function findNextcloudFileResourceForProject(tenantId: string, projectId: string) {
    const row = await Resource.findOne({ tenantId, projectId, active: true })
      .select('+encryptedAppPassword')
      .lean()
      .exec();
    return row
      ? {
          ...toRecord(row as INextcloudFileResource & { _id: Types.ObjectId }),
          encryptedAppPassword: row.encryptedAppPassword,
        }
      : null;
  }

  return {
    createNextcloudFileResource,
    listNextcloudFileResources,
    findNextcloudFileResourceById,
    updateNextcloudFileResource,
    findNextcloudFileResourceForProject,
  };
}
