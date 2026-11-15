import { encodeEphemeralAgentId } from 'librechat-data-provider';
import type { NextFunction, Request, Response } from 'express';
import { createPrivateDraftReadBridge } from './draftReadBridge';
import { getLeafRequestSessionId } from '../login/session';
import { createLeafPrivateEmailRuntime } from './runtime';
import { LEAF_SESSION_COOKIE } from '../login/http';

const owner = {
  tenantId: 'tenant-a',
  userId: 'user-a',
  riverUserId: 'user-a',
  leafUserId: '61',
  sessionId: 'a'.repeat(64),
};

function makeRuntime(
  allowed = true,
  createFailure?: Error,
  draftReadBridge?: Parameters<typeof createPrivateDraftReadBridge>[0],
) {
  const createConversation = jest.fn(async () => {
    if (createFailure) throw createFailure;
    return { ok: true as const, shellId: 'shell-1' };
  });
  const authorizeResponse = jest.fn(async () => undefined);
  const resolveAdmissionScope = jest.fn(
    async (): Promise<{ groupId: string; mailboxId: string } | null> => ({
      groupId: '772',
      mailboxId: 'b'.repeat(24),
    }),
  );
  const authorizeAdmission = jest.fn(async () => allowed);
  const runtime = createLeafPrivateEmailRuntime({
    ...(draftReadBridge && { draftReadBridge }),
    admissionKey: Buffer.alloc(32, 7),
    createConversation,
    resolveAdmissionScope,
    authorizeAdmission,
    vault: {} as never,
    maxPasswordBytes: 4096,
    canConnect: async () => false,
    verifyCredentials: {} as never,
    newMailboxId: () => 'c'.repeat(24),
    createMailbox: async () => {
      throw new Error('unused');
    },
    findMailbox: async () => null,
    readCredential: async () => null,
    canReadEmail: async () => true,
    isProjectAllowed: async () => true,
    isPrivateContext: async () => true,
    readProvider: {} as never,
    listMailboxes: async () => [],
    bridge: { context: async () => owner } as never,
    requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
    authorizeResponse,
    selectMailbox: async () => 'b'.repeat(24),
    maxBodyBytes: 8192,
    maxResponseBytes: 1024 * 1024,
    requireCsrf: (_req: Request, _res: Response, next: NextFunction) => next(),
    reportConnectFailure: () => undefined,
    isOwnerPrivateConversation: async () => true,
    protectConversation: async () => true,
    issueSignInTicket: async () => ({ ticket: 'unused' }),
    redeemSignInTicket: async () => null,
    signInBridgeKey: Buffer.alloc(32, 9),
    sourceReferenceKey: Buffer.alloc(32, 10),
  } as unknown as Parameters<typeof createLeafPrivateEmailRuntime>[0]);
  const request = {
    user: {
      _id: { toString: () => owner.userId },
      provider: 'leaf',
      tenantId: owner.tenantId,
      idOnTheSource: owner.leafUserId,
    },
    cookies: { [LEAF_SESSION_COOKIE]: owner.sessionId },
  } as unknown as Request & { privateEmailContentRead?: boolean };
  return {
    runtime,
    request,
    createConversation,
    authorizeResponse,
    resolveAdmissionScope,
    authorizeAdmission,
  };
}

it('forwards only an explicitly supplied draft read authority router', () => {
  const bridge = {
    bridgeKey: Buffer.alloc(32, 8),
    maxBodyBytes: 16384,
    consume: async () => false,
  };
  expect(makeRuntime().runtime.draftReadRedeemRouter).toBeUndefined();
  expect(makeRuntime(true, undefined, bridge).runtime.draftReadRedeemRouter).toBeDefined();
});

const input = {
  projectId: '64b000000000000000000001',
  conversationId: '64b000000000000000000002',
  clientRequestId: 'request-1',
  claimToken: 'claim-1',
  initialAgentId: 'agent_assistant1',
  assistant: { id: 'agent_assistant1', provider: 'openAI', model: 'gpt-6-luna' },
  endpoint: 'agents',
  interfaceConfig: {},
  ownsClaim: async () => true,
};

