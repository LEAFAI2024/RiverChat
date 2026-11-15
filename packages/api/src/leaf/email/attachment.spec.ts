import { createHash } from 'node:crypto';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailAttachmentService } from './attachment';

const actor: PrivateEmailActor = {
  userId: 'owner',
  tenantId: 'tenant',
  sessionId: 'session',
  surface: 'human',
  projectId: null,
};
const ai: PrivateEmailActor = {
  ...actor,
  surface: 'ai',
  projectId: 'project',
  conversationId: 'chat',
};
const selection = { folder: 'INBOX', uid: '42', uidValidity: '12' };
const source = {
  classification: 'private_personal',
  tenantId: actor.tenantId,
  ownerUserId: actor.userId,
  mailboxId: 'mailbox',
  mailboxRevision: 1,
};
const value = {
  message: {
    uid: selection.uid,
    subject: '會議通知',
    from: 'sender@example.test',
    to: 'owner@example.test',
    cc: '',
    date: '',
    size: 100,
    flags: [],
  },
  body: 'Synthetic private content',
  bodyTruncated: false,
  bodyUnavailable: false,
  attachments: [],
  attachmentsTruncated: false,
  uidValidity: '12',
};

function setup() {
  const read = jest.fn().mockResolvedValue({ ok: true, source, value });
  const service = createPrivateEmailAttachmentService({ key: Buffer.alloc(32, 9), read });
  const guard = {
    mailboxId: 'mailbox',
    canAttach: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
  };
  return { ...service, read, guard };
}

async function issue(service: ReturnType<typeof setup>) {
  const result = await service.issue(actor, 'mailbox', selection);
  if (!result.ok) throw new Error(result.code);
  return result;
}

it('issues an opaque reference and exposes no message content to the composer', async () => {
  const service = setup();
  const result = await issue(service);
  expect(Object.keys(result).sort()).toEqual(['handle', 'ok', 'sourceId', 'sourceRevision']);
  expect(JSON.stringify(result)).not.toContain(value.body);
  expect(service.read).toHaveBeenCalledWith(actor, 'mailbox', {
    ...selection,
    operation: 'source',
  });
});

it('previews only the signed version and returns its opaque source identity', async () => {
  const service = setup();
  const reference = await issue(service);
  await expect(service.detail(actor, 'mailbox', reference.handle)).resolves.toMatchObject({
    ok: true,
    data: { body: value.body, message: value.message },
    source: { sourceId: reference.sourceId, sourceRevision: reference.sourceRevision },
  });
  expect(service.read).toHaveBeenLastCalledWith(actor, 'mailbox', {
    ...selection,
    operation: 'source',
  });
});

it.each([{ userId: 'other' }, { tenantId: 'other' }])(
  'rejects another identity before provider access: %j',
  async (change) => {
    const service = setup();
    const { handle } = await issue(service);
    service.read.mockClear();
    await expect(service.detail({ ...actor, ...change }, 'mailbox', handle)).resolves.toEqual({
      ok: false,
      code: 'EMAIL_SOURCE_INVALID',
    });
    expect(service.read).not.toHaveBeenCalled();
  },
);

it('rejects a changed selected mailbox before provider access', async () => {
  const service = setup();
  const { handle } = await issue(service);
  service.read.mockClear();
  await expect(service.detail(actor, 'other-mailbox', handle)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(service.read).not.toHaveBeenCalled();
});

it.each(['epoch', 'revision', 'content'])('rejects a stale detail %s', async (kind) => {
  const service = setup();
  const { handle } = await issue(service);
  service.read.mockResolvedValue({
    ok: true,
    source: kind === 'revision' ? { ...source, mailboxRevision: 2 } : source,
    value: {
      ...value,
      ...(kind === 'epoch' ? { uidValidity: '13' } : {}),
      ...(kind === 'content' ? { body: 'changed' } : {}),
    },
  });
  await expect(service.detail(actor, 'mailbox', handle)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_STALE',
  });
});

