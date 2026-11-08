import { createHash } from 'node:crypto';
import type { PrivateEmailMemoryContext } from './memorySource';
import type { PrivateEmailProviderInput } from './input';
import type { PrivateEmailSource } from './sourceRef';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailMemorySourceAdapter } from './memorySource';
import { createPrivateEmailAttachmentService } from './attachment';
import { createPrivateEmailSourceReferences } from './sourceRef';

const context: PrivateEmailMemoryContext = {
  scope: 'private_personal',
  tenantId: 'tenant-a',
  ownerUserId: 'user-a',
  sessionId: `rc_session_${'c'.repeat(64)}`,
  projectId: 'project-a',
  conversationId: 'conversation-a',
  mailboxId: 'mailbox-a',
  requestSurface: 'memory',
};

const source: PrivateEmailSource = {
  tenantId: 'tenant-a',
  ownerUserId: 'user-a',
  mailboxId: 'mailbox-a',
  mailboxRevision: 3,
  folder: 'INBOX',
  uidValidity: '12',
  uid: '42',
  messageRevision: 'synthetic-message-revision-1',
};

const data = {
  message: {
    uid: '42',
    subject: 'Synthetic private email',
    from: 'sender@example.test',
    to: 'owner@example.test',
    cc: '',
    date: '2026-11-05T00:00:00.000Z',
    size: 18,
    flags: [],
  },
  body: 'Synthetic private body',
  bodyTruncated: false,
  bodyUnavailable: false,
  attachments: [],
  attachmentsTruncated: false,
};

function setup(options?: {
  resolveEmailActor?: (value: PrivateEmailMemoryContext) => Promise<PrivateEmailActor | null>;
  memoryScopeGuard?: (value: PrivateEmailMemoryContext) => Promise<boolean>;
  readMessage?: (value: PrivateEmailMemoryContext, ref: PrivateEmailSource) => Promise<unknown>;
  checkSource?: (
    actor: Parameters<typeof createPrivateEmailSourceReferences>[0]['checkSource'] extends (
      actor: infer T,
      source: PrivateEmailSource,
    ) => Promise<unknown>
      ? T
      : never,
    source: PrivateEmailSource,
  ) => Promise<'allowed' | 'denied' | 'stale' | 'unavailable'>;
  maxResponseBytes?: number;
}) {
  const checkSource = jest.fn(options?.checkSource ?? (async () => 'allowed' as const));
  const memoryScopeGuard = jest.fn(options?.memoryScopeGuard ?? (async () => true));
  const readBody = options?.readMessage ?? (async () => data);
  const readMessage = jest.fn(async (ctx: PrivateEmailMemoryContext, ref: PrivateEmailSource) => ({
    source: ref,
    data: await readBody(ctx, ref),
  }));
  const sourceReferences = createPrivateEmailSourceReferences({
    key: Buffer.alloc(32, 8),
    maxHandleBytes: 2048,
    checkSource,
  });
  const adapter = createPrivateEmailMemorySourceAdapter({
    sourceReferences,
    scopeKey: Buffer.alloc(32, 9),
    memoryScopeGuard,
    resolveEmailActor:
      options?.resolveEmailActor ??
      (async (ctx) => ({
        tenantId: ctx.tenantId,
        userId: ctx.ownerUserId,
        sessionId: 'a'.repeat(64),
        surface: 'ai',
        projectId: ctx.projectId,
        conversationId: ctx.conversationId,
      })),
    readMessage,
    maxResponseBytes: options?.maxResponseBytes ?? 8192,
  });
  return { adapter, checkSource, memoryScopeGuard, readMessage };
}

it('issues an owner-bound opaque reference only inside the private Memory scope', async () => {
  const { adapter, checkSource, memoryScopeGuard } = setup();
  const issued = await adapter.issueSource(context, source);

  expect(issued).toMatchObject({ ok: true });
  if (!issued.ok) throw new Error('Synthetic source issuance failed');
  expect(issued.source.handle).not.toContain(source.mailboxId);
  expect(issued.source.handle).not.toContain(source.messageRevision);
  expect(issued.source.sourceId).toMatch(/^email-memory:v1:/);
  expect(memoryScopeGuard).toHaveBeenCalledTimes(2);
  expect(checkSource).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: context.tenantId,
      userId: context.ownerUserId,
      sessionId: 'a'.repeat(64),
    }),
    source,
  );
});

