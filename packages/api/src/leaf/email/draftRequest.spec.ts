import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import { createPrivateEmailDraftRequestPort } from './draftRequest';
import { createPrivateEmailAssistantDraftTool } from './draftMcp';
import { createPrivateEmailCredentialVault } from './credential';
import { sealPrivateEmailBundle } from './credentialBundle';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
};
const actor = { ...scope, surface: 'ai' as const };
const address = 'owner@example.test';
const identity = {
  username: address,
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const invocation = {
  toolCall: { id: 'call-1' },
  configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response', 5]) },
};
const payload = {
  operation: 'create' as const,
  to: [],
  cc: [],
  subject: 'Draft',
  text: 'Synthetic',
};

function fixture() {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const credential = {
    emailAddress: address,
    authMode: 'password' as const,
    revision: 1,
    sealedCredential: sealPrivateEmailBundle(
      vault,
      { tenantId: scope.tenantId, userId: scope.userId, mailboxId: scope.mailboxId },
      address,
      'synthetic',
      identity,
    ),
  };
  const mailbox = {
    id: scope.mailboxId,
    tenantId: scope.tenantId,
    ownerUserId: scope.userId,
    emailAddress: address,
    active: true,
    revision: 1,
  };
  const readPort = {
    authorizeRead: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: scope.mailboxId }),
  };
  const verifyGeneration = jest.fn().mockResolvedValue(true);
  const authorizeCreate = jest.fn().mockResolvedValue(undefined);
  const authorizeUpdate = jest.fn().mockResolvedValue(undefined);
  const dispatch = jest.fn().mockResolvedValue({ uid: 7, uidValidity: 42 });
  const saveProvider = jest.fn(async (_connection, _draft, beforeDispatch) => {
    await beforeDispatch();
    return dispatch();
  });
  const port = createPrivateEmailDraftRequestPort({
    readPort,
    authorizeCreate,
    authorizeUpdate,
    verifyGeneration,
    operationKey: Buffer.alloc(32, 1),
    resolveScope: async () => scope,
    service: {
      vault,
      findMailbox: async () => mailbox,
      readCredential: async () => credential,
      saveProvider,
      journal: {
        reserve: async () => ({ status: 'acquired' }),
        complete: async () => {},
        releaseBeforeDispatch: async () => {},
      },
    },
  });
  return {
    port,
    mailbox,
    readPort,
    authorizeCreate,
    authorizeUpdate,
    verifyGeneration,
    saveProvider,
    dispatch,
  };
}

it('updates the owner draft via MCP and rechecks UPDATE permission before dispatch', async () => {
  const f = fixture();
  const tool = createPrivateEmailAssistantDraftTool(
    { ...f.port, ...f.readPort },
    'project',
    'conversation',
    async (operation) => (operation === 'update' ? f.authorizeUpdate() : f.authorizeCreate()),
  );
  const args = { ...payload, operation: 'update' as const, previous: { uid: 5, uidValidity: 42 } };
  const result = await tool.invoke(
    { type: 'tool_call', id: 'call-1', name: tool.name, args },
    { configurable: invocation.configurable },
  );
  expect(result.content).toBe('{"uid":7,"uidValidity":42}');
  expect(f.saveProvider.mock.calls[0][1]).toMatchObject(args);
  expect(f.authorizeUpdate.mock.calls.length).toBeGreaterThanOrEqual(3);
});

it('rejects update without its own permission and refuses changing the bound operation', async () => {
  const f = fixture();
  f.authorizeUpdate.mockRejectedValue(new Error('denied'));
  await expect(
    f.port.resolveOperationId(invocation, { actor, mailboxId: scope.mailboxId }, 'update'),
  ).rejects.toThrow();
  expect(f.dispatch).not.toHaveBeenCalled();
  const id = await f.port.resolveOperationId(invocation, { actor, mailboxId: scope.mailboxId });
  expect(
    await f.port.write(
      actor,
      scope.mailboxId,
      {
        ...payload,
        operation: 'update',
        previous: { uid: 5, uidValidity: 42 },
        operationId: id,
      },
      new AbortController().signal,
    ),
  ).toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
});

it('rejects an update when UPDATE access is revoked immediately before dispatch', async () => {
  const f = fixture();
  const id = await f.port.resolveOperationId(
    invocation,
    { actor, mailboxId: scope.mailboxId },
    'update',
  );
  f.saveProvider.mockImplementationOnce(async (_connection, _draft, beforeDispatch) => {
    f.authorizeUpdate.mockRejectedValue(new Error('denied'));
    await beforeDispatch();
    return f.dispatch();
  });
  await expect(
    f.port.write(
      actor,
      scope.mailboxId,
      {
        ...payload,
        operation: 'update',
        previous: { uid: 5, uidValidity: 42 },
        operationId: id,
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  expect(f.dispatch).not.toHaveBeenCalled();
});

it('connects the SDK draft call to the owner-scoped service and rechecks the generation', async () => {
  const f = fixture();
  const tool = createPrivateEmailAssistantDraftTool(
    { ...f.port, ...f.readPort },
    'project',
    'conversation',
    f.port.authorizeCreate,
  );
  const result = await tool.invoke(
    { type: 'tool_call', id: 'call-1', name: tool.name, args: payload },
    { configurable: invocation.configurable },
  );
  expect(result.content).toBe('{"uid":7,"uidValidity":42}');
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  expect(f.verifyGeneration.mock.calls.length).toBeGreaterThanOrEqual(3);
});

it('rejects another owner and stops dispatch when the generation is no longer active', async () => {
  const f = fixture();
  const id = await f.port.resolveOperationId(invocation, { actor, mailboxId: scope.mailboxId });
  const input = { ...payload, operationId: id };
  const signal = new AbortController().signal;
  expect(await f.port.write({ ...actor, userId: 'other' }, scope.mailboxId, input, signal)).toEqual(
    { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' },
  );
  f.saveProvider.mockImplementationOnce(async (_connection, _draft, beforeDispatch) => {
    f.verifyGeneration.mockResolvedValue(false);
    await beforeDispatch();
    return f.dispatch();
  });
  expect(await f.port.write(actor, scope.mailboxId, input, signal)).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_ACCESS_DENIED',
  });
  expect(f.dispatch).not.toHaveBeenCalled();
});

it.each(['owner', 'revision', 'disconnect'] as const)(
  'rejects a mailbox %s change before provider dispatch',
  async (change) => {
    const f = fixture();
    const id = await f.port.resolveOperationId(invocation, { actor, mailboxId: scope.mailboxId });
    f.saveProvider.mockImplementationOnce(async (_connection, _draft, beforeDispatch) => {
      if (change === 'owner') f.mailbox.ownerUserId = 'other';
      else if (change === 'revision') f.mailbox.revision += 1;
      else f.mailbox.active = false;
      await beforeDispatch();
      return f.dispatch();
    });
    await expect(
      f.port.write(
        actor,
        scope.mailboxId,
        { ...payload, operationId: id },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
    expect(f.dispatch).not.toHaveBeenCalled();
  },
);
