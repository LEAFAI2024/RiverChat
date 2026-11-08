import { createHmac, hkdfSync } from 'node:crypto';
import { tenantStorage } from '@librechat/data-schemas';
import type { PrivateEmailHostDependencies } from './hostOptions';
import type { PrivateEmailActor } from './private';
import {
  createPrivateEmailHostOptions,
  createPrivateEmailOwnerRunner,
  createRoundcubeDeadlineFetch,
} from './hostOptions';
import { createPrivateEmailCredentialVault } from './credential';
import { sealPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailReader } from './private';

const owner = { tenantId: 'tenant', userId: 'owner' };
const mailboxId = '0123456789abcdef01234567';
const credentialKey = Buffer.alloc(32, 7).toString('base64url');
const signInBridgeKey = Buffer.alloc(32, 8).toString('base64url');

it('keeps the verified native absent scope while selecting the Email identity tenant', async () => {
  await tenantStorage.run(
    { userId: owner.userId, nativeDataScope: { kind: 'absent' } },
    async () => {
      const run = createPrivateEmailOwnerRunner(tenantStorage);
      await run(owner, async () => {
        expect(tenantStorage.getStore()).toMatchObject({
          ...owner,
          nativeDataScope: { kind: 'absent' },
        });
      });
      expect(tenantStorage.getStore()?.tenantId).toBeUndefined();
    },
  );
});

it.each([undefined, 'tenant', 'other-tenant'])(
  'requires repository owner-scope evidence for a tenantless conversation: %s',
  async (ownerScopeTenantId) => {
    const { dependencies } = setup({
      getConversation: async () => ({
        conversationId: 'conversation',
        user: owner.userId,
        ownerScopeTenantId,
        chatProjectId: null,
        workspaceRole: null,
      }),
      hasConversationShare: async () => false,
    });
    const host = createPrivateEmailHostOptions(dependencies)!;
    expect(
      await host.isOwnerEmailConversation?.({
        ...owner,
        projectId: null,
        conversationId: 'conversation',
      }),
    ).toBe(ownerScopeTenantId === owner.tenantId);
  },
);

