import { PermissionTypes } from 'librechat-data-provider';
import { createCompanyEmailHandlers } from './company-email';

const actorId = '0123456789abcdef01234567';
const groupId = '1123456789abcdef01234567';
const tenantId = 'tenant-one';

function setup() {
  const mailbox = {
    id: '2123456789abcdef01234567',
    active: true,
    displayName: 'Community Service 1',
    emailAddress: 'service1@example.com',
    grants: [{ groupId, userIds: [actorId] }],
  };
  const next = jest.fn();
  const deps = {
    withTenantContext: jest.fn((_tenantId, callback) => callback()),
    getRoleByName: jest.fn().mockResolvedValue({
      permissions: { [PermissionTypes.LEAF_EMAIL]: { USE: true, READ: true } },
    }),
    listCompanyMailboxesForUser: jest.fn().mockResolvedValue([mailbox]),
    findGroupById: jest.fn().mockResolvedValue({
      tenantId,
      memberIds: [actorId],
    }),
    logError: jest.fn(),
  };
  const req = { user: { _id: { toString: () => actorId }, tenantId, role: 'MANAGER' } };
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
  };
  return { deps, handlers: createCompanyEmailHandlers(deps), req, res, next, mailbox };
}

describe('company email handlers', () => {
  it('sets no-store and establishes tenant context before database access', () => {
    const { deps, handlers, req, res, next } = setup();
    handlers.noStore(req as never, res as never, next);
    handlers.tenantContext(req as never, res as never, next);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(deps.withTenantContext).toHaveBeenCalledWith(tenantId, next);
  });

  it('requires both EMAIL USE and READ role permissions', async () => {
    const { handlers, req, res, next } = setup();
    await handlers.checkReadAccess(req as never, res as never, next);
    expect(next).toHaveBeenCalledTimes(1);

    const denied = setup();
    denied.deps.getRoleByName.mockResolvedValue({
      permissions: { [PermissionTypes.LEAF_EMAIL]: { USE: true, READ: false } },
    } as never);
    await denied.handlers.checkReadAccess(denied.req as never, denied.res as never, denied.next);
    expect(denied.res.status).toHaveBeenCalledWith(403);
    expect(denied.next).not.toHaveBeenCalled();
  });

  it('does not grant access through the retired Nextcloud permission', async () => {
    const { deps, handlers, req, res, next } = setup();
    deps.getRoleByName.mockResolvedValue({
      permissions: { [PermissionTypes.NEXTCLOUD_EMAIL]: { USE: true, READ: true } },
    } as never);
    await handlers.checkReadAccess(req as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it.each([
    ['missing USE', { USE: false, READ: true }],
    ['missing READ', { USE: true, READ: false }],
    ['no grant', undefined],
  ])('does not grant an administrator implicit email access: %s', async (_label, permission) => {
    const { deps, handlers, req, res, next } = setup();
    req.user.role = 'ADMIN';
    deps.getRoleByName.mockResolvedValue({
      permissions: { [PermissionTypes.LEAF_EMAIL]: permission },
    } as never);
    await handlers.checkReadAccess(req as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('returns safe mailbox summaries only for current group members', async () => {
    const { deps, handlers, req, res, mailbox } = setup();
    await handlers.listMailboxes(req as never, res as never);
    expect(deps.listCompanyMailboxesForUser).toHaveBeenCalledWith(tenantId, actorId);
    expect(deps.findGroupById).toHaveBeenCalledWith(groupId);
    expect(res.json).toHaveBeenCalledWith({
      mailboxes: [
        {
          id: mailbox.id,
          displayName: mailbox.displayName,
          emailAddress: mailbox.emailAddress,
        },
      ],
    });
  });

  it.each([
    ['membership revoked', { tenantId, memberIds: [] }],
    ['foreign tenant group', { tenantId: 'tenant-two', memberIds: [actorId] }],
  ])('omits assigned mailbox when access is invalid: %s', async (_label, group) => {
    const { deps, handlers, req, res } = setup();
    deps.findGroupById.mockResolvedValue(group as never);
    await handlers.listMailboxes(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({ mailboxes: [] });
  });

  it('fails closed when tenant or actor context is missing', async () => {
    const missingTenant = setup();
    missingTenant.req.user.tenantId = '';
    expect(
      missingTenant.handlers.tenantContext(
        missingTenant.req as never,
        missingTenant.res as never,
        missingTenant.next,
      ),
    ).toBeDefined();
    expect(missingTenant.res.status).toHaveBeenCalledWith(403);

    const missingActor = setup();
    missingActor.req.user._id = undefined as never;
    await missingActor.handlers.listMailboxes(missingActor.req as never, missingActor.res as never);
    expect(missingActor.res.status).toHaveBeenCalledWith(401);
    expect(missingActor.deps.listCompanyMailboxesForUser).not.toHaveBeenCalled();
  });

  it('does not expose role lookup or mailbox query errors', async () => {
    const roleFailure = setup();
    roleFailure.deps.getRoleByName.mockRejectedValue(new Error('sensitive database detail'));
    await roleFailure.handlers.checkReadAccess(
      roleFailure.req as never,
      roleFailure.res as never,
      roleFailure.next,
    );
    expect(roleFailure.res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'EMAIL_ROLE_LOOKUP_FAILED',
    });

    const mailboxFailure = setup();
    mailboxFailure.deps.listCompanyMailboxesForUser.mockRejectedValue(
      new Error('credential-bearing failure'),
    );
    await mailboxFailure.handlers.listMailboxes(
      mailboxFailure.req as never,
      mailboxFailure.res as never,
    );
    expect(mailboxFailure.res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_LIST_FAILED',
    });
    expect(JSON.stringify(mailboxFailure.res.json.mock.calls)).not.toContain(
      'credential-bearing failure',
    );
    expect(mailboxFailure.deps.logError).toHaveBeenCalledWith(
      '[companyEmail] Failed to list assigned mailboxes',
      expect.any(Object),
    );
  });
});
