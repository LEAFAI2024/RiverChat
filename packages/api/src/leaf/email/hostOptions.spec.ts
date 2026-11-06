import type { PrivateEmailHostDependencies } from './hostOptions';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailHostOptions } from './hostOptions';

const owner = { tenantId: 'tenant', userId: 'owner' };
const mailboxId = '0123456789abcdef01234567';
const credentialKey = Buffer.alloc(32, 7).toString('base64url');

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
  };
  const dependencies = {
    roundcubeUrl: 'https://mail.example.test/',
    credentialKey,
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