it('refuses revoked detail access and refuses the human endpoint for AI actors', async () => {
  const service = setup();
  const { handle } = await issue(service);
  service.read.mockResolvedValue({ ok: false, error: { code: 'EMAIL_ACCESS_DENIED' } });
  await expect(service.detail(actor, 'mailbox', handle)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  service.read.mockClear();
  await expect(service.detail(ai, 'mailbox', handle)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(service.read).not.toHaveBeenCalled();
});

it('persists privacy before reading the source and rechecks it before returning content', async () => {
  const service = setup();
  const { handle } = await issue(service);
  const result = await service.resolveForChat(ai, [handle], service.guard);
  expect(result).toMatchObject({ ok: true, attachments: [{ content: { body: value.body } }] });
  expect(service.read).toHaveBeenLastCalledWith(ai, 'mailbox', {
    ...selection,
    operation: 'source',
  });
  expect(service.guard.canAttach).toHaveBeenCalledTimes(4);
  expect(service.guard.protectConversation).toHaveBeenCalledWith(ai);
  expect(service.guard.protectConversation).toHaveBeenCalledTimes(2);
  expect(service.guard.protectConversation.mock.invocationCallOrder[0]).toBeLessThan(
    service.read.mock.invocationCallOrder[1],
  );
});

it('rejects a changed IMAP epoch even when the UID and content match', async () => {
  const service = setup();
  const { handle } = await issue(service);
  service.read.mockResolvedValue({ ok: true, source, value: { ...value, uidValidity: '13' } });
  await expect(service.resolveForChat(ai, [handle], service.guard)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_STALE',
  });
  expect(service.guard.protectConversation).toHaveBeenCalledWith(ai);
});

it('rejects a handle belonging to another account before contacting Roundcube', async () => {
  const service = setup();
  const { handle } = await issue(service);
  service.read.mockClear();
  await expect(
    service.resolveForChat({ ...ai, userId: 'other' }, [handle], service.guard),
  ).resolves.toEqual({ ok: false, code: 'EMAIL_SOURCE_INVALID' });
  expect(service.read).not.toHaveBeenCalled();
  expect(service.guard.protectConversation).not.toHaveBeenCalled();
});

it('does not protect or read a conversation if any reference is invalid', async () => {
  const service = setup();
  const { handle } = await issue(service);
  service.read.mockClear();
  await expect(service.resolveForChat(ai, [handle, 'invalid'], service.guard)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_INVALID',
  });
  expect(service.guard.protectConversation).not.toHaveBeenCalled();
  expect(service.read).not.toHaveBeenCalled();
});

it.each(['initial', 'after read', 'protection', 'after protection'])(
  'denies attachment if %s authorization fails',
  async (stage) => {
    const service = setup();
    const { handle } = await issue(service);
    if (stage === 'initial') service.guard.canAttach.mockResolvedValue(false);
    if (stage === 'after read') {
      service.guard.canAttach
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
    }
    if (stage === 'protection') service.guard.protectConversation.mockResolvedValue(false);
    if (stage === 'after protection') {
      service.guard.protectConversation.mockImplementationOnce(async () => {
        service.guard.canAttach.mockResolvedValue(false);
        return true;
      });
    }
    await expect(service.resolveForChat(ai, [handle], service.guard)).resolves.toEqual({
      ok: false,
      code: 'EMAIL_SOURCE_DENIED',
    });
    expect(service.read).toHaveBeenCalledTimes(stage === 'after read' ? 2 : 1);
  },
);

it('rejects a provider response without authoritative mailbox identity', async () => {
  const service = setup();
  service.read.mockResolvedValue({ ok: true, source, value: { ...value, uidValidity: undefined } });
  await expect(service.issue(actor, 'mailbox', selection)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_UNAVAILABLE',
  });
});

it('reconstructs a Memory source from the authorized provider response and rejects changed content', async () => {
  const service = setup();
  const content = {
    subject: value.message.subject,
    from: value.message.from,
    date: value.message.date,
    body: value.body,
    bodyTruncated: value.bodyTruncated,
  };
  const messageRevision = createHash('sha256')
    .update(
      JSON.stringify([
        content,
        value.message.to,
        value.message.cc,
        value.message.size,
        value.attachments,
        value.attachmentsTruncated,
      ]),
    )
    .digest('hex');
  const expected = {
    tenantId: actor.tenantId,
    ownerUserId: actor.userId,
    mailboxId: 'mailbox',
    mailboxRevision: 1,
    ...selection,
    messageRevision,
  };
  const result = await service.readForMemory(ai, expected);
  expect(result.source).toEqual(expected);
  expect(result.data).not.toHaveProperty('uidValidity');
  expect(service.read).toHaveBeenCalledWith(ai, 'mailbox', { operation: 'source', ...selection });
  service.read.mockResolvedValue({ ok: true, source, value: { ...value, body: 'changed' } });
  await expect(service.readForMemory(ai, expected)).rejects.toThrow('EMAIL_SOURCE_STALE');
});
