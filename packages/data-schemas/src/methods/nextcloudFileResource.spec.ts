import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createAuditLogModel } from '~/models/auditLog';
import { createNextcloudFileResourceModel } from '~/models/nextcloudFileResource';
import { createNextcloudFileResourceMethods } from './nextcloudFileResource';

describe('Nextcloud file resource methods', () => {
  let mongoServer: MongoMemoryServer;
  let methods: ReturnType<typeof createNextcloudFileResourceMethods>;
  let resourceModel: ReturnType<typeof createNextcloudFileResourceModel>;
  const actorId = new mongoose.Types.ObjectId().toString();

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    resourceModel = createNextcloudFileResourceModel(mongoose);
    createAuditLogModel(mongoose);
    await resourceModel.init();
    methods = createNextcloudFileResourceMethods(mongoose);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
    delete mongoose.models.NextcloudFileResource;
    delete mongoose.models.AuditLog;
  });

  beforeEach(async () => {
    await resourceModel.deleteMany({});
  });

  it('returns credential-free admin summaries and resolves credentials only for an active tenant Project', async () => {
    const resource = await methods.createNextcloudFileResource({
      tenantId: 'tenant-a',
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Community documents',
      username: 'service-account',
      encryptedAppPassword: 'ciphertext-only',
      rootPath: '/Shared',
      active: true,
      revision: 1,
      createdBy: actorId,
      updatedBy: actorId,
    });

    expect(resource).not.toHaveProperty('encryptedAppPassword');
    expect(await methods.findNextcloudFileResourceForProject('tenant-a', '764')).toMatchObject({
      id: resource.id,
      encryptedAppPassword: 'ciphertext-only',
    });
    expect(await methods.findNextcloudFileResourceForProject('tenant-b', '764')).toBeNull();
    expect(await methods.findNextcloudFileResourceForProject('tenant-a', '765')).toBeNull();
  });

  it('rejects a second active resource for one tenant Project', async () => {
    const record = {
      tenantId: 'tenant-a',
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Community documents',
      username: 'service-account',
      encryptedAppPassword: 'ciphertext-only',
      rootPath: '/',
      active: true,
      revision: 1,
      createdBy: actorId,
      updatedBy: actorId,
    };
    await methods.createNextcloudFileResource(record);
    await expect(methods.createNextcloudFileResource(record)).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('does not create a resource when transactions are unsupported', async () => {
    await expect(
      methods.createAuditedNextcloudFileResource(
        {
          tenantId: 'tenant-a',
          projectId: '764',
          serverUrl: 'https://files.example.com',
          displayName: 'Files',
          username: 'service',
          encryptedAppPassword: 'ciphertext',
          rootPath: '/',
          active: true,
          revision: 1,
          createdBy: actorId,
          updatedBy: actorId,
        },
        {
          action: 'nextcloud_files_resource.created',
          tenantId: 'tenant-a',
          actor: { type: 'user', id: actorId, name: 'Test administrator' },
        },
      ),
    ).rejects.toThrow();
    expect(await resourceModel.countDocuments({})).toBe(0);
  });
});
