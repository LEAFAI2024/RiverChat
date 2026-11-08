import { createPrivateEmailFirstTurnAdmission, privateEmailAdmissionId } from './admission';

const scope = {
  surface: 'ai' as const,
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  groupId: '764',
  initialAgentId: 'agent',
  clientRequestId: 'request',
  claimToken: 'claim',
  sessionId: 'a'.repeat(64),
};

function setup() {
  const authorize = jest.fn().mockResolvedValue(true);
  const ownsClaim = jest.fn().mockResolvedValue(true);
  const createShell = jest.fn().mockResolvedValue({ ok: true, shellId: 'shell' });
  const isPrivate = jest.fn().mockResolvedValue(true);
  return {
    authorize,
    ownsClaim,
    createShell,
    isPrivate,
    admit: createPrivateEmailFirstTurnAdmission({ authorize, ownsClaim, createShell, isPrivate }),
  };
}

it('creates a protected shell only between two current authorization checks', async () => {
  const f = setup();
  await expect(f.admit(scope)).resolves.toEqual({ ok: true });
  expect(f.authorize).toHaveBeenCalledTimes(3);
  expect(f.createShell).toHaveBeenCalledWith(scope);
  expect(f.isPrivate).toHaveBeenCalledWith(scope);
  expect(f.authorize.mock.invocationCallOrder[0]).toBeLessThan(
    f.createShell.mock.invocationCallOrder[0],
  );
  expect(f.createShell.mock.invocationCallOrder[0]).toBeLessThan(
    f.authorize.mock.invocationCallOrder[1],
  );
  expect(f.isPrivate.mock.invocationCallOrder[0]).toBeLessThan(
    f.authorize.mock.invocationCallOrder[2],
  );
});

it('binds retries to the same owner, Project, mailbox, group, agent and request', () => {
  const key = Buffer.alloc(32, 7);
  const id = privateEmailAdmissionId(key, scope);
  expect(
    privateEmailAdmissionId(key, { ...scope, claimToken: 'new-claim', sessionId: 'b'.repeat(64) }),
  ).toBe(id);
  for (const changed of [
    { tenantId: 'other' },
    { userId: 'other' },
    { projectId: 'other' },
    { mailboxId: 'other' },
    { groupId: '765' },
    { conversationId: 'other' },
    { initialAgentId: 'other' },
    { clientRequestId: 'other' },
  ])
    expect(privateEmailAdmissionId(key, { ...scope, ...changed })).not.toBe(id);
  expect(() => privateEmailAdmissionId(Buffer.alloc(31), scope)).toThrow(
    'EMAIL_ADMISSION_KEY_INVALID',
  );
  expect(() =>
    privateEmailAdmissionId(key, { ...scope, initialAgentId: undefined } as never),
  ).toThrow('EMAIL_ADMISSION_SCOPE_INVALID');
});

it('denies invalid or revoked access without creating a shell', async () => {
  const f = setup();
  await expect(f.admit({ ...scope, sessionId: 'bad' })).resolves.toMatchObject({ ok: false });
  f.authorize.mockResolvedValueOnce(false);
  await expect(f.admit(scope)).resolves.toMatchObject({ ok: false, code: 'EMAIL_ACCESS_DENIED' });
  expect(f.createShell).not.toHaveBeenCalled();
});

it('binds every stage to the same immutable identity', async () => {
  const f = setup();
  const requestScope = { ...scope };
  f.authorize.mockImplementationOnce(async () => {
    requestScope.userId = 'other';
    return true;
  });
  await expect(f.admit(requestScope)).resolves.toEqual({ ok: true });
  expect(f.createShell).toHaveBeenCalledWith(scope);
  expect(f.isPrivate).toHaveBeenCalledWith(scope);
});

it('does not admit a request that has lost generation ownership', async () => {
  const f = setup();
  f.ownsClaim.mockResolvedValueOnce(false);
  await expect(f.admit(scope)).resolves.toMatchObject({
    ok: false,
    code: 'EMAIL_GENERATION_CLAIM_LOST',
  });
  expect(f.createShell).not.toHaveBeenCalled();
  f.ownsClaim.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.admit(scope)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_GENERATION_CLAIM_LOST',
    shellId: 'shell',
  });
});

it.each(['CONFLICT', 'INCOMPLETE', 'DENIED'] as const)(
  'does not admit a %s shell',
  async (code) => {
    const f = setup();
    f.createShell.mockResolvedValueOnce({
      ok: false,
      code,
      ...(code === 'INCOMPLETE' && { shellId: 'shell' }),
    });
    await expect(f.admit(scope)).resolves.toMatchObject({ ok: false });
    expect(f.isPrivate).not.toHaveBeenCalled();
  },
);

it('retains the created shell identifier for an incomplete result', async () => {
  const f = setup();
  f.createShell.mockResolvedValueOnce({ ok: false, code: 'INCOMPLETE', shellId: 'shell' });
  await expect(f.admit(scope)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_PRIVATE_CONVERSATION_INCOMPLETE',
    shellId: 'shell',
  });
});

it('withholds the turn if access is revoked or the shell is no longer private', async () => {
  const f = setup();
  f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.admit(scope)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_ACCESS_DENIED',
    shellId: 'shell',
  });
  f.isPrivate.mockResolvedValueOnce(false);
  await expect(f.admit(scope)).resolves.toMatchObject({
    ok: false,
    code: 'EMAIL_PRIVATE_CONVERSATION_UNCERTAIN',
  });
  f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.admit(scope)).resolves.toMatchObject({ ok: false, code: 'EMAIL_ACCESS_DENIED' });
});

it('does not turn an operational failure into permission or absence', async () => {
  const f = setup();
  f.createShell.mockRejectedValueOnce(new Error('store unavailable'));
  await expect(f.admit(scope)).rejects.toThrow('store unavailable');
  expect(f.isPrivate).not.toHaveBeenCalled();
});

it('retains the shell identifier if post-creation verification fails', async () => {
  const f = setup();
  f.isPrivate.mockRejectedValueOnce(new Error('private store unavailable'));
  await expect(f.admit(scope)).rejects.toMatchObject({
    message: 'EMAIL_PRIVATE_CONVERSATION_ADMISSION_UNCERTAIN',
    shellId: 'shell',
  });
});

it('does not serialize internal shell identity or underlying exceptions', async () => {
  const f = setup();
  f.isPrivate.mockRejectedValueOnce(new Error('sensitive store diagnostic'));
  const error = await f.admit(scope).catch((failure: unknown) => failure);
  expect(JSON.stringify(error)).not.toContain('shell');
  expect(JSON.stringify(error)).not.toContain('sensitive store diagnostic');
});
