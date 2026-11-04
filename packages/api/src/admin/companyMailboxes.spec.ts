import { Types } from 'mongoose';
import type { Response } from 'express';
import type { AdminCompanyMailboxDeps } from './companyMailboxes';
import type { ServerRequest } from '~/types/http';
import { createAdminCompanyMailboxHandlers } from './companyMailboxes';

function mailboxDoc(overrides: Record<string, unknown> = {}) {
  const id = new Types.ObjectId();
  return {
    id: id.toString(),
    tenantId: 'tenant-a',
    displayName: 'Community Service 1',
    emailAddress: 'service1@example.com',
    authUsername: 'service1@example.com',
    credentialPresent: true,
    connectionVerified: true,
    grants: [],
    grantHistory: [],
    active: true,
    revision: 1,
    createdBy: new Types.ObjectId().toString(),
    updatedBy: new Types.ObjectId().toString(),
    ...overrides,
  };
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
    query: {},
    body: {},
  } as unknown as ServerRequest;
  const res = { status, json } as unknown as Response;
  const deps: AdminCompanyMailboxDeps = {
    withTenantContext: jest.fn((_tenantId, next) => next()),
    createCompanyMailbox: jest.fn().mockResolvedValue(mailboxDoc()),
    listCompanyMailboxes: jest.fn().mockResolvedValue([]),
    listCompanyMailboxGroups: jest.fn().mockResolvedValue([]),
    countCompanyMailboxGroups: jest.fn().mockResolvedValue(0),
    findCompanyMailboxById: jest.fn().mockResolvedValue(null),
    updateCompanyMailbox: jest.fn().mockResolvedValue(mailboxDoc()),
    findCompanyMailboxGroupById: jest.fn().mockResolvedValue({
      id: groupId.toString(),
      memberIds: [userId.toString()],
      tenantId: 'tenant-a',
    }),
    findCompanyMailboxGroupMembers: jest
      .fn()
      .mockResolvedValue([{ id: userId.toString(), name: '', email: '' }]),
    encryptSecret: jest.fn((secret: string) => `encrypted:${secret}`),
    verifyCredentials: jest.fn().mockResolvedValue({
      ok: true,
      identity: {
        username: 'service1@example.com',
        storageHost: 'mail.example.com',
        storagePort: 993,
        storageSecurity: 'ssl',
      },
    }),
    newMailboxId: jest.fn(() => new Types.ObjectId().toString()),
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
  authUsername: 'service1@example.com',
  authSecret: 'plaintext-secret',
  reason: 'Initial company mailbox setup',
  grants: [{ groupId: groupId.toString(), userIds: [userId.toString()] }],
});

const companyIdentity = {
  username: 'service1@example.com',
  storageHost: 'mail.example.com',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};

