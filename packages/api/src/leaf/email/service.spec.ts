import { createPrivateEmailCredentialVault } from './credential';
import { sealPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailService } from './service';

const providerIdentity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};

function setup() {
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
    emailAddress: 'owner@example.test',
    active: true,
    revision: 1,
  };
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const sealedCredential = sealPrivateEmailBundle(
    vault,
    { tenantId: 'tenant', userId: 'owner', mailboxId: 'mailbox' },
    'owner@example.test',
    'test-secret',
    providerIdentity,
  );
  const deps = {
    vault,
    findMailbox: jest.fn().mockResolvedValue(mailbox),
    readCredential: jest.fn().mockResolvedValue({
      emailAddress: 'owner@example.test',
      authMode: 'password' as const,
      sealedCredential,
      revision: 1,
    }),
    isSessionValid: jest.fn().mockResolvedValue(true),
    canReadEmail: jest.fn().mockResolvedValue(true),
    isProjectAllowed: jest.fn().mockResolvedValue(true),
    isPrivateContext: jest.fn().mockResolvedValue(true),
    readProvider: jest.fn().mockResolvedValue({ folders: ['INBOX'] }),
  };
  return { actor, deps, read: createPrivateEmailService(deps) };
}

it('opens only the owner-bound credential and passes it to the provider', async () => {
  const { actor, deps, read } = setup();
  const result = await read(actor, 'mailbox', { operation: 'folders' });
  expect(result.ok).toBe(true);
  expect(deps.readCredential).toHaveBeenCalledWith(
    { tenantId: 'tenant', userId: 'owner' },
    'mailbox',
    1,
  );
  expect(deps.readProvider).toHaveBeenCalledWith(
    {
      emailAddress: 'owner@example.test',
      authMode: 'password',
      secret: 'test-secret',
      identity: providerIdentity,
    },
    { operation: 'folders' },
  );
  expect(JSON.stringify(result)).not.toContain('test-secret');
});

it('keeps a separately registered provider login alias bound to the mailbox address', async () => {
  const { actor, deps, read } = setup();
  const identity = { ...providerIdentity, username: 'owner-alias' };
  const sealedCredential = sealPrivateEmailBundle(
    deps.vault,
    { tenantId: actor.tenantId, userId: actor.userId, mailboxId: 'mailbox' },
    'owner@example.test',
    'test-secret',
    identity,
  );
  deps.readCredential.mockResolvedValue({
    emailAddress: 'owner@example.test',
    authMode: 'password',
    sealedCredential,
    revision: 1,
  });
  expect((await read(actor, 'mailbox', { operation: 'folders' })).ok).toBe(true);
  expect(deps.readProvider).toHaveBeenCalledWith(
    expect.objectContaining({ emailAddress: 'owner@example.test', identity }),
    { operation: 'folders' },
  );
});

it('never opens credentials when the mailbox belongs to another user', async () => {
  const { actor, deps, read } = setup();
  deps.findMailbox.mockResolvedValue({
    id: 'mailbox',
    tenantId: 'tenant',
    ownerUserId: 'other',
    active: true,
    revision: 1,
  });
  expect((await read(actor, 'mailbox', { operation: 'folders' })).ok).toBe(false);
  expect(deps.readCredential).not.toHaveBeenCalled();
  expect(deps.readProvider).not.toHaveBeenCalled();
});

it('rejects credentials sealed for another owner before contacting the provider', async () => {
  const { actor, deps, read } = setup();
  const sealedCredential = deps.vault.seal(
    { tenantId: 'tenant', userId: 'other', mailboxId: 'mailbox' },
    'test-secret',
  );
  deps.readCredential.mockResolvedValue({
    emailAddress: 'owner@example.test',
    authMode: 'password',
    sealedCredential,
    revision: 1,
  });
  await expect(read(actor, 'mailbox', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_CREDENTIAL_INVALID',
  );
  expect(deps.readProvider).not.toHaveBeenCalled();
});

it('does not contact the provider when credential revision changes', async () => {
  const { actor, deps, read } = setup();
  deps.readCredential.mockResolvedValue(null);
  await expect(read(actor, 'mailbox', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_CREDENTIAL_UNAVAILABLE',
  );
  expect(deps.readProvider).not.toHaveBeenCalled();
});

it('does not use a credential if the stored mailbox address differs from its protected binding', async () => {
  const { actor, deps, read } = setup();
  const original = await deps.readCredential();
  deps.readCredential.mockResolvedValue({ ...original, emailAddress: 'different@example.test' });
  await expect(read(actor, 'mailbox', { operation: 'folders' })).rejects.toThrow(
    'EMAIL_CREDENTIAL_BINDING_INVALID',
  );
  expect(deps.readProvider).not.toHaveBeenCalled();
});

it.each([undefined, 'different@example.test'])(
  'does not read when the mailbox address is missing or differs from the credential (%s)',
  async (emailAddress) => {
    const { actor, deps, read } = setup();
    deps.findMailbox.mockResolvedValue({
      id: 'mailbox',
      tenantId: 'tenant',
      ownerUserId: 'owner',
      emailAddress,
      active: true,
      revision: 1,
    });
    await expect(read(actor, 'mailbox', { operation: 'folders' })).rejects.toThrow(
      'EMAIL_CREDENTIAL_BINDING_INVALID',
    );
    expect(deps.readProvider).not.toHaveBeenCalled();
  },
);