it('preserves caller cancellation while applying the Roundcube deadline', async () => {
  const controller = new AbortController();
  const fetch = jest.fn(async (_url: URL, init: RequestInit) => {
    expect(init.signal?.aborted).toBe(false);
    controller.abort();
    expect(init.signal?.aborted).toBe(true);
    throw new DOMException('Aborted', 'AbortError');
  });
  const guarded = createRoundcubeDeadlineFetch(fetch, 20_000);
  await expect(
    guarded(new URL('https://roundcube.example.test/'), { signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('aborts at the deadline when the caller provides no signal', async () => {
  const fetch = jest.fn(
    (_url: URL, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  );
  const guarded = createRoundcubeDeadlineFetch(fetch, 10);
  await expect(guarded(new URL('https://roundcube.example.test/'), {})).rejects.toMatchObject({
    name: 'TimeoutError',
  });
});

function readinessResponse(url: URL): Response {
  const challenge = url.searchParams.get('challenge') ?? '';
  const hmacKey = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(signInBridgeKey, 'base64url'),
      '',
      'leaf-email-roundcube-bridge-v1/hmac',
      32,
    ),
  );
  const signature = createHmac('sha256', hmacKey)
    .update(`GET\nriverchat_signin_status\n${challenge}\nready`)
    .digest('hex');
  return new Response(JSON.stringify({ ready: true, version: 1, challenge, signature }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setup(overrides: Partial<PrivateEmailHostDependencies> = {}) {
  const ownerRuns: Array<{ tenantId: string; userId: string }> = [];
  const runAsOwner: PrivateEmailHostDependencies['runAsOwner'] = async (identity, operation) => {
    ownerRuns.push(identity);
    return operation();
  };
  let listedMailboxes: Awaited<
    ReturnType<PrivateEmailHostDependencies['privateMailboxes']['list']>
  > = [];
  const privateMailboxes: PrivateEmailHostDependencies['privateMailboxes'] = {
    create: async () => {
      throw new Error('NOT_USED');
    },
    find: async () => null,
    list: async () => listedMailboxes,
    readCredential: async () => null,
    issueSignInTicket: async () => false,
    consumeSignInTicket: async () => null,
  };
  const dependencies = {
    roundcubeUrl: 'https://mail.example.test/',
    credentialKey,
    signInBridgeKey,
    fetch: jest.fn((url: URL) => Promise.resolve(readinessResponse(url))),
    runAsOwner,
    privateMailboxes,
    newMailboxId: () => mailboxId,
    requireCsrf: jest.fn(),
    reportConnectFailure: jest.fn(),
    ...overrides,
  };
  return {
    dependencies,
    ownerRuns,
    privateMailboxes,
    setListedMailboxes: (mailboxes: typeof listedMailboxes) => {
      listedMailboxes = mailboxes;
    },
  };
}

it('disables mailbox integration only when both server settings are absent', () => {
  expect(
    createPrivateEmailHostOptions({
      roundcubeUrl: undefined,
      credentialKey: undefined,
      signInBridgeKey: undefined,
      runAsOwner: async (_owner, operation) => operation(),
      privateMailboxes: setup().privateMailboxes,
      newMailboxId: () => mailboxId,
      requireCsrf: jest.fn(),
      reportConnectFailure: jest.fn(),
    }),
  ).toBeUndefined();
});

it('runs the trusted private shell creator as its exact owner and preserves failures', async () => {
  const createConversation = jest.fn().mockResolvedValue({ ok: true as const, shellId: 'shell' });
  const f = setup({ createConversation });
  const options = createPrivateEmailHostOptions(f.dependencies);
  const scope = {
    ...owner,
    projectId: 'project',
    conversationId: 'conversation',
    endpoint: 'agents',
    interfaceConfig: {},
    initialAgentId: null,
    admissionId: 'a'.repeat(64),
  };
  await expect(options?.createConversation?.(scope)).resolves.toEqual({
    ok: true,
    shellId: 'shell',
  });
  expect(createConversation).toHaveBeenCalledWith(scope);
  expect(f.ownerRuns[f.ownerRuns.length - 1]).toEqual(owner);
  createConversation.mockRejectedValueOnce(new Error('synthetic database outage'));
  await expect(options?.createConversation?.(scope)).rejects.toThrow('synthetic database outage');
  expect(createPrivateEmailHostOptions(setup().dependencies)?.createConversation).toBeUndefined();
});

it('fails fast when only one required deployment setting exists', () => {
  const { dependencies } = setup({ credentialKey: undefined });
  expect(() => createPrivateEmailHostOptions(dependencies)).toThrow(
    'LEAF_EMAIL_CONFIGURATION_INCOMPLETE',
  );
});

it('requires an independent 32-byte Roundcube bridge key', () => {
  const { dependencies } = setup({ signInBridgeKey: undefined });
  expect(() => createPrivateEmailHostOptions(dependencies)).toThrow(
    'LEAF_EMAIL_CONFIGURATION_INCOMPLETE',
  );
  expect(() =>
    createPrivateEmailHostOptions({ ...dependencies, signInBridgeKey: 'invalid' }),
  ).toThrow('LEAF_EMAIL_SIGN_IN_BRIDGE_KEY_INVALID');
});

it('exposes the draft callback only when a server-owned grant consumer is supplied', async () => {
  const { dependencies } = setup();
  expect(createPrivateEmailHostOptions(dependencies)?.draftBridge).toBeUndefined();
  const consumeHashes = jest.fn().mockResolvedValue(false);
  const configured = createPrivateEmailHostOptions({
    ...dependencies,
    draftGrant: { consumeHashes },
  });
  expect(configured?.draftBridge?.bridgeKey).toEqual(Buffer.from(signInBridgeKey, 'base64url'));
  await expect(
    configured?.draftBridge?.consume('synthetic-grant', {
      mimeHash: 'a'.repeat(64),
      sessionHash: 'b'.repeat(64),
      operation: 'create',
    }),
  ).resolves.toBe(false);
  expect(consumeHashes).toHaveBeenCalledTimes(1);
});

it('exposes a send host only when explicitly supplied by the trusted runtime', () => {
  const { dependencies } = setup();
  expect(createPrivateEmailHostOptions(dependencies)?.sendRequest).toBeUndefined();
  const sendRequest = jest.fn();
  expect(createPrivateEmailHostOptions({ ...dependencies, sendRequest })?.sendRequest).toBe(
    sendRequest,
  );
});

it('wires the send redemption callback without converting a rejected consume to success', async () => {
  const { dependencies } = setup();
  expect(createPrivateEmailHostOptions(dependencies)?.sendBridge).toBeUndefined();
  const consumeHashes = jest.fn().mockResolvedValue(false);
  const configured = createPrivateEmailHostOptions({
    ...dependencies,
    sendGrant: { consumeHashes },
  });
  expect(configured?.sendBridge?.bridgeKey).toEqual(Buffer.from(signInBridgeKey, 'base64url'));
  await expect(
    configured?.sendBridge?.consume('synthetic-grant', {
      mimeHash: 'a'.repeat(64),
      sessionHash: 'b'.repeat(64),
      envelopeHash: 'c'.repeat(64),
      operationId: '11111111-1111-4111-8111-111111111111',
    }),
  ).resolves.toBe(false);
  expect(consumeHashes).toHaveBeenCalledTimes(1);
});

it('keeps AI reads disabled until a verified private-context contract exists', async () => {
  const { dependencies } = setup();
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const human: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'human',
    projectId: null,
  };
  const ai: PrivateEmailActor = {
    ...human,
    surface: 'ai',
    projectId: 'project',
    conversationId: 'conversation',
  };

  await expect(runtime.canConnect(human)).resolves.toBe(true);
  await expect(runtime.canConnect(ai)).resolves.toBe(false);
  await expect(runtime.canReadEmail(human)).resolves.toBe(true);
  await expect(runtime.canReadEmail(ai)).resolves.toBe(false);
  await expect(runtime.isProjectAllowed(ai)).resolves.toBe(false);
  await expect(runtime.isPrivateContext(ai)).resolves.toBe(false);
});

it('uses current trusted Email and Project checks for each AI request', async () => {
  const canReadAiEmail = jest.fn().mockResolvedValue(true);
  const isAiProjectAllowed = jest.fn().mockResolvedValue(true);
  const { dependencies } = setup({ canReadAiEmail, isAiProjectAllowed });
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const actor: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'ai',
    projectId: 'project',
    conversationId: 'conversation',
  };
  await expect(runtime.canReadEmail(actor)).resolves.toBe(true);
  await expect(runtime.isProjectAllowed(actor)).resolves.toBe(true);
  expect(canReadAiEmail).toHaveBeenCalledWith(actor);
  expect(isAiProjectAllowed).toHaveBeenCalledWith(actor);
  canReadAiEmail.mockResolvedValue(false);
  isAiProjectAllowed.mockResolvedValue(false);
  await expect(runtime.canReadEmail(actor)).resolves.toBe(false);
  await expect(runtime.isProjectAllowed(actor)).resolves.toBe(false);
});

it.each(['email', 'project'] as const)(
  'withholds an AI read if trusted %s access is revoked while mail is loading',
  async (revoked) => {
    const canReadAiEmail = jest.fn().mockResolvedValue(true);
    const isAiProjectAllowed = jest.fn().mockResolvedValue(true);
    const { dependencies } = setup({ canReadAiEmail, isAiProjectAllowed });
    const host = createPrivateEmailHostOptions(dependencies)!;
    const actor: PrivateEmailActor = {
      ...owner,
      sessionId: 'session',
      surface: 'ai',
      projectId: 'project',
      conversationId: 'conversation',
    };
    const read = createPrivateEmailReader({
      isSessionValid: async () => true,
      canReadEmail: host.canReadEmail,
      isProjectAllowed: host.isProjectAllowed,
      isPrivateContext: async () => true,
      findMailbox: async () => ({
        id: mailboxId,
        tenantId: owner.tenantId,
        ownerUserId: owner.userId,
        active: true,
        revision: 1,
      }),
      readMailbox: async () => {
        if (revoked === 'email') canReadAiEmail.mockResolvedValue(false);
        else isAiProjectAllowed.mockResolvedValue(false);
        return 'private mail';
      },
    });
    await expect(read(actor, mailboxId, {})).resolves.toEqual({
      ok: false,
      error: { code: 'EMAIL_ACCESS_DENIED' },
    });
    expect(isAiProjectAllowed).toHaveBeenCalledTimes(2);
    expect(canReadAiEmail).toHaveBeenCalledTimes(2);
  },
);

it('allows AI reads only in the exact owner private conversation', async () => {
  const { dependencies } = setup({
    getConversation: jest.fn().mockResolvedValue({
      conversationId: 'conversation',
      user: owner.userId,
      tenantId: owner.tenantId,
      chatProjectId: 'project',
      privateEmailProtected: true,
      workspaceRole: null,
      isTemporary: false,
      expiredAt: null,
      subagentThread: null,
    }),
    hasConversationShare: jest.fn().mockResolvedValue(false),
  });
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const actor: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'ai',
    projectId: 'project',
    conversationId: 'conversation',
  };

  await expect(runtime.isPrivateContext(actor)).resolves.toBe(true);
});

it('discovers Email in the existing owner chat and protects it before any private read', async () => {
  const conversation = {
    conversationId: 'conversation',
    user: owner.userId,
    tenantId: owner.tenantId,
    chatProjectId: null,
    privateEmailProtected: false,
    workspaceRole: null,
    isTemporary: false,
    expiredAt: null,
    subagentThread: null,
  };
  const protect = jest.fn(async () => {
    conversation.privateEmailProtected = true;
    return true;
  });
  const { dependencies } = setup({
    getConversation: async () => conversation,
    hasConversationShare: async () => false,
    protectPrivateEmailConversation: protect,
  });
  const host = createPrivateEmailHostOptions(dependencies)!;
  const scope = { ...owner, projectId: null, conversationId: 'conversation' };
  await expect(host.isOwnerEmailConversation?.(scope)).resolves.toBe(true);
  await expect(host.isOwnerPrivateConversation?.(scope)).resolves.toBe(false);
  expect(protect).not.toHaveBeenCalled();
  await expect(host.protectConversation?.(scope)).resolves.toBe(true);
  await expect(host.isOwnerPrivateConversation?.(scope)).resolves.toBe(true);
  expect(protect).toHaveBeenCalledWith(scope);
});

it('requires a durable protection provider and rechecks privacy after protecting', async () => {
  const getConversation = jest.fn().mockResolvedValue({
    conversationId: 'conversation',
    user: owner.userId,
    tenantId: owner.tenantId,
    chatProjectId: 'project',
    privateEmailProtected: true,
    workspaceRole: null,
    isTemporary: false,
    expiredAt: null,
    subagentThread: null,
  });
  const hasConversationShare = jest.fn().mockResolvedValue(false);
  const scope = { ...owner, projectId: 'project', conversationId: 'conversation' };
  const withoutProvider = setup({ getConversation, hasConversationShare });
  expect(
    createPrivateEmailHostOptions(withoutProvider.dependencies)?.protectConversation,
  ).toBeUndefined();

  const protect = jest.fn().mockResolvedValue(true);
  const { dependencies, ownerRuns } = setup({
    getConversation,
    hasConversationShare,
    protectPrivateEmailConversation: protect,
  });
  const host = createPrivateEmailHostOptions(dependencies)!;
  await expect(host.protectConversation?.(scope)).resolves.toBe(true);
  expect(protect).toHaveBeenCalledWith(scope);
  expect(hasConversationShare).toHaveBeenCalledWith(owner.userId, 'conversation');
  expect(ownerRuns).toEqual([owner, owner, owner]);
  getConversation.mockResolvedValueOnce({
    conversationId: 'conversation',
    user: owner.userId,
    tenantId: owner.tenantId,
    chatProjectId: 'project',
  });
  protect.mockClear();
  await expect(host.protectConversation?.(scope)).resolves.toBe(false);
  expect(protect).not.toHaveBeenCalled();
  protect.mockImplementationOnce(async () => {
    hasConversationShare.mockResolvedValue(true);
    return true;
  });
  await expect(host.protectConversation?.(scope)).resolves.toBe(false);
  protect.mockClear();
  await expect(host.protectConversation?.(scope)).resolves.toBe(false);
  expect(protect).not.toHaveBeenCalled();
  hasConversationShare.mockResolvedValue(false);
  protect.mockRejectedValueOnce(new Error('store unavailable'));
  await expect(host.protectConversation?.(scope)).rejects.toThrow('store unavailable');
  getConversation.mockRejectedValueOnce(new Error('store unavailable'));
  await expect(host.protectConversation?.(scope)).rejects.toThrow('store unavailable');
  expect(protect).toHaveBeenCalledTimes(1);
});

it('withholds the email if a private conversation becomes shared while reading', async () => {
  const hasConversationShare = jest.fn().mockResolvedValue(false);
  const { dependencies } = setup({
    canReadAiEmail: async () => true,
    isAiProjectAllowed: async () => true,
    getConversation: jest.fn().mockResolvedValue({
      conversationId: 'conversation',
      user: owner.userId,
      tenantId: owner.tenantId,
      chatProjectId: 'project',
      privateEmailProtected: true,
      workspaceRole: null,
      isTemporary: false,
      expiredAt: null,
      subagentThread: null,
    }),
    hasConversationShare,
  });
  const host = createPrivateEmailHostOptions(dependencies)!;
  const actor: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'ai',
    projectId: 'project',
    conversationId: 'conversation',
  };
  const read = createPrivateEmailReader({
    isSessionValid: async () => true,
    canReadEmail: host.canReadEmail,
    isProjectAllowed: host.isProjectAllowed,
    isPrivateContext: host.isPrivateContext,
    findMailbox: async () => ({
      id: mailboxId,
      tenantId: owner.tenantId,
      ownerUserId: owner.userId,
      active: true,
      revision: 1,
    }),
    readMailbox: async () => {
      hasConversationShare.mockResolvedValue(true);
      return 'private mail';
    },
  });
  await expect(read(actor, mailboxId, {})).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_ACCESS_DENIED' },
  });
  expect(hasConversationShare).toHaveBeenCalledTimes(2);
});

it.each([
  ['different owner', { user: 'other' }, []],
  ['different tenant', { tenantId: 'other-tenant' }, []],
  ['different project', { chatProjectId: 'other-project' }, []],
  ['ordinary conversation', { privateEmailProtected: false }, []],
  ['missing private marker', { privateEmailProtected: undefined }, []],
  ['master conversation', { workspaceRole: 'master' }, []],
  ['missing workspace classification', { workspaceRole: undefined }, []],
  ['temporary conversation', { isTemporary: true }, []],
  ['expired conversation', { expiredAt: new Date(0) }, []],
  ['subagent conversation', { subagentThread: { parentConversationId: 'parent' } }, []],
  ['active shared link', {}, ['conversation']],
])('denies AI reads for %s', async (_description, conversationOverrides, sharedIds) => {
  const { dependencies } = setup({
    getConversation: jest.fn().mockResolvedValue({
      conversationId: 'conversation',
      user: owner.userId,
      tenantId: owner.tenantId,
      chatProjectId: 'project',
      privateEmailProtected: true,
      workspaceRole: null,
      isTemporary: false,
      expiredAt: null,
      subagentThread: null,
      ...conversationOverrides,
    }),
    hasConversationShare: jest.fn().mockResolvedValue(sharedIds.length > 0),
  });
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const actor: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'ai',
    projectId: 'project',
    conversationId: 'conversation',
  };

  await expect(runtime.isPrivateContext(actor)).resolves.toBe(false);
});