describe('admin company mailbox handlers', () => {
  it('fails closed when tenant context is absent before entering tenant-scoped storage', () => {
    const context = setup();
    const next = jest.fn();
    context.req.user = { _id: context.actorId } as typeof context.req.user;

    context.handlers.tenantContext(context.req, context.res, next);

    expect(context.status).toHaveBeenCalledWith(403);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'TENANT_CONTEXT_REQUIRED',
    });
    expect(context.deps.withTenantContext).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('sets the authenticated tenant context before continuing', () => {
    const context = setup();
    const next = jest.fn();

    context.handlers.tenantContext(context.req, context.res, next);

    expect(context.deps.withTenantContext).toHaveBeenCalledWith('tenant-a', next);
  });

  it('rejects missing required creation fields before persisting', async () => {
    const context = setup();

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_INPUT_INVALID',
    });
    expect(context.deps.createCompanyMailbox).not.toHaveBeenCalled();
  });

  it('returns a conflict when a mailbox email already exists in the tenant', async () => {
    const context = setup({
      createCompanyMailbox: jest.fn().mockRejectedValue({ code: 11000 }),
    });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_EMAIL_EXISTS',
    });
  });

  it.each([
    ['COMPANY_MAILBOX_ADDRESS_CONFLICT', 409, 'COMPANY_MAILBOX_EMAIL_EXISTS'],
    ['MAILBOX_WRITE_FENCE_UNAVAILABLE', 503, 'COMPANY_MAILBOX_WRITE_UNAVAILABLE'],
  ])(
    'maps guarded write failure %s without exposing its details',
    async (code, status, errorCode) => {
      const context = setup({
        createCompanyMailbox: jest.fn().mockRejectedValue({ code, message: 'secret' }),
      });
      context.req.body = validBody(
        context.groupId,
        context.userId,
      ) as unknown as typeof context.req.body;
      await context.handlers.create(context.req, context.res);
      expect(context.status).toHaveBeenCalledWith(status);
      expect(context.json).toHaveBeenCalledWith({ success: false, error_code: errorCode });
    },
  );

  it('lists only the current tenant groups with bounded pagination', async () => {
    const context = setup();
    context.req.query = { limit: '500', offset: '2' } as typeof context.req.query;
    (context.deps.listCompanyMailboxGroups as jest.Mock).mockResolvedValue([
      { id: context.groupId.toString(), name: 'Hillcrest' },
    ]);
    (context.deps.countCompanyMailboxGroups as jest.Mock).mockResolvedValue(101);

    await context.handlers.listGroups(context.req, context.res);

    expect(context.deps.listCompanyMailboxGroups).toHaveBeenCalledWith({
      tenantId: 'tenant-a',
      limit: 100,
      offset: 2,
    });
    expect(context.deps.countCompanyMailboxGroups).toHaveBeenCalledWith({ tenantId: 'tenant-a' });
    expect(context.json).toHaveBeenCalledWith({
      groups: [{ id: context.groupId.toString(), name: 'Hillcrest' }],
      total: 101,
      limit: 100,
      offset: 2,
    });
  });

  it('does not reveal a group or its members across tenant boundaries', async () => {
    const context = setup({
      findCompanyMailboxGroupById: jest.fn().mockResolvedValue({
        id: new Types.ObjectId().toString(),
        tenantId: 'tenant-b',
        memberIds: [new Types.ObjectId().toString()],
      }),
    });
    (context.req.params as { id?: string }).id = context.groupId.toString();

    await context.handlers.listGroupMembers(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(404);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_GROUP_NOT_FOUND',
    });
    expect(context.deps.findCompanyMailboxGroupMembers).not.toHaveBeenCalled();
  });

  it('returns only current-tenant group members with minimal identity fields', async () => {
    const context = setup();
    (context.deps.findCompanyMailboxGroupMembers as jest.Mock).mockResolvedValue([
      { id: context.userId.toString(), name: 'A. User', email: 'a@example.com' },
    ]);
    (context.req.params as { id?: string }).id = context.groupId.toString();
    context.req.query = { limit: '10', offset: '0' } as typeof context.req.query;

    await context.handlers.listGroupMembers(context.req, context.res);

    expect(context.deps.findCompanyMailboxGroupMembers).toHaveBeenCalledWith('tenant-a', [
      context.userId.toString(),
    ]);
    expect(context.json).toHaveBeenCalledWith({
      members: expect.arrayContaining([
        expect.objectContaining({ name: 'A. User', email: 'a@example.com' }),
      ]),
      total: 1,
      limit: 10,
      offset: 0,
    });
  });

  it('verifies Roundcube credentials before storing an encrypted company mailbox', async () => {
    const context = setup();
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    const credentialBundle = JSON.stringify({
      version: 1,
      emailAddress: 'service1@example.com',
      authUsername: 'service1@example.com',
      password: 'plaintext-secret',
      identity: companyIdentity,
    });
    expect(context.deps.verifyCredentials).toHaveBeenCalledWith(
      'service1@example.com',
      'plaintext-secret',
      'service1@example.com',
    );
    expect(context.deps.encryptSecret).toHaveBeenCalledWith(credentialBundle);
    expect(context.deps.findCompanyMailboxGroupMembers).toHaveBeenCalledWith('tenant-a', [
      context.userId.toString(),
    ]);
    expect(context.deps.newMailboxId).toHaveBeenCalledTimes(1);
    expect(context.deps.createCompanyMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'Community Service 1',
        emailAddress: 'service1@example.com',
        authUsername: 'service1@example.com',
        encryptedAuthSecret: `encrypted:${credentialBundle}`,
        connectionIdentity: companyIdentity,
        connectionVerified: true,
        roundcubeConfigVersion: 1,
        grants: [{ groupId: context.groupId.toString(), userIds: [context.userId.toString()] }],
        grantHistory: [
          expect.objectContaining({
            groupId: context.groupId.toString(),
            addedUserIds: [context.userId.toString()],
            removedUserIds: [],
            changedBy: context.actorId.toString(),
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

  it('rejects invalid Roundcube credentials without storing a company mailbox', async () => {
    const context = setup({
      verifyCredentials: jest.fn().mockResolvedValue({
        ok: false,
        code: 'EMAIL_CREDENTIAL_REJECTED',
      }),
    });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(422);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_CREDENTIALS_REJECTED',
    });
    expect(context.deps.encryptSecret).not.toHaveBeenCalled();
    expect(context.deps.createCompanyMailbox).not.toHaveBeenCalled();
  });

  it('requires fresh credentials before changing the email address or login name', async () => {
    const current = mailboxDoc({ revision: 3 });
    const context = setup({ findCompanyMailboxById: jest.fn().mockResolvedValue(current) });
    (context.req.params as { id?: string }).id = current.id;
    context.req.body = {
      expectedRevision: 3,
      reason: 'Update mailbox login',
      emailAddress: 'new-address@example.com',
    } as unknown as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_CREDENTIALS_REQUIRED',
    });
    expect(context.deps.verifyCredentials).not.toHaveBeenCalled();
    expect(context.deps.updateCompanyMailbox).not.toHaveBeenCalled();
  });

  it('verifies updated Roundcube credentials against the normalized mailbox identity', async () => {
    const current = mailboxDoc({ revision: 3 });
    const customIdentity = { ...companyIdentity, username: 'custom-login' };
    const context = setup({
      findCompanyMailboxById: jest.fn().mockResolvedValue(current),
      verifyCredentials: jest.fn().mockResolvedValue({ ok: true, identity: customIdentity }),
    });
    (context.req.params as { id?: string }).id = current.id;
    context.req.body = {
      expectedRevision: 3,
      reason: 'Update mailbox credentials',
      emailAddress: 'NEW-address@example.com',
      authUsername: 'custom-login',
      authSecret: 'new-password',
    } as unknown as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.deps.verifyCredentials).toHaveBeenCalledWith(
      'new-address@example.com',
      'new-password',
      'custom-login',
    );
    expect(context.deps.updateCompanyMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({
          emailAddress: 'new-address@example.com',
          authUsername: 'custom-login',
          connectionIdentity: customIdentity,
          connectionVerified: true,
          roundcubeConfigVersion: 1,
          encryptedAuthSecret: expect.stringContaining('new-password'),
        }),
      }),
    );
    expect(JSON.stringify(context.json.mock.calls[0][0])).not.toContain('new-password');
  });

  it('rejects users outside the selected group without writing a mailbox', async () => {
    const context = setup({ findCompanyMailboxGroupMembers: jest.fn().mockResolvedValue([]) });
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
    (context.deps.findCompanyMailboxGroupById as jest.Mock).mockResolvedValue({
      id: context.groupId.toString(),
      memberIds: [context.userId.toString()],
      tenantId: 'tenant-b',
    });
    context.req.body = validBody(
      context.groupId,
      context.userId,
    ) as unknown as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.deps.findCompanyMailboxGroupMembers).not.toHaveBeenCalled();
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
    (context.deps.findCompanyMailboxGroupMembers as jest.Mock).mockResolvedValue([
      { id: context.userId.toString(), name: '', email: '' },
    ]);
    (context.deps.findCompanyMailboxGroupById as jest.Mock).mockResolvedValue({
      id: context.groupId.toString(),
      memberIds: [context.userId.toString()],
      tenantId: 'tenant-a',
    });
    (context.deps.findCompanyMailboxById as jest.Mock).mockResolvedValue(
      mailboxDoc({
        revision: 4,
        grants: [{ groupId: context.groupId.toString(), userIds: [previousUser.toString()] }],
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
        fields: {
          grants: [{ groupId: context.groupId.toString(), userIds: [context.userId.toString()] }],
        },
        grantEvents: [
          expect.objectContaining({
            groupId: context.groupId.toString(),
            addedUserIds: [context.userId.toString()],
            removedUserIds: [previousUser.toString()],
            changedBy: context.actorId.toString(),
            reason: 'Staff handover',
          }),
        ],
      }),
    );
  });

  it('rejects stale mailbox edits and does not write', async () => {
    const context = setup({
      findCompanyMailboxById: jest.fn().mockResolvedValue(mailboxDoc({ revision: 4 })),
    });
    (context.req.params as { id?: string }).id = new Types.ObjectId().toString();
    context.req.body = {
      expectedRevision: 3,
      reason: 'Concurrent staff handover',
      displayName: 'Community Services 1',
    } as unknown as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_REVISION_CONFLICT',
    });
    expect(context.deps.updateCompanyMailbox).not.toHaveBeenCalled();
  });

  it('returns a conflict when an edit changes to an email already used in the tenant', async () => {
    const context = setup({
      findCompanyMailboxById: jest.fn().mockResolvedValue(mailboxDoc({ revision: 4 })),
      updateCompanyMailbox: jest.fn().mockRejectedValue({ code: 11000 }),
    });
    (context.req.params as { id?: string }).id = new Types.ObjectId().toString();
    context.req.body = {
      expectedRevision: 4,
      reason: 'Correct mailbox address',
      emailAddress: 'already-used@example.com',
      authSecret: 'new-credential',
    } as unknown as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_EMAIL_EXISTS',
    });
  });
});
