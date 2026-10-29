import type { ClientSession, Model, Types } from 'mongoose';
import type { RecordAuditEntryInput } from '~/types';
import { createAuditLogMethods } from './auditLog';
export type NextcloudFilesAudit = Omit<RecordAuditEntryInput, 'target' | 'actor'> & {
  actor: { type: 'user'; id: string; name: string };
};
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
  createAuditedNextcloudFileResource: (
    input: NextcloudFileResourceInput,
    audit: NextcloudFilesAudit,
  ) => Promise<NextcloudFileResourceRecord>;
  updateAuditedNextcloudFileResource: (
    input: UpdateNextcloudFileResourceInput,
    audit: NextcloudFilesAudit,
  ) => Promise<NextcloudFileResourceRecord | null>;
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
  const auditMethods = createAuditLogMethods(mongoose);
  let resourceIndexes: Promise<unknown> | undefined;
  function prepareResourceIndexes() {
    if (!resourceIndexes) {
      resourceIndexes = Resource.createIndexes().catch((error) => {
        resourceIndexes = undefined;
        throw error;
      });
    }
    return resourceIndexes;
  }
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

  function rethrowProjectConflict(error: unknown): never {
    if (
      error instanceof mongoose.mongo.MongoServerError &&
      error.code === 11000 &&
      error.keyPattern?.tenantId === 1 &&
      error.keyPattern?.projectId === 1 &&
      Object.keys(error.keyPattern).length === 2
    ) {
      throw Object.assign(new Error('Project already assigned'), {
        code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED',
      });
    }
    throw error;
  }

  async function createAuditedNextcloudFileResource(
    input: NextcloudFileResourceInput,
    audit: NextcloudFilesAudit,
  ) {
    await auditMethods.prepareAuditLogIndexes();
    await prepareResourceIndexes();
    const session = await mongoose.startSession();
    try {
      return await runTransactionOnce(session, async () => {
        let row: INextcloudFileResourceDocument;
        try {
          [row] = await Resource.create(
            [
              {
                ...input,
                createdBy: objectId(input.createdBy),
                updatedBy: objectId(input.updatedBy),
              },
            ],
            { session },
          );
        } catch (error) {
          rethrowProjectConflict(error);
        }
        const record = toRecord(row);
        const written = await auditMethods.recordAuditEntry(
          {
            ...audit,
            target: { type: 'nextcloud_files_resource', id: record.id, name: record.displayName },
          },
          { failClosed: true, session },
        );
        if (!written) throw new Error('NEXTCLOUD_FILES_AUDIT_UNAVAILABLE');
        return record;
      });
    } finally {
      await session.endSession();
    }
  }

  async function updateAuditedNextcloudFileResource(
    input: UpdateNextcloudFileResourceInput,
    audit: NextcloudFilesAudit,
  ) {
    await auditMethods.prepareAuditLogIndexes();
    await prepareResourceIndexes();
    const session = await mongoose.startSession();
    try {
      return await runTransactionOnce(session, async () => {
        let row;
        try {
          row = await Resource.findOneAndUpdate(
            { _id: objectId(input.id), tenantId: input.tenantId, revision: input.expectedRevision },
            {
              $set: { ...input.fields, updatedBy: objectId(input.updatedBy) },
              $inc: { revision: 1 },
            },
            { new: true, runValidators: true, session },
          )
            .lean()
            .exec();
        } catch (error) {
          rethrowProjectConflict(error);
        }
        if (!row) return null;
        const record = toRecord(row as INextcloudFileResource & { _id: Types.ObjectId });
        const written = await auditMethods.recordAuditEntry(
          {
            ...audit,
            target: { type: 'nextcloud_files_resource', id: record.id, name: record.displayName },
          },
          { failClosed: true, session },
        );
        if (!written) throw new Error('NEXTCLOUD_FILES_AUDIT_UNAVAILABLE');
        return record;
      });
    } finally {
      await session.endSession();
    }
  }

  async function runTransactionOnce<T>(
    session: ClientSession,
    write: () => Promise<T>,
  ): Promise<T> {
    session.startTransaction();
    let result: T;
    try {
      result = await write();
    } catch (error) {
      try {
        await session.abortTransaction();
      } catch (abortError) {
        throw Object.assign(new Error('NEXTCLOUD_FILES_TRANSACTION_ABORT_FAILED'), {
          transactionError: error,
          abortError,
        });
      }
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED'
      ) {
        throw error;
      }
      throw Object.assign(new Error('NEXTCLOUD_FILES_TRANSACTION_ABORTED'), {
        code: 'NEXTCLOUD_FILES_TRANSACTION_ABORTED',
        transactionError: error,
      });
    }
    // A failed commit can have an unknown outcome; do not re-run the transaction.
    // The MongoDB driver may retry the same commit internally on a retryable error.
    await session.commitTransaction();
    return result;
  }

  return {
    createAuditedNextcloudFileResource,
    updateAuditedNextcloudFileResource,
    createNextcloudFileResource,
    listNextcloudFileResources,
    findNextcloudFileResourceById,
    updateNextcloudFileResource,
    findNextcloudFileResourceForProject,
  };
}
