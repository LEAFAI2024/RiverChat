import { Types } from 'mongoose';
import { createAssignedCompanyMailboxHandler } from './company-email';

const actorId = new Types.ObjectId();
const groupId = new Types.ObjectId();
const tenantId = 'tenant-one';

function setup() {
  const mailbox = {
    _id: new Types.ObjectId(),
    active: true,
    displayName: 'Community Service 1',
    emailAddress: 'service1@example.com',
    encryptedAuthSecret: 'must-not-leak',
    grants: [{ groupId, userIds: [actorId] }],
  };
  const deps = {
    listCompanyMailboxesForUser: jest.fn().mockResolvedValue([mailbox]),
    findGroupById: jest.fn().mockResolvedValue({
      tenantId,
      memberIds: [actorId.toString()],
    }),
    logError: jest.fn(),
  };
  const req = { user: { _id: actorId, tenantId } };
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  return { deps, req, res, mailbox };
}

describe('assigned company mailboxes', () => {
  it('returns only safe summary fields after confirming current group membership', async () => {
    const { deps, req, res, mailbox } = setup();
    await createAssignedCompanyMailboxHandler(deps as never)(req as never, res as never);

    expect(deps.listCompanyMailboxesForUser).toHaveBeenCalledWith(tenantId, actorId);
    expect(deps.findGroupById).toHaveBeenCalledWith(groupId);
    expect(res.json).toHaveBeenCalledWith({
      mailboxes: [
        {
          id: mailbox._id.toString(),
          displayName: mailbox.displayName,
          emailAddress: mailbox.emailAddress,
        },
      ],
    });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain(mailbox.encryptedAuthSecret);
  });

  it('omits mailboxes when current group membership has been revoked', async () => {
    const { deps, req, res } = setup();
    deps.findGroupById.mockResolvedValue({ tenantId, memberIds: [] } as never);
    await createAssignedCompanyMailboxHandler(deps as never)(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({ mailboxes: [] });
  });

  it('fails closed when the group belongs to another tenant', async () => {
    const { deps, req, res } = setup();
    deps.findGroupById.mockResolvedValue({
      tenantId: 'tenant-two',
      memberIds: [actorId.toString()],
    } as never);
    await createAssignedCompanyMailboxHandler(deps as never)(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({ mailboxes: [] });
  });

  it('rejects requests without tenant or authenticated actor context', async () => {
    const { deps, req, res } = setup();
    req.user.tenantId = '';
    await createAssignedCompanyMailboxHandler(deps as never)(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(deps.listCompanyMailboxesForUser).not.toHaveBeenCalled();

    const missingActor = setup();
    missingActor.req.user._id = undefined as never;
    await createAssignedCompanyMailboxHandler(missingActor.deps as never)(
      missingActor.req as never,
      missingActor.res as never,
    );
    expect(missingActor.res.status).toHaveBeenCalledWith(401);
    expect(missingActor.deps.listCompanyMailboxesForUser).not.toHaveBeenCalled();
  });

  it('returns a safe failure and logs metadata when the mailbox query fails', async () => {
    const { deps, req, res } = setup();
    deps.listCompanyMailboxesForUser.mockRejectedValue(new Error('credential-bearing failure'));
    await createAssignedCompanyMailboxHandler(deps as never)(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'COMPANY_MAILBOX_LIST_FAILED',
    });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('credential-bearing failure');
    expect(deps.logError).toHaveBeenCalledWith(
      '[companyEmail] Failed to list assigned mailboxes',
      expect.any(Object),
    );
  });
});