it('creates a private first-turn shell only after request and Group authorization', async () => {
  const { runtime, request, createConversation, authorizeResponse, authorizeAdmission } =
    makeRuntime();
  expect(getLeafRequestSessionId(request)).toBe(owner.sessionId);
  await expect(runtime.admitFirstTurn(request, input)).resolves.toEqual({ ok: true });
  expect(authorizeResponse).toHaveBeenCalledTimes(3);
  expect(authorizeAdmission).toHaveBeenCalledWith(
    request,
    expect.objectContaining({ userId: owner.userId, tenantId: owner.tenantId, surface: 'ai' }),
    '772',
    input.conversationId,
  );
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: owner.tenantId,
      userId: owner.userId,
      projectId: input.projectId,
      conversationId: input.conversationId,
      endpoint: 'agents',
      initialAgentId: input.initialAgentId,
      admissionId: expect.stringMatching(/^[a-f0-9]{64}$/),
    }),
  );
  expect(request.privateEmailContentRead).toBe(true);
});

it('fails closed without creating a shell when the selected Group is not authorized', async () => {
  const { runtime, request, createConversation } = makeRuntime(false);
  await expect(runtime.admitFirstTurn(request, input)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_ACCESS_DENIED',
  });
  expect(createConversation).not.toHaveBeenCalled();
  expect(request.privateEmailContentRead).not.toBe(true);
});

it('returns an uncertain result when shell persistence has an unknown outcome', async () => {
  const { runtime, request } = makeRuntime(true, new Error('database connection lost'));
  await expect(runtime.admitFirstTurn(request, input)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_PRIVATE_CONVERSATION_UNCERTAIN',
  });
  expect(request.privateEmailContentRead).not.toBe(true);
});

it('returns an uncertain result when admission scope lookup fails', async () => {
  const { runtime, request, resolveAdmissionScope, createConversation } = makeRuntime();
  resolveAdmissionScope.mockRejectedValue(new Error('group service unavailable'));
  await expect(runtime.admitFirstTurn(request, input)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_PRIVATE_CONVERSATION_UNCERTAIN',
  });
  expect(createConversation).not.toHaveBeenCalled();
  expect(request.privateEmailContentRead).not.toBe(true);
});

const defaultAssistant = {
  ...input,
  endpoint: 'openAI',
  initialAgentId: null,
  spec: 'leaf-assistant',
  modelSpecs: {
    enforce: true,
    prioritize: true,
    list: [
      {
        name: 'leaf-assistant',
        label: 'LEAF Assistant',
        preset: { endpoint: 'openAI', model: 'gpt-6-luna' },
      },
    ],
  },
  assistant: {
    id: encodeEphemeralAgentId({
      endpoint: 'openAI',
      model: 'gpt-6-luna',
      sender: 'LEAF Assistant',
    }),
    provider: 'openAI',
    model: 'gpt-6-luna',
  },
};

it('admits the enforced default native assistant before marking the first turn private', async () => {
  const { runtime, request, createConversation } = makeRuntime();
  expect(request.privateEmailContentRead).not.toBe(true);
  await expect(runtime.admitFirstTurn(request, defaultAssistant)).resolves.toEqual({ ok: true });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ endpoint: 'openAI', initialAgentId: null }),
  );
  expect(request.privateEmailContentRead).toBe(true);
});

it.each([
  { assistant: undefined },
  { modelSpecs: undefined },
  { spec: 'other' },
  { endpoint: 'anthropic' },
  { initialAgentId: 'agent_client' },
  { modelSpecs: { ...defaultAssistant.modelSpecs, enforce: false } },
  { modelSpecs: { enforce: true, prioritize: true, list: [] } },
  {
    modelSpecs: {
      enforce: true,
      prioritize: true,
      list: [
        {
          ...defaultAssistant.modelSpecs.list[0],
          preset: { endpoint: 'openAI', model: 'gpt-6-luna', agent_id: 'agent_saved' },
        },
      ],
    },
  },
  { assistant: { ...defaultAssistant.assistant, provider: 'anthropic' } },
  { assistant: { ...defaultAssistant.assistant, model: 'other' } },
  { assistant: { ...defaultAssistant.assistant, id: 'agent_saved' } },
  { assistant: { ...defaultAssistant.assistant, id: 'openAI__other' } },
])(
  'rejects an unverified default assistant without looking up or creating a shell: %j',
  async (override) => {
    const { runtime, request, createConversation, resolveAdmissionScope } = makeRuntime();
    await expect(
      runtime.admitFirstTurn(request, { ...defaultAssistant, ...override }),
    ).resolves.toEqual({ ok: false, code: 'EMAIL_ACCESS_DENIED' });
    expect(createConversation).not.toHaveBeenCalled();
    expect(resolveAdmissionScope).not.toHaveBeenCalled();
    expect(request.privateEmailContentRead).not.toBe(true);
  },
);

