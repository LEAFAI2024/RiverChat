import { Types } from 'mongoose';
import type { ICompanyMailboxDocument, IGroup, IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { AdminCompanyMailboxDeps } from './companyMailboxes';
import type { ServerRequest } from '~/types/http';
import { createAdminCompanyMailboxHandlers } from './companyMailboxes';

function mailboxDoc(overrides: Record<string, unknown> = {}) {
  const id = new Types.ObjectId();
  const value = {
    _id: id,
    displayName: 'Community Service 1',
    emailAddress: 'service1@example.com',
    imapHost: 'imap.example.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.example.com',
    smtpPort: 465,
    smtpSecure: true,
    authUsername: 'service1',
    encryptedAuthSecret: 'v1:private-ciphertext',
    credentialPresent: true,
    grants: [],
    grantHistory: [],
    active: true,
    revision: 1,
    tenantId: 'tenant-a',
    createdBy: new Types.ObjectId(),
    updatedBy: new Types.ObjectId(),
    toObject: () => ({ ...value, ...overrides }),
    ...overrides,
  };
  return value as unknown as ICompanyMailboxDocument;
}

function setup(overrides: Partial<AdminCompanyMailboxDeps> = {}) {
  const actorId = new Types.ObjectId();
  const groupId = new Types.ObjectId();
  const userId = new Types.ObjectId();
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const req = {
    user: { _id: actorId, tenantId: 'tenant-a' },
    params: {},
    body: {},
  } as unknown as ServerRequest;
  const res = { status, json } as unknown as Response;
  const deps: AdminCompanyMailboxDeps = {
    createCompanyMailbox: jest.fn().mockResolvedValue(mailboxDoc()),
    listCompanyMailboxes: jest.fn().mockResolvedValue([]),
    findCompanyMailboxById: jest.fn().mockResolvedValue(null),
    updateCompanyMailbox: jest.fn().mockResolvedValue(mailboxDoc()),
    findGroupById: jest.fn().mockResolvedValue({
      _id: groupId,
      name: 'Hillcrest',
      memberIds: [userId.toString()],
      tenantId: 'tenant-a',
    } as unknown as IGroup),
    findUsers: jest.fn().mockResolvedValue([{ _id: userId } as unknown as IUser]),
    encryptSecret: jest.fn((secret: string) => `encrypted:${secret}`),
    recordAuditEntry: jest.fn().mockResolvedValue(null),
    auditFailClosed: true,
    ...overrides,
  };
  return {
    actorId,
    groupId,
    userId,
    req,
    res,
    status,
    json,
    deps,
    handlers: createAdminCompanyMailboxHandlers(deps),
  };
}

const validBody = (groupId: Types.ObjectId, userId: Types.ObjectId) => ({
  displayName: 'Community Service 1',
  emailAddress: 'service1@example.com',
  imapHost: 'imap.example.com',
  imapPort: 993,
  imapSecure: true,
  smtpHost: 'smtp.example.com',
  smtpPort: 465,
  smtpSecure: true,
  authUsername: 'service1',
  authSecret: 'plaintext-secret',
  reason: 'Initial company mailbox setup',
  grants: [{ groupId: groupId.toString(), userIds: [userId.toString()] }],
});

describe('admin company mailbox handlers', () => {
  it('creates a stable mailbox, stores only an encrypted secret and audits initial grants', async () => {
    const context = setup();
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.deps.encryptSecret).toHaveBeenCalledWith('plaintext-secret');
    expect(context.deps.findUsers).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'tenant-a' }),
      '_id idOnTheSource',
    );
    expect(context.deps.createCompanyMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'Community Service 1',
        emailAddress: 'service1@example.com',
        encryptedAuthSecret: 'encrypted:plaintext-secret',
        grants: [{ groupId: context.groupId, userIds: [context.userId] }],
        grantHistory: [
          expect.objectContaining({
            groupId: context.groupId,
            addedUserIds: [context.userId],
            removedUserIds: [],
            changedBy: context.actorId,
            reason: 'Initial company mailbox setup',
          }),
        ],
      }),
    );
    const response = JSON.stringify(context.json.mock.calls[0][0]);
    expect(response).not.toContain('plaintext-secret');
    expect(response).not.toContain('encrypted:plaintext-secret');
    expect(response).toContain('credentialPresent');
  });

  it('rejects users outside the selected group without writing a mailbox', async () => {
    const context = setup({ findUsers: jest.fn().mockResolvedValue([]) });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_GRANT_INVALID',
    });
    expect(context.deps.createCompanyMailbox).not.toHaveBeenCalled();
  });

  it('rejects a group from another tenant without writing a mailbox', async () => {
    const context = setup();
    (context.deps.findGroupById as jest.Mock).mockResolvedValue({
      memberIds: [context.userId.toString()],
      tenantId: 'tenant-b',
    });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.deps.findUsers).not.toHaveBeenCalled();
    expect(context.deps.createCompanyMailbox).not.toHaveBeenCalled();
  });

  it('reports a committed failure when fail-open audit writing fails after create', async () => {
    const context = setup({
      recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit unavailable')),
      auditFailClosed: false,
    });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error_code: 'COMPANY_MAILBOX_AUDIT_FAILED_AFTER_COMMIT',
        committed: true,
      }),
    );
    expect(context.deps.createCompanyMailbox).toHaveBeenCalledTimes(1);
  });

  it('reports a committed failure when audit is configured fail-closed', async () => {
    const context = setup({
      recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit unavailable')),
    });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error_code: 'COMPANY_MAILBOX_AUDIT_FAILED_AFTER_COMMIT',
        committed: true,
      }),
    );
    expect(context.deps.createCompanyMailbox).toHaveBeenCalledTimes(1);
  });

  it('blocks creating a mailbox when fail-closed audit has no writer', async () => {
    const context = setup({ recordAuditEntry: undefined });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_AUDIT_UNAVAILABLE',
    });
    expect(context.deps.createCompanyMailbox).not.toHaveBeenCalled();
  });

  it('reports a committed update failure when fail-closed audit fails', async () => {
    const context = setup({
      recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit unavailable')),
    });
    const mailboxId = new Types.ObjectId();
    (context.deps.findCompanyMailboxById as jest.Mock).mockResolvedValue(mailboxDoc());
    context.req.params = { id: mailboxId.toString() };
    context.req.body = {
      expectedRevision: 1,
      reason: 'Update service name',
      displayName: 'Community Service One',
    } as unknown as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.deps.updateCompanyMailbox).toHaveBeenCalledTimes(1);
    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error_code: 'COMPANY_MAILBOX_AUDIT_FAILED_AFTER_COMMIT',
        committed: true,
      }),
    );
  });

  it('records changed users and revision-checks a reassignment', async () => {
    const previousUser = new Types.ObjectId();
    const context = setup();
    (context.deps.findUsers as jest.Mock).mockResolvedValue([
      { _id: context.userId } as unknown as IUser,
    ]);
    (context.deps.findGroupById as jest.Mock).mockResolvedValue({
      _id: context.groupId,
      name: 'Hillcrest',
      memberIds: [context.userId.toString()],
      tenantId: 'tenant-a',
    } as unknown as IGroup);
    (context.deps.findCompanyMailboxById as jest.Mock).mockResolvedValue(
      mailboxDoc({
        revision: 4,
        grants: [{ groupId: context.groupId, userIds: [previousUser] }],
      }),
    );
    const targetId = new Types.ObjectId();
    context.req.params = { id: targetId.toString() };
    context.req.body = {
      expectedRevision: 4,
      reason: 'Staff handover',
      grants: [{ groupId: context.groupId.toString(), userIds: [context.userId.toString()] }],
    } as unknown as typeof context.req.body;
    (context.deps.updateCompanyMailbox as jest.Mock).mockResolvedValue(mailboxDoc({ revision: 5 }));

    await context.handlers.update(context.req, context.res);

    expect(context.deps.updateCompanyMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 4,
        fields: { grants: [{ groupId: context.groupId, userIds: [context.userId] }] },
        grantEvents: [
          expect.objectContaining({
            groupId: context.groupId,
            addedUserIds: [context.userId],
            removedUserIds: [previousUser],
            changedBy: context.actorId,
            reason: 'Staff handover',
          }),
        ],
      }),
    );
  });
});
