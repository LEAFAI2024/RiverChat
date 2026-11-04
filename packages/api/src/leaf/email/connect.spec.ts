import { createPrivateEmailCredentialVault } from './credential';
import { openPrivateEmailBundle } from './credentialBundle';
import { createPrivateMailboxConnector } from './connect';

const actor = {
  tenantId: 'tenant-a',
  userId: 'owner-a',
  sessionId: 'session-a',
  surface: 'human' as const,
  projectId: null,
};
const id = '0123456789abcdef01234567';
const input = { emailAddress: 'OWNER@example.test', password: 'synthetic-password' };
const providerIdentity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};

function setup() {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const deps = {
    vault,
    maxPasswordBytes: 4096,
    isSessionValid: jest.fn().mockResolvedValue(true),
    canConnect: jest.fn().mockResolvedValue(true),
    verifyCredentials: jest.fn().mockResolvedValue({ ok: true, identity: providerIdentity }),
    newMailboxId: jest.fn().mockReturnValue(id),
    createMailbox: jest.fn().mockResolvedValue({ id }),
  };
  return { deps, connect: createPrivateMailboxConnector(deps) };
}

it('verifies the mailbox before persisting an owner-bound encrypted credential', async () => {
  const { deps, connect } = setup();
  await expect(connect(actor, input)).resolves.toEqual({ id });
  expect(deps.verifyCredentials).toHaveBeenCalledWith(
    'owner@example.test',
    input.password,
    undefined,
  );
  const [owner, stored] = deps.createMailbox.mock.calls[0];
  expect(owner).toEqual({ tenantId: actor.tenantId, userId: actor.userId });
  expect(JSON.stringify(stored)).not.toContain(input.password);
  expect(
    openPrivateEmailBundle(deps.vault, { ...owner, mailboxId: id }, stored.sealedCredential),
  ).toEqual({
    emailAddress: 'owner@example.test',
    password: input.password,
    identity: providerIdentity,
  });
  expect(() =>
    deps.vault.open({ ...owner, userId: 'other', mailboxId: id }, stored.sealedCredential),
  ).toThrow('EMAIL_CREDENTIAL_INVALID');
  expect(deps.isSessionValid).toHaveBeenCalledTimes(2);
});

it('supports a different provider login name when explicitly supplied', async () => {
  const { deps, connect } = setup();
  const identity = { ...providerIdentity, username: 'owner-alias' };
  deps.verifyCredentials.mockResolvedValue({ ok: true, identity });

  await expect(connect(actor, { ...input, authUsername: 'owner-alias' })).resolves.toEqual({ id });

  expect(deps.verifyCredentials).toHaveBeenCalledWith(
    'owner@example.test',
    input.password,
    'owner-alias',
  );
  const stored = deps.createMailbox.mock.calls[0][1];
  expect(
    openPrivateEmailBundle(deps.vault, { ...actor, mailboxId: id }, stored.sealedCredential)
      .identity,
  ).toEqual(identity);
});

it('does not save when the provider rejects the credentials', async () => {
  const { deps, connect } = setup();
  deps.verifyCredentials.mockResolvedValue({ ok: false, code: 'EMAIL_CREDENTIAL_REJECTED' });
  await expect(connect(actor, input)).rejects.toThrow('EMAIL_CONNECT_VERIFICATION_FAILED');
  expect(deps.createMailbox).not.toHaveBeenCalled();
});

it('blocks AI and unauthorized users before attempting provider login', async () => {
  const { deps, connect } = setup();
  await expect(connect({ ...actor, surface: 'ai' }, input)).rejects.toThrow('EMAIL_ACCESS_DENIED');
  deps.canConnect.mockResolvedValue(false);
  await expect(connect(actor, input)).rejects.toThrow('EMAIL_ACCESS_DENIED');
  expect(deps.verifyCredentials).not.toHaveBeenCalled();
  expect(deps.createMailbox).not.toHaveBeenCalled();
});

it('rechecks authorization after verification and refuses to persist if access changed', async () => {
  const { deps, connect } = setup();
  deps.isSessionValid.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(connect(actor, input)).rejects.toThrow('EMAIL_ACCESS_DENIED');
  expect(deps.verifyCredentials).toHaveBeenCalledTimes(1);
  expect(deps.createMailbox).not.toHaveBeenCalled();
});

it('rejects unknown input and an invalid generated mailbox ID', async () => {
  const { deps, connect } = setup();
  await expect(connect(actor, { ...input, ownerId: 'other' })).rejects.toThrow(
    'EMAIL_CONNECT_REQUEST_INVALID',
  );
  expect(deps.verifyCredentials).not.toHaveBeenCalled();
  deps.newMailboxId.mockReturnValue('invalid');
  await expect(connect(actor, input)).rejects.toThrow('EMAIL_CONNECT_CONFIGURATION_INVALID');
  expect(deps.createMailbox).not.toHaveBeenCalled();
});

it('enforces the configured credential byte limit before contacting the provider', async () => {
  const { deps } = setup();
  const connect = createPrivateMailboxConnector({ ...deps, maxPasswordBytes: 3 });
  await expect(connect(actor, { ...input, password: '密碼' })).rejects.toThrow(
    'EMAIL_CONNECT_REQUEST_INVALID',
  );
  expect(deps.verifyCredentials).not.toHaveBeenCalled();
});