it('keeps Group denial and lost claim protection for the default assistant', async () => {
  const denied = makeRuntime(false);
  await expect(denied.runtime.admitFirstTurn(denied.request, defaultAssistant)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_ACCESS_DENIED',
  });
  expect(denied.createConversation).not.toHaveBeenCalled();
  const lost = makeRuntime();
  await expect(
    lost.runtime.admitFirstTurn(lost.request, {
      ...defaultAssistant,
      ownsClaim: async () => false,
    }),
  ).resolves.toEqual({ ok: false, code: 'EMAIL_GENERATION_CLAIM_LOST' });
  expect(lost.createConversation).not.toHaveBeenCalled();
  expect(lost.request.privateEmailContentRead).not.toBe(true);
});

it.each([
  { assistant: undefined },
  { initialAgentId: null },
  { assistant: { id: 'agent_other', provider: 'openAI', model: 'gpt-6-luna' } },
  { assistant: { id: 'agent_assistant1', provider: 'openAI' } },
])(
  'rejects a persisted-agent route without matching server-loaded identity: %j',
  async (override) => {
    const { runtime, request, createConversation } = makeRuntime();
    await expect(runtime.admitFirstTurn(request, { ...input, ...override })).resolves.toEqual({
      ok: false,
      code: 'EMAIL_ACCESS_DENIED',
    });
    expect(createConversation).not.toHaveBeenCalled();
    expect(request.privateEmailContentRead).not.toBe(true);
  },
);

it.each(['other-user', 'other-tenant', 'missing-mailbox', 'mailbox-changed', 'group-changed'])(
  'rejects native first-turn scope %s before creating a shell',
  async (mismatch) => {
    const { runtime, request, createConversation, resolveAdmissionScope } = makeRuntime();
    if (mismatch === 'other-user')
      request.user = { ...request.user, _id: 'other-user' } as typeof request.user;
    if (mismatch === 'other-tenant')
      request.user = { ...request.user, tenantId: 'other-tenant' } as typeof request.user;
    if (mismatch === 'missing-mailbox') resolveAdmissionScope.mockResolvedValue(null);
    if (mismatch === 'mailbox-changed')
      resolveAdmissionScope
        .mockResolvedValueOnce({ groupId: '772', mailboxId: 'b'.repeat(24) })
        .mockResolvedValue({ groupId: '772', mailboxId: 'c'.repeat(24) });
    if (mismatch === 'group-changed')
      resolveAdmissionScope
        .mockResolvedValueOnce({ groupId: '772', mailboxId: 'b'.repeat(24) })
        .mockResolvedValue({ groupId: '773', mailboxId: 'b'.repeat(24) });
    expect((await runtime.admitFirstTurn(request, defaultAssistant)).ok).toBe(false);
    expect(createConversation).not.toHaveBeenCalled();
    expect(request.privateEmailContentRead).not.toBe(true);
  },
);

it('creates a private native first-turn shell without a chat folder while retaining Group and mailbox authorization', async () => {
  const { runtime, request, createConversation, authorizeAdmission } = makeRuntime();
  await expect(
    runtime.admitFirstTurn(request, { ...defaultAssistant, projectId: null }),
  ).resolves.toEqual({ ok: true });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: null, userId: owner.userId, tenantId: owner.tenantId }),
  );
  expect(authorizeAdmission).toHaveBeenCalledWith(
    request,
    expect.objectContaining({ userId: owner.userId }),
    '772',
    input.conversationId,
  );
  expect(request.privateEmailContentRead).toBe(true);
});
