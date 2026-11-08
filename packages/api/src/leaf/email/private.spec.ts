import { createPrivateEmailReader } from './private';

const actor = {
  userId: 'owner',
  tenantId: 'tenant',
  sessionId: 'session',
  surface: 'human' as const,
  projectId: null,
};
const mailbox = {
  id: 'mailbox',
  tenantId: 'tenant',
  ownerUserId: 'owner',
  active: true,
  revision: 1,
};

function setup() {
  const deps = {
    isSessionValid: jest.fn().mockResolvedValue(true),
    canReadEmail: jest.fn().mockResolvedValue(true),
    isProjectAllowed: jest.fn().mockResolvedValue(true),
    isPrivateContext: jest.fn().mockResolvedValue(true),
    findMailbox: jest.fn().mockResolvedValue({ ...mailbox }),
    readMailbox: jest.fn().mockResolvedValue('private content'),
  };
  return { deps, read: createPrivateEmailReader<string, string>(deps) };
}

it('returns private content only for the owner after checking again', async () => {
  const { deps, read } = setup();
  await expect(read(actor, 'mailbox', 'inbox')).resolves.toEqual({
    ok: true,
    value: 'private content',
    source: {
      classification: 'private_personal',
      tenantId: 'tenant',
      ownerUserId: 'owner',
      mailboxId: 'mailbox',
      mailboxRevision: 1,
    },
  });
  expect(deps.findMailbox).toHaveBeenCalledTimes(2);
  expect(deps.findMailbox).toHaveBeenCalledWith(actor, 'mailbox');
  expect(deps.isSessionValid).toHaveBeenCalledTimes(2);
  expect(deps.canReadEmail).toHaveBeenCalledTimes(2);
});

it.each([
  ['another owner', { ...mailbox, ownerUserId: 'other' }],
  ['another tenant', { ...mailbox, tenantId: 'other' }],
  ['another mailbox', { ...mailbox, id: 'other' }],
  ['inactive mailbox', { ...mailbox, active: false }],
  ['missing mailbox', null],
  ['invalid revision', { ...mailbox, revision: 0 }],
])('blocks %s before accessing mail', async (_label, stored) => {
  const { deps, read } = setup();
  deps.findMailbox.mockResolvedValue(stored);
  await expect(read(actor, 'mailbox', 'inbox')).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_ACCESS_DENIED' },
  });
  expect(deps.readMailbox).not.toHaveBeenCalled();
});

it.each(['isSessionValid', 'canReadEmail'] as const)(
  'rejects mail when %s is false or revoked during the read',
  async (check) => {
    const denied = setup();
    denied.deps[check].mockResolvedValue(false);
    expect((await denied.read(actor, 'mailbox', 'inbox')).ok).toBe(false);
    expect(denied.deps.readMailbox).not.toHaveBeenCalled();

    const revoked = setup();
    revoked.deps[check].mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await revoked.read(actor, 'mailbox', 'inbox')).ok).toBe(false);
    expect(revoked.deps.readMailbox).toHaveBeenCalledTimes(1);
  },
);

it('discards a result if ownership or revision changes during the read', async () => {
  const { deps, read } = setup();
  deps.findMailbox.mockResolvedValueOnce({ ...mailbox }).mockResolvedValueOnce({
    ...mailbox,
    revision: 2,
  });
  expect((await read(actor, 'mailbox', 'inbox')).ok).toBe(false);
});

it('discards a result if the mailbox address changes during the read', async () => {
  const { deps, read } = setup();
  deps.findMailbox
    .mockResolvedValueOnce({ ...mailbox, emailAddress: 'owner@example.test' })
    .mockResolvedValueOnce({ ...mailbox, emailAddress: 'other@example.test' });
  expect((await read(actor, 'mailbox', 'inbox')).ok).toBe(false);
  expect(deps.readMailbox).toHaveBeenCalledTimes(1);
});

it('rejects incomplete identity before any dependency is called', async () => {
  const { deps, read } = setup();
  expect((await read({ ...actor, tenantId: '' }, 'mailbox', 'inbox')).ok).toBe(false);
  expect(deps.findMailbox).not.toHaveBeenCalled();
  expect(deps.isSessionValid).not.toHaveBeenCalled();
});

it('requires and rechecks an authorized project and conversation for AI reads', async () => {
  const aiActor = {
    ...actor,
    surface: 'ai' as const,
    projectId: 'project',
    conversationId: 'conversation',
  };
  const allowed = setup();
  expect((await allowed.read(aiActor, 'mailbox', 'inbox')).ok).toBe(true);
  expect(allowed.deps.isProjectAllowed).toHaveBeenCalledTimes(2);

  const missing = setup();
  expect((await missing.read({ ...aiActor, projectId: '' }, 'mailbox', 'inbox')).ok).toBe(false);
  expect(missing.deps.readMailbox).not.toHaveBeenCalled();

  const conversationMissing = setup();
  expect(
    (await conversationMissing.read({ ...aiActor, conversationId: null }, 'mailbox', 'inbox')).ok,
  ).toBe(false);
  expect(conversationMissing.deps.readMailbox).not.toHaveBeenCalled();

  const denied = setup();
  denied.deps.isProjectAllowed.mockResolvedValue(false);
  expect((await denied.read(aiActor, 'mailbox', 'inbox')).ok).toBe(false);
  expect(denied.deps.readMailbox).not.toHaveBeenCalled();

  const revoked = setup();
  revoked.deps.isProjectAllowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await revoked.read(aiActor, 'mailbox', 'inbox')).ok).toBe(false);
});

it('rejects AI reads unless the conversation and memory context is private', async () => {
  const aiActor = {
    ...actor,
    surface: 'ai' as const,
    projectId: 'project',
    conversationId: 'conversation',
  };
  const denied = setup();
  denied.deps.isPrivateContext.mockResolvedValue(false);
  expect((await denied.read(aiActor, 'mailbox', 'inbox')).ok).toBe(false);
  expect(denied.deps.readMailbox).not.toHaveBeenCalled();

  const changed = setup();
  changed.deps.isPrivateContext.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await changed.read(aiActor, 'mailbox', 'inbox')).ok).toBe(false);
});

it('does not disguise a provider or repository failure as an authorization result', async () => {
  const { deps, read } = setup();
  deps.readMailbox.mockRejectedValue(new Error('provider failed'));
  await expect(read(actor, 'mailbox', 'inbox')).rejects.toThrow('provider failed');

  const unavailable = setup();
  unavailable.deps.findMailbox.mockRejectedValue(new Error('repository failed'));
  await expect(unavailable.read(actor, 'mailbox', 'inbox')).rejects.toThrow('repository failed');
  expect(unavailable.deps.readMailbox).not.toHaveBeenCalled();
});