it.each([
  ['missing share status', async () => null],
  ['conversation lookup failure', async () => Promise.reject(new Error('database failure'))],
  ['share lookup failure', async () => Promise.reject(new Error('database failure'))],
])('fails closed for %s', async (_description, failingLookup) => {
  const getConversation = jest.fn().mockResolvedValue({
    conversationId: 'conversation',
    user: owner.userId,
    tenantId: owner.tenantId,
    chatProjectId: 'project',
    privateEmailProtected: true,
    workspaceRole: null,
    isTemporary: false,
    expiredAt: null,
    subagentThread: null,
  });
  const hasConversationShare = jest.fn().mockResolvedValue(false);
  if (_description === 'missing share status')
    hasConversationShare.mockImplementation(failingLookup);
  if (_description === 'conversation lookup failure')
    getConversation.mockImplementation(failingLookup);
  if (_description === 'share lookup failure')
    hasConversationShare.mockImplementation(failingLookup);
  const { dependencies } = setup({ getConversation, hasConversationShare });
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const actor: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'ai',
    projectId: 'project',
    conversationId: 'conversation',
  };

  if (_description === 'missing share status') {
    await expect(runtime.isPrivateContext(actor)).resolves.toBe(false);
  } else {
    await expect(runtime.isPrivateContext(actor)).rejects.toThrow('database failure');
  }
});

