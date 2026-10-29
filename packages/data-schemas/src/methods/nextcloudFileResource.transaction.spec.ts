import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createAuditLogModel } from '~/models/auditLog';
import { createNextcloudFileResourceModel } from '~/models/nextcloudFileResource';
import { createNextcloudFileResourceMethods } from './nextcloudFileResource';

describe('audited Nextcloud file resource transactions', () => {
  let server: MongoMemoryReplSet;
  const actorId = new mongoose.Types.ObjectId().toString();
  const audit = {
    action: 'nextcloud_files_resource.created' as const,
    actor: { type: 'user' as const, id: actorId, name: 'Test administrator' },
    tenantId: 'tenant-a',
  };
  const input = {
    tenantId: 'tenant-a',
    projectId: '764',
    serverUrl: 'https://cloud.example.com',
    displayName: 'Files',
    username: 'service',
    encryptedAppPassword: 'ciphertext',
    rootPath: '/',
    active: true,
    revision: 1,
    createdBy: actorId,
    updatedBy: actorId,
  };
  let methods: ReturnType<typeof createNextcloudFileResourceMethods>;
  let resource: ReturnType<typeof createNextcloudFileResourceModel>;
  let auditModel: ReturnType<typeof createAuditLogModel>;

  beforeAll(async () => {
    server = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(server.getUri());
    resource = createNextcloudFileResourceModel(mongoose);
    auditModel = createAuditLogModel(mongoose);
    methods = createNextcloudFileResourceMethods(mongoose);
  }, 120000);
  beforeEach(async () => {
    await resource.deleteMany({});
    await auditModel.collection.deleteMany({});
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
    delete mongoose.models.NextcloudFileResource;
    delete mongoose.models.AuditLog;
  });

  it('rolls back create on audit failure and permits one safe retry', async () => {
    const spy = jest
      .spyOn(auditModel, 'create')
      .mockRejectedValueOnce(new Error('audit offline') as never);
    await expect(methods.createAuditedNextcloudFileResource(input, audit)).rejects.toMatchObject({
      code: 'NEXTCLOUD_FILES_TRANSACTION_ABORTED',
    });
    spy.mockRestore();
    expect(await resource.countDocuments({})).toBe(0);
    const created = await methods.createAuditedNextcloudFileResource(input, audit);
    expect(created.projectId).toBe('764');
    await expect(methods.createAuditedNextcloudFileResource(input, audit)).rejects.toMatchObject({
      code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED',
    });
    expect(await resource.countDocuments({})).toBe(1);
    expect(await auditModel.countDocuments({})).toBe(1);
  });

  it('rolls back update on audit failure and rejects a repeated revision after retry', async () => {
    const created = await methods.createAuditedNextcloudFileResource(input, audit);
    const update = {
      id: created.id,
      tenantId: 'tenant-a',
      expectedRevision: 1,
      updatedBy: actorId,
      fields: { active: false },
    };
    const updateAudit = { ...audit, action: 'nextcloud_files_resource.updated' as const };
    const spy = jest
      .spyOn(auditModel, 'create')
      .mockRejectedValueOnce(new Error('audit offline') as never);
    await expect(
      methods.updateAuditedNextcloudFileResource(update, updateAudit),
    ).rejects.toMatchObject({
      code: 'NEXTCLOUD_FILES_TRANSACTION_ABORTED',
    });
    spy.mockRestore();
    expect((await methods.findNextcloudFileResourceById('tenant-a', created.id))?.revision).toBe(1);
    expect((await methods.updateAuditedNextcloudFileResource(update, updateAudit))?.revision).toBe(
      2,
    );
    expect(await methods.updateAuditedNextcloudFileResource(update, updateAudit)).toBeNull();
    expect(await auditModel.countDocuments({})).toBe(2);
  });

  it('rolls back an update that assigns an already assigned Project', async () => {
    const first = await methods.createAuditedNextcloudFileResource(input, audit);
    const second = await methods.createAuditedNextcloudFileResource(
      { ...input, projectId: '765' },
      audit,
    );
    await expect(
      methods.updateAuditedNextcloudFileResource(
        {
          id: second.id,
          tenantId: 'tenant-a',
          expectedRevision: 1,
          updatedBy: actorId,
          fields: { projectId: first.projectId, displayName: 'Changed' },
        },
        { ...audit, action: 'nextcloud_files_resource.updated' },
      ),
    ).rejects.toMatchObject({ code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED' });
    expect(await methods.findNextcloudFileResourceById('tenant-a', second.id)).toMatchObject({
      projectId: '765',
      displayName: input.displayName,
      revision: 1,
    });
    expect(await auditModel.countDocuments({})).toBe(2);
  });

  it('does not retry a transaction when an audit failure carries a transient label', async () => {
    const failure = Object.assign(new Error('audit offline'), {
      errorLabels: ['TransientTransactionError'],
    });
    const spy = jest.spyOn(auditModel, 'create').mockRejectedValueOnce(failure as never);
    try {
      await expect(methods.createAuditedNextcloudFileResource(input, audit)).rejects.toMatchObject({
        code: 'NEXTCLOUD_FILES_TRANSACTION_ABORTED',
      });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await resource.countDocuments({})).toBe(0);
      expect(await auditModel.countDocuments({})).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('does not re-run the transaction when the commit response is lost', async () => {
    const session = await mongoose.startSession();
    const commit = session.commitTransaction.bind(session);
    const commitSpy = jest.spyOn(session, 'commitTransaction').mockImplementation(async () => {
      await commit();
      throw new Error('commit response lost');
    });
    const startSpy = jest.spyOn(mongoose, 'startSession').mockResolvedValueOnce(session);
    try {
      await expect(methods.createAuditedNextcloudFileResource(input, audit)).rejects.toThrow(
        'commit response lost',
      );
      expect(commitSpy).toHaveBeenCalledTimes(1);
      expect(await resource.countDocuments({})).toBe(1);
      expect(await auditModel.countDocuments({})).toBe(1);
      expect(await methods.listNextcloudFileResources('tenant-a')).toHaveLength(1);
    } finally {
      startSpy.mockRestore();
      commitSpy.mockRestore();
    }
  });
});