it('never treats a derived Memory session as a LEAF login session', async () => {
  const { adapter, checkSource } = setup({
    resolveEmailActor: async (ctx) => ({
      tenantId: ctx.tenantId,
      userId: ctx.ownerUserId,
      sessionId: ctx.sessionId,
      surface: 'ai',
      projectId: ctx.projectId,
      conversationId: ctx.conversationId,
    }),
  });
  await expect(adapter.issueSource(context, source)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_DENIED' },
  });
  expect(checkSource).not.toHaveBeenCalled();
});

it('withholds content if the LEAF login is revoked during the provider read', async () => {
  let active = true;
  const { adapter } = setup({
    resolveEmailActor: async (ctx) =>
      active
        ? {
            tenantId: ctx.tenantId,
            userId: ctx.ownerUserId,
            sessionId: 'a'.repeat(64),
            surface: 'ai',
            projectId: ctx.projectId,
            conversationId: ctx.conversationId,
          }
        : null,
    readMessage: async () => {
      active = false;
      return data;
    },
  });
  const issued = await adapter.issueSource(context, source);
  if (!issued.ok) throw new Error('Synthetic issuance failed');
  await expect(adapter.readSource(context, issued.source.handle)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_DENIED' },
  });
});

it('reads only a current private message and returns a content hash', async () => {
  const { adapter, readMessage, memoryScopeGuard } = setup();
  const issued = await adapter.issueSource(context, source);
  if (!issued.ok) throw new Error('Synthetic source issuance failed');

  const result = await adapter.readSource(context, issued.source.handle);

  expect(result).toMatchObject({
    ok: true,
    source: {
      classification: 'private_personal',
      tenantId: context.tenantId,
      ownerUserId: context.ownerUserId,
      projectId: context.projectId,
      mailboxId: source.mailboxId,
      folder: source.folder,
      uidValidity: source.uidValidity,
      uid: source.uid,
      sourceId: issued.source.sourceId,
      sourceRevision: issued.source.sourceRevision,
    },
    data,
  });
  if (!result.ok) throw new Error('Synthetic source read failed');
  expect(result.source.contentHash).toMatch(/^[a-f0-9]{64}$/);
  expect(readMessage).toHaveBeenCalledTimes(1);
  expect(memoryScopeGuard).toHaveBeenCalledTimes(4);
});

it('binds Memory references and source IDs to the authorized Project and mailbox', async () => {
  const { adapter, readMessage } = setup();
  const first = await adapter.issueSource(context, source);
  const otherProject = await adapter.issueSource({ ...context, projectId: 'project-b' }, source);
  if (!first.ok || !otherProject.ok) throw new Error('Synthetic source issuance failed');
  expect(first.source.sourceId).not.toBe(otherProject.source.sourceId);
  expect(first.source.sourceRevision).not.toBe(otherProject.source.sourceRevision);
  const otherMailbox = await adapter.issueSource(
    { ...context, mailboxId: 'mailbox-b' },
    { ...source, mailboxId: 'mailbox-b' },
  );
  if (!otherMailbox.ok) throw new Error('Synthetic source issuance failed');
  expect(first.source.sourceId).not.toBe(otherMailbox.source.sourceId);
  expect(first.source.sourceRevision).not.toBe(otherMailbox.source.sourceRevision);
  await expect(
    adapter.readSource({ ...context, projectId: 'project-b' }, first.source.handle),
  ).resolves.toEqual({ ok: false, error: { code: 'EMAIL_SOURCE_INVALID' } });
  await expect(
    adapter.readSource({ ...context, mailboxId: 'other' }, first.source.handle),
  ).resolves.toEqual({ ok: false, error: { code: 'EMAIL_SOURCE_INVALID' } });
  await expect(adapter.issueSource({ ...context, mailboxId: 'other' }, source)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_DENIED' },
  });
  expect(readMessage).not.toHaveBeenCalled();
  await expect(
    adapter.readSource({ ...context, conversationId: 'conversation-b' }, first.source.handle),
  ).resolves.toEqual({ ok: false, error: { code: 'EMAIL_SOURCE_INVALID' } });
  await expect(
    adapter.readSource({ ...context, sessionId: 'session-b' }, first.source.handle),
  ).resolves.toEqual({ ok: false, error: { code: 'EMAIL_SOURCE_INVALID' } });
  const anotherConversation = await adapter.issueSource(
    { ...context, conversationId: 'conversation-b' },
    source,
  );
  if (!anotherConversation.ok) throw new Error('Synthetic source issuance failed');
  expect(anotherConversation.source.sourceId).not.toBe(first.source.sourceId);
  expect(anotherConversation.source.sourceRevision).not.toBe(first.source.sourceRevision);
  expect((await adapter.readSource(context, first.source.handle)).ok).toBe(true);
});

