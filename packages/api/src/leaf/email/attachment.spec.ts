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

function setup(diagnostic?: jest.Mock) {
  const read = jest.fn().mockResolvedValue({ ok: true, source, value });
  const service = createPrivateEmailAttachmentService({ key: Buffer.alloc(32, 9), read, diagnostic });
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

function setupWithAttachment() {
  const bytes = Buffer.from('synthetic attachment');
  const attachment = {
    partId: '2.1',
    filename: 'quote.pdf',
    mimeType: 'application/pdf',
    size: bytes.length,
  };
  const read = jest.fn(async (_actor: PrivateEmailActor, _mailboxId: string, input: { operation: string }) =>
    input.operation === 'source_attachment'
      ? {
          ok: true,
          source,
          value: {
            uid: selection.uid,
            uidValidity: selection.uidValidity,
            ...attachment,
            contentBase64: bytes.toString('base64'),
          },
        }
      : { ok: true, source, value: { ...value, attachments: [attachment] } },
  );
  const service = createPrivateEmailAttachmentService({ key: Buffer.alloc(32, 9), read });
  return { ...service, read, attachment, bytes };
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

it('downloads only a listed attachment from the exact signed email version', async () => {
  const service = setupWithAttachment();
  const { handle } = await service.issue(actor, 'mailbox', selection);
  await expect(service.downloadAttachment(actor, 'mailbox', handle, '2.1')).resolves.toMatchObject({
    ok: true,
    data: {
      partId: '2.1',
      filename: service.attachment.filename,
      mimeType: service.attachment.mimeType,
      size: service.bytes.length,
      contentBase64: service.bytes.toString('base64'),
    },
  });
  expect(service.read.mock.calls.map(([, , input]) => input.operation)).toEqual([
    'source',
    'source',
    'source_attachment',
    'source',
  ]);
});

it('rejects an attachment part that is not listed by the signed email', async () => {
  const service = setupWithAttachment();
  const { handle } = await service.issue(actor, 'mailbox', selection);
  service.read.mockClear();
  await expect(service.downloadAttachment(actor, 'mailbox', handle, '3')).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(service.read).toHaveBeenCalledTimes(1);
  expect(service.read.mock.calls[0][2].operation).toBe('source');
});

it('rejects a changed email while an attachment is being downloaded', async () => {
  const service = setupWithAttachment();
  const { handle } = await service.issue(actor, 'mailbox', selection);
  service.read.mockImplementation(async (_actor, _mailboxId, input) => {
    if (input.operation === 'source_attachment') {
      return {
        ok: true,
        source,
        value: {
          uid: selection.uid,
          uidValidity: selection.uidValidity,
          ...service.attachment,
          contentBase64: service.bytes.toString('base64'),
        },
      };
    }
    const sourceReads = service.read.mock.calls.filter(([, , call]) => call.operation === 'source');
    return {
      ok: true,
      source,
      value: {
        ...value,
        body: sourceReads.length > 2 ? 'changed after attachment read' : value.body,
        attachments: [service.attachment],
      },
    };
  });
  await expect(service.downloadAttachment(actor, 'mailbox', handle, '2.1')).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_STALE',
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

it('records only the mismatched field names for a stale signed source', async () => {
  const diagnostic = jest.fn();
  const service = setup(diagnostic);
  const { handle } = await issue(service);
  diagnostic.mockClear();
  service.read.mockResolvedValue({
    ok: true,
    source: { ...source, mailboxRevision: 2 },
    value: { ...value, body: 'private body must not enter diagnostics' },
  });

  await expect(service.detail(actor, 'mailbox', handle)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_STALE',
  });
  expect(diagnostic).toHaveBeenCalledWith({
    stage: 'reference_detail',
    code: 'EMAIL_SOURCE_STALE',
    reason: 'signed_source_mismatch',
    fields: ['mailboxRevision', 'messageRevision'],
  });
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private body');
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('owner@example.test');
});

it('records the issue-stage UIDVALIDITY mismatch without source values', async () => {
  const diagnostic = jest.fn();
  const service = setup(diagnostic);
  service.read.mockResolvedValue({ ok: true, source, value: { ...value, uidValidity: '13' } });

  await expect(service.issue(actor, 'mailbox', selection)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_STALE',
  });
  expect(diagnostic).toHaveBeenCalledWith({
    stage: 'reference_issue',
    code: 'EMAIL_SOURCE_STALE',
    reason: 'uid_validity_changed',
    fields: ['uidValidity'],
  });
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('owner@example.test');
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

it('records a fixed privacy-protection failure without sensitive source data', async () => {
  const diagnostic = jest.fn();
  const service = setup(diagnostic);
  const { handle } = await issue(service);
  diagnostic.mockClear();
  service.guard.protectConversation.mockResolvedValue(false);

  await expect(service.resolveForChat(ai, [handle], service.guard)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_DENIED',
  });
  expect(diagnostic).toHaveBeenCalledWith({
    stage: 'chat_resolution',
    code: 'EMAIL_SOURCE_DENIED',
    reason: 'conversation_protection_denied',
  });
  const serialized = JSON.stringify(diagnostic.mock.calls);
  expect(serialized).not.toContain('owner@example.test');
  expect(serialized).not.toContain(value.body);
  expect(serialized).not.toContain(handle);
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