it('runs mailbox reads in verified owner context and selects the mailbox from a request header', async () => {
  const { dependencies, ownerRuns, setListedMailboxes } = setup();
  setListedMailboxes([
    {
      id: mailboxId,
      tenantId: owner.tenantId,
      ownerUserId: owner.userId,
      emailAddress: 'owner@example.test',
      authMode: 'password',
      active: true,
      revision: 1,
    },
  ]);
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  await expect(runtime.listMailboxes(owner)).resolves.toHaveLength(1);
  expect(ownerRuns).toEqual([owner]);

  const request = { get: jest.fn().mockReturnValue(mailboxId) };
  await expect(
    runtime.selectMailbox(request as unknown as Parameters<typeof runtime.selectMailbox>[0]),
  ).resolves.toBe(mailboxId);
  expect(request.get).toHaveBeenCalledWith('X-Leaf-Private-Mailbox-Id');
});

it('issues a bounded opaque sign-in ticket and redeems only its atomic mailbox credential', async () => {
  const sealedCredential = sealPrivateEmailBundle(
    createPrivateEmailCredentialVault(Buffer.alloc(32, 7)),
    { ...owner, mailboxId },
    'owner@example.test',
    'mailbox-secret',
    {
      username: 'imap-owner',
      storageHost: 'imap.example.test',
      storagePort: 993,
      storageSecurity: 'ssl',
    },
  );
  const issueSignInTicket = jest
    .fn<
      ReturnType<PrivateEmailHostDependencies['privateMailboxes']['issueSignInTicket']>,
      Parameters<PrivateEmailHostDependencies['privateMailboxes']['issueSignInTicket']>
    >()
    .mockResolvedValue(true);
  const consumeSignInTicket = jest
    .fn<
      ReturnType<PrivateEmailHostDependencies['privateMailboxes']['consumeSignInTicket']>,
      Parameters<PrivateEmailHostDependencies['privateMailboxes']['consumeSignInTicket']>
    >()
    .mockResolvedValueOnce({
      id: mailboxId,
      tenantId: owner.tenantId,
      ownerUserId: owner.userId,
      emailAddress: 'owner@example.test',
      authMode: 'password',
      active: true,
      revision: 1,
      sealedCredential,
    })
    .mockResolvedValue(null);
  const privateMailboxes: PrivateEmailHostDependencies['privateMailboxes'] = {
    create: async () => ({
      id: mailboxId,
      ...owner,
      ownerUserId: owner.userId,
      emailAddress: 'owner@example.test',
      authMode: 'password',
      active: true,
      revision: 1,
    }),
    find: async () => ({
      id: mailboxId,
      ...owner,
      ownerUserId: owner.userId,
      emailAddress: 'owner@example.test',
      authMode: 'password',
      active: true,
      revision: 1,
    }),
    list: async () => [],
    readCredential: async () => ({
      emailAddress: 'owner@example.test',
      authMode: 'password',
      sealedCredential,
      revision: 1,
    }),
    issueSignInTicket,
    consumeSignInTicket,
  };
  const { dependencies } = setup({ privateMailboxes });
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const actor: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'human',
    projectId: null,
  };

  const issued = await runtime.issueSignInTicket(actor, mailboxId);
  expect(issued.ticket).toMatch(/^[a-f0-9]{24}\.[A-Za-z0-9_-]{43}$/);
  expect(issueSignInTicket).toHaveBeenCalledWith(
    owner,
    mailboxId,
    1,
    expect.stringMatching(/^[a-f0-9]{64}$/),
    expect.any(Date),
  );
  await expect(runtime.redeemSignInTicket(issued.ticket)).resolves.toEqual({
    emailAddress: 'owner@example.test',
    username: 'imap-owner',
    password: 'mailbox-secret',
    storageHost: 'imap.example.test',
    storagePort: 993,
    storageSecurity: 'ssl',
  });
  expect(consumeSignInTicket).toHaveBeenCalledWith(
    mailboxId,
    expect.stringMatching(/^[a-f0-9]{64}$/),
    expect.any(Date),
  );
  await expect(runtime.redeemSignInTicket(issued.ticket)).resolves.toBeNull();
  const scope = 'payload.' + 'a'.repeat(43);
  const scoped = await runtime.issueSignInTicket(actor, mailboxId, scope);
  const bareTicket = scoped.ticket.split('.').slice(0, 2).join('.');
  await runtime.redeemSignInTicket(bareTicket);
  const strippedHash = consumeSignInTicket.mock.lastCall?.[1];
  await runtime.redeemSignInTicket(scoped.ticket);
  expect(consumeSignInTicket.mock.lastCall?.[1]).toBe(issueSignInTicket.mock.lastCall?.[3]);
  expect(consumeSignInTicket.mock.lastCall?.[1]).not.toBe(strippedHash);
});

