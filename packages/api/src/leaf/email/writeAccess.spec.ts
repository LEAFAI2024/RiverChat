import {
  createPrivateEmailSendWriteAuthorization,
  createPrivateEmailWriteAccess,
} from './writeAccess';
import { parsePrivateEmailSendContent } from './sendApproval';

const actor = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  surface: 'ai' as const,
};
function setup() {
  const mailbox = {
    id: 'mailbox',
    tenantId: 'tenant',
    ownerUserId: 'owner',
    emailAddress: 'owner@example.test',
    active: true,
    revision: 1,
  };
  const readPort = {
    canUseContext: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
  };
  const findMailbox = jest.fn().mockResolvedValue(mailbox);
  return {
    mailbox,
    readPort,
    findMailbox,
    check: createPrivateEmailWriteAccess({ readPort, findMailbox }),
  };
}
it('grants the connected owner writes after current private Project authorization', async () => {
  const f = setup();
  await expect(f.check(actor, 'mailbox')).resolves.toMatchObject({
    userId: 'owner',
    mailboxRevision: 1,
  });
  expect(f.readPort.canUseContext).toHaveBeenCalledWith('project', 'conversation');
});
it.each([{ ownerUserId: 'other' }, { tenantId: 'other' }, { active: false }, { revision: 0 }])(
  'rejects mismatched or disconnected mailbox %j',
  async (change) => {
    const f = setup();
    f.findMailbox.mockResolvedValue({ ...f.mailbox, ...change });
    await expect(f.check(actor, 'mailbox')).resolves.toBeNull();
  },
);
it.each([
  [{ ...actor, tenantId: '' }, 'mailbox'],
  [{ ...actor, userId: ' owner' }, 'mailbox'],
  [{ ...actor, projectId: '' }, 'mailbox'],
  [{ ...actor, conversationId: ' ' }, 'mailbox'],
  [actor, ' mailbox'],
])('rejects incomplete or malformed identity scope', async (invalidActor, mailboxId) => {
  const f = setup();
  await expect(f.check(invalidActor, mailboxId)).resolves.toBeNull();
  expect(f.readPort.canUseContext).not.toHaveBeenCalled();
  expect(f.findMailbox).not.toHaveBeenCalled();
});
it('rejects an invalid session before querying private context', async () => {
  const f = setup();
  for (const sessionId of ['', 'not-a-session', 'a'.repeat(63)]) {
    await expect(f.check({ ...actor, sessionId }, 'mailbox')).resolves.toBeNull();
  }
  expect(f.readPort.canUseContext).not.toHaveBeenCalled();
  expect(f.findMailbox).not.toHaveBeenCalled();
});
it('rechecks Project revocation on every write', async () => {
  const f = setup();
  await expect(f.check(actor, 'mailbox')).resolves.not.toBeNull();
  f.readPort.canUseContext.mockResolvedValue(false);
  await expect(f.check(actor, 'mailbox')).resolves.toBeNull();
});
it('rejects a switched session or mailbox', async () => {
  const f = setup();
  f.readPort.resolveContext.mockResolvedValue({
    actor: { ...actor, sessionId: 'b'.repeat(64) },
    mailboxId: 'mailbox',
  });
  await expect(f.check(actor, 'mailbox')).resolves.toBeNull();
});
it('rejects changed Project, conversation, or mailbox bindings', async () => {
  const f = setup();
  f.readPort.resolveContext.mockResolvedValueOnce({
    actor: { ...actor, projectId: 'another-project' },
    mailboxId: 'mailbox',
  });
  await expect(f.check(actor, 'mailbox')).resolves.toBeNull();
  f.readPort.resolveContext.mockResolvedValueOnce({
    actor: { ...actor, conversationId: 'another-conversation' },
    mailboxId: 'mailbox',
  });
  await expect(f.check(actor, 'mailbox')).resolves.toBeNull();
  f.readPort.resolveContext.mockResolvedValueOnce({ actor, mailboxId: 'another-mailbox' });
  await expect(f.check(actor, 'mailbox')).resolves.toBeNull();
});
it.each([
  { tenantId: 'another-tenant' },
  { userId: 'another-user' },
  { surface: 'human' as const },
])('rejects resolved identity mismatch %j', async (change) => {
  const f = setup();
  f.readPort.resolveContext.mockResolvedValue({
    actor: { ...actor, ...change },
    mailboxId: 'mailbox',
  });
  await expect(f.check(actor, 'mailbox')).resolves.toBeNull();
  expect(f.findMailbox).not.toHaveBeenCalled();
});
it('propagates authorization outages rather than granting access', async () => {
  const f = setup();
  f.readPort.canUseContext.mockRejectedValue(new Error('unavailable'));
  await expect(f.check(actor, 'mailbox')).rejects.toThrow('unavailable');
  expect(f.findMailbox).not.toHaveBeenCalled();
});

function sendContent() {
  return parsePrivateEmailSendContent({
    tenantId: 'tenant',
    userId: 'owner',
    projectId: 'project',
    conversationId: 'conversation',
    mailboxId: 'mailbox',
    mailboxRevision: 1,
    envelopeFrom: 'owner@example.test',
    envelopeRecipients: ['recipient@example.test'],
    action: 'send',
    from: 'owner@example.test',
    to: ['recipient@example.test'],
    cc: [],
    bcc: [],
    subject: 'Subject',
    text: 'Body',
    attachments: [],
  });
}

it('authorizes send only when the live mailbox identity and revision match content and envelope', async () => {
  const f = setup();
  const authorizeSend = createPrivateEmailSendWriteAuthorization({
    readPort: f.readPort,
    findMailbox: f.findMailbox,
  });
  await expect(authorizeSend(sendContent(), actor.sessionId)).resolves.toBe(true);
  await expect(
    authorizeSend({ ...sendContent(), mailboxRevision: 2 }, actor.sessionId),
  ).resolves.toBe(false);
  await expect(
    authorizeSend({ ...sendContent(), from: 'attacker@example.test' }, actor.sessionId),
  ).resolves.toBe(false);
  await expect(
    authorizeSend({ ...sendContent(), envelopeFrom: 'attacker@example.test' }, actor.sessionId),
  ).resolves.toBe(false);
});
