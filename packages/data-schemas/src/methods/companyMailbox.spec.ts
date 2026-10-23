import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createCompanyMailboxModel } from '~/models/companyMailbox';
import { createCompanyMailboxMethods } from './companyMailbox';
import { tenantStorage } from '~/config/tenantContext';

const tenantId = 'mailbox-tenant-a';
const userId = new mongoose.Types.ObjectId();
const groupId = new mongoose.Types.ObjectId();
const auditUserId = new mongoose.Types.ObjectId();

describe('company mailbox methods', () => {
  let mongoServer: MongoMemoryServer;
  let methods: ReturnType<typeof createCompanyMailboxMethods>;
  let mailboxModel: ReturnType<typeof createCompanyMailboxModel>;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    mailboxModel = createCompanyMailboxModel(mongoose);
    methods = createCompanyMailboxMethods(mongoose);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
    delete mongoose.models.CompanyMailbox;
  });

  beforeEach(async () => {
    await mailboxModel.deleteMany({});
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
