import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createCompanyMailboxModel } from '~/models/companyMailbox';
import { createCompanyMailboxMethods } from './companyMailbox';
import { tenantStorage } from '~/config/tenantContext';
import { createGroupModel } from '~/models/group';
import { createUserModel } from '~/models/user';

const tenantId = 'mailbox-tenant-a';
const userId = new mongoose.Types.ObjectId();
const groupId = new mongoose.Types.ObjectId();
const auditUserId = new mongoose.Types.ObjectId();

describe('company mailbox methods', () => {
  let mongoServer: MongoMemoryServer;
  let methods: ReturnType<typeof createCompanyMailboxMethods>;
  let mailboxModel: ReturnType<typeof createCompanyMailboxModel>;
  let groupModel: ReturnType<typeof createGroupModel>;
  let userModel: ReturnType<typeof createUserModel>;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    mailboxModel = createCompanyMailboxModel(mongoose);
    groupModel = createGroupModel(mongoose);
    userModel = createUserModel(mongoose);
    methods = createCompanyMailboxMethods(mongoose);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
    delete mongoose.models.CompanyMailbox;
    delete mongoose.models.Group;
    delete mongoose.models.User;
  });

  beforeEach(async () => {
    await mailboxModel.deleteMany({});
    await groupModel.deleteMany({});
    await userModel.deleteMany({});
  });

  it('returns plain mailbox records without credentials and accepts string IDs', async () => {
    const input = {
      tenantId,
      displayName: 'Community Service 1',
      emailAddress: 'service1@example.com',
      imapHost: 'imap.example.com',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'smtp.example.com',
      smtpPort: 465,
      smtpSecure: true,
      authUsername: 'service1@example.com',
      encryptedAuthSecret: 'encrypted-secret',
      credentialPresent: true,
      grants: [{ groupId: groupId.toString(), userIds: [userId.toString()] }],
      grantHistory: [
        {
          groupId: groupId.toString(),
          addedUserIds: [userId.toString()],
          removedUserIds: [],
          changedBy: auditUserId.toString(),
          reason: 'Initial assignment',
          occurredAt: new Date().toISOString(),
        },
      ],
      active: true,
      revision: 1,
      createdBy: auditUserId.toString(),
      updatedBy: auditUserId.toString(),
    };

    const record = await tenantStorage.run({ tenantId }, () => methods.createCompanyMailbox(input));
    const fetched = await tenantStorage.run({ tenantId }, () =>
      methods.findCompanyMailboxById(record.id, tenantId),
    );

    expect(record).toMatchObject({
      id: expect.any(String),
      tenantId,
      grants: [{ groupId: groupId.toString(), userIds: [userId.toString()] }],
    });
    expect(record).not.toHaveProperty('encryptedAuthSecret');
    expect(fetched).toEqual(record);
  });

  it('returns tenant-filtered group and member DTOs without Mongoose documents', async () => {
    const appUser = await userModel.create({
      email: 'member@example.com',
      provider: 'local',
      tenantId,
      idOnTheSource: 'source-member-1',
    });
    const group = await groupModel.create({
      name: 'Hillcrest',
      source: 'local',
      tenantId,
      memberIds: ['source-member-1'],
    });
    const foreignGroup = await groupModel.create({
      name: 'Foreign',
      source: 'local',
      tenantId: 'mailbox-tenant-b',
      memberIds: ['source-member-1'],
    });

    const groups = await methods.listCompanyMailboxGroups({ tenantId, limit: 10, offset: 0 });
    const details = await methods.findCompanyMailboxGroupById(group.id, tenantId);
    const members = await methods.findCompanyMailboxGroupMembers(
      tenantId,
      details?.memberIds ?? [],
    );
    const hiddenForeign = await methods.findCompanyMailboxGroupById(foreignGroup.id, tenantId);

    expect(groups).toContainEqual({ id: group.id, name: 'Hillcrest' });
    expect(groups).not.toContainEqual({ id: foreignGroup.id, name: 'Foreign' });
    expect(details).toEqual({ id: group.id, tenantId, memberIds: ['source-member-1'] });
    expect(members).toEqual([
      { id: appUser.id, sourceId: 'source-member-1', name: '', email: 'member@example.com' },
    ]);
    expect(hiddenForeign).toBeNull();
    expect(JSON.stringify(members)).not.toContain('_id');
  });

  it('returns tenant-scoped assigned mailbox summaries with plain string IDs', async () => {
    await tenantStorage.run({ tenantId }, async () => {
      await mailboxModel.create({
        tenantId,
        displayName: 'Community Service 1',
        emailAddress: 'service1@example.com',
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'smtp.example.com',
        smtpPort: 465,
        smtpSecure: true,
        authUsername: 'service1@example.com',
        encryptedAuthSecret: 'encrypted-secret',
        grants: [{ groupId, userIds: [userId] }],
        active: true,
        createdBy: auditUserId,
        updatedBy: auditUserId,
      });
      await mailboxModel.create({
        tenantId,
        displayName: 'Unassigned mailbox',
        emailAddress: 'other@example.com',
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'smtp.example.com',
        smtpPort: 465,
        smtpSecure: true,
        authUsername: 'other@example.com',
        encryptedAuthSecret: 'other-secret',
        grants: [{ groupId, userIds: [auditUserId] }],
        active: true,
        createdBy: auditUserId,
        updatedBy: auditUserId,
      });
      await mailboxModel.create({
        tenantId,
        displayName: 'Inactive mailbox',
        emailAddress: 'inactive@example.com',
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'smtp.example.com',
        smtpPort: 465,
        smtpSecure: true,
        authUsername: 'inactive@example.com',
        encryptedAuthSecret: 'inactive-secret',
        grants: [{ groupId, userIds: [userId] }],
        active: false,
        createdBy: auditUserId,
        updatedBy: auditUserId,
      });
    });
    await tenantStorage.run({ tenantId: 'mailbox-tenant-b' }, async () => {
      await mailboxModel.create({
        tenantId: 'mailbox-tenant-b',
        displayName: 'Foreign tenant mailbox',
        emailAddress: 'foreign@example.com',
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'smtp.example.com',
        smtpPort: 465,
        smtpSecure: true,
        authUsername: 'foreign@example.com',
        encryptedAuthSecret: 'foreign-secret',
        grants: [{ groupId, userIds: [userId] }],
        active: true,
        createdBy: auditUserId,
        updatedBy: auditUserId,
      });
    });

    const summaries = await tenantStorage.run({ tenantId }, async () =>
      methods.listCompanyMailboxesForUser(tenantId, userId.toString()),
    );

    expect(summaries).toEqual([
      {
        id: expect.any(String),
        displayName: 'Community Service 1',
        emailAddress: 'service1@example.com',
        active: true,
        grants: [{ groupId: groupId.toString(), userIds: [userId.toString()] }],
      },
    ]);
    expect(JSON.stringify(summaries)).not.toContain('encrypted-secret');
    expect(JSON.stringify(summaries)).not.toContain('imapHost');
  });

  it('rejects invalid user IDs instead of widening the query', async () => {
    await expect(
      tenantStorage.run({ tenantId }, async () =>
        methods.listCompanyMailboxesForUser(tenantId, 'invalid-user-id'),
      ),
    ).rejects.toThrow('COMPANY_MAILBOX_USER_ID_INVALID');
  });
});