it('denies an invalid or out-of-scope Memory context before touching the mailbox', async () => {
  const { adapter, readMessage, checkSource, memoryScopeGuard } = setup({
    memoryScopeGuard: async () => false,
  });

  await expect(adapter.issueSource(context, source)).resolves.toMatchObject({
    ok: false,
    error: { code: 'EMAIL_SOURCE_DENIED' },
  });
  await expect(
    adapter.issueSource({ ...context, scope: 'company' } as unknown, source),
  ).resolves.toMatchObject({ ok: false, error: { code: 'EMAIL_SOURCE_INVALID' } });
  expect(memoryScopeGuard).toHaveBeenCalledTimes(1);
  expect(checkSource).not.toHaveBeenCalled();
  expect(readMessage).not.toHaveBeenCalled();
});

it('rejects a source that became stale while the provider read was in progress', async () => {
  const checks: Array<'allowed' | 'stale'> = ['allowed', 'allowed', 'stale'];
  const { adapter, readMessage } = setup({
    checkSource: async () => checks.shift() ?? 'unavailable',
  });
  const issued = await adapter.issueSource(context, source);
  if (!issued.ok) throw new Error('Synthetic source issuance failed');

  await expect(adapter.readSource(context, issued.source.handle)).resolves.toMatchObject({
    ok: false,
    error: { code: 'EMAIL_SOURCE_STALE' },
  });
  expect(readMessage).toHaveBeenCalledTimes(1);
});

it('withholds data if access is revoked during the final source verification', async () => {
  let calls = 0;
  let allowed = true;
  const { adapter } = setup({
    memoryScopeGuard: async () => allowed,
    checkSource: async () => {
      calls++;
      if (calls === 3) allowed = false;
      return 'allowed';
    },
  });
  const issued = await adapter.issueSource(context, source);
  if (!issued.ok) throw new Error('Synthetic source issuance failed');
  await expect(adapter.readSource(context, issued.source.handle)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_DENIED' },
  });
  expect(calls).toBe(3);
});

it.each([
  ['folder', { folder: 'Archive' }],
  ['UID validity', { uidValidity: '13' }],
  ['message revision', { messageRevision: 'different' }],
  ['mailbox revision', { mailboxRevision: 4 }],
])('rejects a provider result with a mismatched %s', async (_field, changed) => {
  const { adapter, readMessage } = setup();
  const issued = await adapter.issueSource(context, source);
  if (!issued.ok) throw new Error('Synthetic source issuance failed');
  readMessage.mockResolvedValueOnce({ source: { ...source, ...changed }, data });
  await expect(adapter.readSource(context, issued.source.handle)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_STALE' },
  });
});

it('withholds private Memory content when scope access is revoked during the read', async () => {
  let allowed = true;
  const { adapter } = setup({
    memoryScopeGuard: async () => allowed,
    readMessage: async () => {
      allowed = false;
      return data;
    },
  });
  const issued = await adapter.issueSource(context, source);
  if (!issued.ok) throw new Error('Synthetic source issuance failed');
  await expect(adapter.readSource(context, issued.source.handle)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_DENIED' },
  });
});

it('rejects a modified Memory handle and another account before reading', async () => {
  const { adapter, readMessage } = setup();
  const issued = await adapter.issueSource(context, source);
  if (!issued.ok) throw new Error('Synthetic source issuance failed');
  const handle = issued.source.handle;
  const last = handle[handle.length - 1] === 'A' ? 'B' : 'A';
  await expect(adapter.readSource(context, `${handle.slice(0, -1)}${last}`)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_INVALID' },
  });
  await expect(adapter.readSource({ ...context, ownerUserId: 'user-b' }, handle)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_INVALID' },
  });
  expect(readMessage).not.toHaveBeenCalled();
});

