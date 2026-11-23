import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailAttachmentService } from './attachment';
import { createPrivateEmailChatResolver } from './chat';

const actor: PrivateEmailActor = {
  userId: 'owner',
  tenantId: 'tenant',
  sessionId: 'session',
  surface: 'ai',
  projectId: null,
  conversationId: 'ordinary-chat',
};
const source = {
  classification: 'private_personal',
  tenantId: actor.tenantId,
  ownerUserId: actor.userId,
  mailboxId: 'mailbox',
  mailboxRevision: 1,
};
const selection = { folder: 'INBOX', uid: '42', uidValidity: '12' };
const value = {
  message: {
    uid: '42',
    subject: 'Synthetic message',
    from: 'sender@example.test',
    to: '',
    cc: '',
    date: '',
    size: 100,
    flags: [],
  },
  body: 'Synthetic private message body',
  bodyTruncated: false,
  bodyUnavailable: false,
  attachments: [],
  attachmentsTruncated: false,
  uidValidity: '12',
};

async function setup() {
  const read = jest.fn().mockResolvedValue({ ok: true, source, value });
  const port: PrivateEmailAssistantPort = {
    read,
    authorizeRead: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
    maxResponseBytes: 1024 * 1024,
  };
  const key = Buffer.alloc(32, 9);
  const issuer = createPrivateEmailAttachmentService({ key, read });
  const issued = await issuer.issue({ ...actor, surface: 'human' }, 'mailbox', selection);
  if (!issued.ok) throw new Error(issued.code);
  read.mockClear();
  const diagnostic = jest.fn();
  return {
    port,
    read,
    handle: issued.handle,
    diagnostic,
    resolve: createPrivateEmailChatResolver({ key, port, diagnostic }),
  };
}

it('resolves an issued reference in the existing ordinary chat after privacy protection', async () => {
  const f = await setup();
  await expect(f.resolve(null, actor.conversationId!, [f.handle])).resolves.toMatchObject({
    ok: true,
    attachments: [{ content: { body: value.body } }],
  });
  expect(f.port.protectConversation).toHaveBeenCalledWith(null, actor.conversationId);
  expect(jest.mocked(f.port.protectConversation).mock.invocationCallOrder[0]).toBeLessThan(
    f.read.mock.invocationCallOrder[0],
  );
});

it.each(['userId', 'tenantId', 'sessionId', 'projectId', 'conversationId', 'mailboxId'])(
  'refuses a changed %s after the provider returns',
  async (field) => {
    const f = await setup();
    f.read.mockImplementationOnce(async () => {
      jest.mocked(f.port.resolveContext).mockResolvedValue({
        actor: { ...actor, ...(field !== 'mailboxId' && { [field]: 'changed' }) },
        mailboxId: field === 'mailboxId' ? 'changed' : 'mailbox',
      });
      return { ok: true, source, value };
    });
    await expect(f.resolve(null, actor.conversationId!, [f.handle])).resolves.toEqual({
      ok: false,
      code: 'EMAIL_SOURCE_DENIED',
    });
    expect(f.diagnostic).toHaveBeenCalledWith({
      stage: 'chat_resolution',
      code: 'EMAIL_SOURCE_DENIED',
      reason: 'chat_context_mismatch',
      fields: [field === 'mailboxId' ? 'mailboxId' : field],
    });
    expect(JSON.stringify(f.diagnostic.mock.calls)).not.toContain('different-private-value');
  },
);

it('refuses a valid handle when another mailbox is selected without reading it', async () => {
  const f = await setup();
  jest.mocked(f.port.resolveContext).mockResolvedValue({ actor, mailboxId: 'other-mailbox' });
  await expect(f.resolve(null, actor.conversationId!, [f.handle])).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(f.read).not.toHaveBeenCalled();
});

it('refuses revoked access before provider access', async () => {
  const f = await setup();
  jest.mocked(f.port.canUseContext).mockResolvedValue(false);
  await expect(f.resolve(null, actor.conversationId!, [f.handle])).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(f.read).not.toHaveBeenCalled();
});

it('does not hide operational authorization failures as successful empty data', async () => {
  const f = await setup();
  const error = new Error('authorization service unavailable');
  jest.mocked(f.port.authorizeRead).mockRejectedValue(error);
  await expect(f.resolve(null, actor.conversationId!, [f.handle])).rejects.toBe(error);
  expect(f.read).not.toHaveBeenCalled();
  expect(f.diagnostic).toHaveBeenCalledWith({
    stage: 'chat_resolution',
    code: 'EMAIL_SOURCE_UNAVAILABLE',
    reason: 'authorize_read_failed',
  });
});

it('records only mismatched field names when the selected chat changes', async () => {
  const f = await setup();
  jest.mocked(f.port.resolveContext).mockResolvedValue({
    actor: { ...actor, conversationId: 'different-private-value' },
    mailboxId: 'mailbox',
  });
  await expect(f.resolve(null, actor.conversationId!, [f.handle])).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(f.diagnostic).toHaveBeenCalledWith({
    stage: 'chat_resolution',
    code: 'EMAIL_SOURCE_DENIED',
    reason: 'chat_scope_mismatch',
    fields: ['conversationId'],
  });
  const serialized = JSON.stringify(f.diagnostic.mock.calls);
  expect(serialized).not.toContain('different-private-value');
  expect(serialized).not.toContain('mailbox');
  expect(serialized).not.toContain(f.handle);
});

it('records revoked chat access before resolving provider data', async () => {
  const f = await setup();
  jest.mocked(f.port.canUseContext).mockResolvedValue(false);
  await expect(f.resolve(null, actor.conversationId!, [f.handle])).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(f.diagnostic).toHaveBeenCalledWith({
    stage: 'chat_resolution',
    code: 'EMAIL_SOURCE_DENIED',
    reason: 'chat_access_denied',
  });
  expect(f.read).not.toHaveBeenCalled();
});
