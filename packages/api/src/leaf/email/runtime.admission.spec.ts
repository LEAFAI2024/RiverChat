import type { NextFunction, Request, Response } from 'express';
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

function makeRuntime(allowed = true, createFailure?: Error) {
  const createConversation = jest.fn(async () => {
    if (createFailure) throw createFailure;
    return { ok: true as const, shellId: 'shell-1' };
  });
  const authorizeResponse = jest.fn(async () => undefined);
  const resolveAdmissionScope = jest.fn(async () => ({
    groupId: '772',
    mailboxId: 'b'.repeat(24),
  }));
  const authorizeAdmission = jest.fn(async () => allowed);
  const runtime = createLeafPrivateEmailRuntime({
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

const input = {
  projectId: '64b000000000000000000001',
  conversationId: '64b000000000000000000002',
  clientRequestId: 'request-1',
  claimToken: 'claim-1',
  initialAgentId: 'assistant-1',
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