it('revalidates a Memory reference through the provider-backed source reader', async () => {
  let body = data.body;
  const read = jest.fn(
    async (_actor: PrivateEmailActor, _mailbox: string, selection: PrivateEmailProviderInput) => {
      if (
        selection.operation !== 'source' ||
        selection.folder !== 'INBOX' ||
        selection.uidValidity !== '12' ||
        selection.uid !== '42'
      )
        return { ok: false as const, error: { code: 'EMAIL_ACCESS_DENIED' as const } };
      return {
        ok: true as const,
        source: {
          classification: 'private_personal' as const,
          tenantId: source.tenantId,
          ownerUserId: source.ownerUserId,
          mailboxId: source.mailboxId,
          mailboxRevision: source.mailboxRevision,
        },
        value: { ...data, body, uidValidity: '12' },
      };
    },
  );
  const content = {
    subject: data.message.subject,
    from: data.message.from,
    date: data.message.date,
    body: data.body,
    bodyTruncated: data.bodyTruncated,
  };
  const verifiedSource = {
    ...source,
    messageRevision: createHash('sha256')
      .update(
        JSON.stringify([
          content,
          data.message.to,
          data.message.cc,
          data.message.size,
          data.attachments,
          data.attachmentsTruncated,
        ]),
      )
      .digest('hex'),
  };
  const verifiedReader = createPrivateEmailAttachmentService({ key: Buffer.alloc(32, 8), read });
  const refs = createPrivateEmailSourceReferences({
    key: Buffer.alloc(32, 8),
    maxHandleBytes: 2048,
    checkSource: async (actor, ref) => {
      try {
        await verifiedReader.readForMemory(actor, ref);
        return 'allowed';
      } catch {
        return 'stale';
      }
    },
  });
  const adapter = createPrivateEmailMemorySourceAdapter({
    scopeKey: Buffer.alloc(32, 9),
    sourceReferences: refs,
    maxResponseBytes: 8192,
    memoryScopeGuard: async () => true,
    resolveEmailActor: async (ctx) => ({
      tenantId: ctx.tenantId,
      userId: ctx.ownerUserId,
      sessionId: 'a'.repeat(64),
      surface: 'ai',
      projectId: ctx.projectId,
      conversationId: ctx.conversationId,
    }),
    readMessage: async (_ctx, ref, actor) => verifiedReader.readForMemory(actor, ref),
  });
  const issued = await adapter.issueSource(context, verifiedSource);
  if (!issued.ok) throw new Error('Synthetic provider issuance failed');
  expect((await adapter.readSource(context, issued.source.handle)).ok).toBe(true);
  body = 'changed on server';
  await expect(adapter.readSource(context, issued.source.handle)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_STALE' },
  });
});

it('rejects malformed, mismatched, unavailable and oversized message results', async () => {
  const malformed = setup({ readMessage: async () => ({ body: 'missing envelope fields' }) });
  const malformedRef = await malformed.adapter.issueSource(context, source);
  if (!malformedRef.ok) throw new Error('Synthetic source issuance failed');
  await expect(
    malformed.adapter.readSource(context, malformedRef.source.handle),
  ).resolves.toMatchObject({ ok: false, error: { code: 'EMAIL_SOURCE_RESPONSE_INVALID' } });

  const mismatched = setup({
    readMessage: async () => ({ ...data, message: { ...data.message, uid: '43' } }),
  });
  const mismatchedRef = await mismatched.adapter.issueSource(context, source);
  if (!mismatchedRef.ok) throw new Error('Synthetic source issuance failed');
  await expect(
    mismatched.adapter.readSource(context, mismatchedRef.source.handle),
  ).resolves.toMatchObject({ ok: false, error: { code: 'EMAIL_SOURCE_RESPONSE_INVALID' } });

  const unavailable = setup({
    readMessage: async () => {
      throw new Error('secret provider details');
    },
  });
  const unavailableRef = await unavailable.adapter.issueSource(context, source);
  if (!unavailableRef.ok) throw new Error('Synthetic source issuance failed');
  await expect(
    unavailable.adapter.readSource(context, unavailableRef.source.handle),
  ).resolves.toEqual({ ok: false, error: { code: 'EMAIL_SOURCE_UNAVAILABLE' } });

  const oversized = setup({ maxResponseBytes: 64 });
  const oversizedRef = await oversized.adapter.issueSource(context, source);
  if (!oversizedRef.ok) throw new Error('Synthetic source issuance failed');
  await expect(oversized.adapter.readSource(context, oversizedRef.source.handle)).resolves.toEqual({
    ok: false,
    error: { code: 'EMAIL_SOURCE_TOO_LARGE' },
  });
});
