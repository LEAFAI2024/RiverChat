import { createHmac, hkdfSync } from 'node:crypto';
import type { PrivateEmailHostDependencies } from './hostOptions';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailCredentialVault } from './credential';
import { createPrivateEmailHostOptions } from './hostOptions';
import { sealPrivateEmailBundle } from './credentialBundle';

const owner = { tenantId: 'tenant', userId: 'owner' };
const mailboxId = '0123456789abcdef01234567';
const credentialKey = Buffer.alloc(32, 7).toString('base64url');
const signInBridgeKey = Buffer.alloc(32, 8).toString('base64url');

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

it('keeps AI reads disabled until a verified private-context contract exists', async () => {
  const { dependencies } = setup();
  const runtime = createPrivateEmailHostOptions(dependencies)!;
  const human: PrivateEmailActor = {
    ...owner,
    sessionId: 'session',
    surface: 'human',
    projectId: null,
  };
  const ai: PrivateEmailActor = { ...human, surface: 'ai', projectId: 'project' };

  await expect(runtime.canConnect(human)).resolves.toBe(true);
  await expect(runtime.canConnect(ai)).resolves.toBe(false);
  await expect(runtime.canReadEmail(human)).resolves.toBe(true);
  await expect(runtime.canReadEmail(ai)).resolves.toBe(false);
  await expect(runtime.isProjectAllowed(ai)).resolves.toBe(false);
  await expect(runtime.isPrivateContext(ai)).resolves.toBe(false);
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