it('does not issue a ticket until the Roundcube sign-in plugin is ready', async () => {
  const issueSignInTicket = jest.fn().mockResolvedValue(true);
  const sealedCredential = sealPrivateEmailBundle(
    createPrivateEmailCredentialVault(Buffer.alloc(32, 7)),
    { ...owner, mailboxId },
    'owner@example.test',
    'mailbox-secret',
    {
      username: 'imap-owner',
      storageHost: 'imap.example.test',
      storagePort: 993,
      storageSecurity: 'ssl',
    },
  );
  const privateMailboxes: PrivateEmailHostDependencies['privateMailboxes'] = {
    create: async () => {
      throw new Error('NOT_USED');
    },
    find: async () => ({
      id: mailboxId,
      ...owner,
      ownerUserId: owner.userId,
      emailAddress: 'owner@example.test',
      authMode: 'password',
      active: true,
      revision: 1,
    }),
    list: async () => [],
    readCredential: async () => ({
      emailAddress: 'owner@example.test',
      authMode: 'password',
      sealedCredential,
      revision: 1,
    }),
    issueSignInTicket,
    consumeSignInTicket: async () => null,
  };
  const { dependencies } = setup({
    privateMailboxes,
    fetch: jest
      .fn()
      .mockResolvedValue(new Response('<html>Roundcube login</html>', { status: 200 })),
  });
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const actor: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'human',
    projectId: null,
  };

  await expect(runtime.issueSignInTicket(actor, mailboxId)).rejects.toThrow(
    'EMAIL_SIGN_IN_UNAVAILABLE',
  );
  expect(issueSignInTicket).not.toHaveBeenCalled();
});

it('bounds the Roundcube readiness response before parsing it', async () => {
  const { dependencies } = setup({
    fetch: jest.fn().mockResolvedValue(
      new Response('x'.repeat(513), {
        status: 200,
        headers: { 'Content-Length': '513' },
      }),
    ),
  });
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  await expect(runtime.isSignInBridgeReady()).resolves.toBe(false);
});
