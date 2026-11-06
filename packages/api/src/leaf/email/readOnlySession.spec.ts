import { createPrivateEmailReadOnlySession } from './readOnlySession';
import { FoundationError } from '../foundation/types';

const userId = 'a'.repeat(24);
const mailboxId = 'b'.repeat(24);
const tenantId = 'tenant-a';
const sessionId = 'c'.repeat(64);
const emailAddress = 'staff@example.test';
const context = { riverUserId: userId, leafUserId: '42', tenantId, sessionId };
const actor = { userId, tenantId, sessionId, surface: 'human' as const, projectId: null };
const mailbox = {
  id: mailboxId,
  tenantId,
  ownerUserId: userId,
  emailAddress,
  revision: 1,
  active: true,
};

it('binds a read-only session to its mailbox revision, live session and authorized Project', async () => {
  const authorizeProject = jest.fn().mockResolvedValue(undefined);
  const resolveSessionReference = jest.fn().mockResolvedValue(sessionId);
  const findMailbox = jest.fn().mockResolvedValue(mailbox);
  const policy = createPrivateEmailReadOnlySession({
    bridgeKey: Buffer.alloc(32, 4),
    bridge: { resolveSessionReference, context: async () => context },
    authorizeProject,
    mailboxAddressForOwner: (owner) =>
      owner.userId === userId && owner.tenantId === tenantId ? emailAddress : undefined,
    findMailbox,
  });
  const scope = await policy.issue(actor, mailboxId);
  expect(scope).toBeDefined();
  expect(scope).not.toContain(sessionId);
  await expect(policy.check(scope!, 'd'.repeat(24))).resolves.toBe(false);
  await expect(policy.check('x' + scope)).resolves.toBe(false);
  expect(resolveSessionReference).not.toHaveBeenCalled();
  await expect(policy.check(scope!, mailboxId)).resolves.toBe(true);
  expect(authorizeProject).toHaveBeenCalledWith(context);
  authorizeProject.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
  await expect(policy.check(scope!)).resolves.toBe(false);
  findMailbox.mockResolvedValueOnce({ ...mailbox, revision: 2 });
  await expect(policy.check(scope!)).resolves.toBe(false);
  resolveSessionReference.mockRejectedValueOnce(new FoundationError('SESSION_INVALID'));
  await expect(policy.check(scope!)).resolves.toBe(false);
  await expect(
    policy.issue({ ...actor, tenantId: 'tenant-b' }, mailboxId),
  ).resolves.toBeUndefined();
  await expect(policy.issue(actor, 'd'.repeat(24))).rejects.toThrow('EMAIL_ACCESS_DENIED');
  findMailbox.mockResolvedValueOnce({ ...mailbox, ownerUserId: 'd'.repeat(24) });
  await expect(policy.issue(actor, mailboxId)).rejects.toThrow('EMAIL_ACCESS_DENIED');
});
