import { Readable } from 'node:stream';
import { createDraftFileResolver, createDraftFileStreamReader } from './draftFiles';
import { createPrivateEmailCredentialVault } from './credential';
import { createDraftAttachmentAccess } from './draftAttachments';
import { createPrivateEmailDraftService } from './draftService';
import { sealPrivateEmailBundle } from './credentialBundle';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
};
const actor = { tenantId: scope.tenantId, userId: scope.userId, mailboxId: scope.mailboxId };
const address = 'owner@example.test';
const identity = {
  username: address,
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
const credential = {
  emailAddress: address,
  authMode: 'password' as const,
  revision: 1,
  sealedCredential: sealPrivateEmailBundle(vault, actor, address, 'synthetic-secret', identity),
};
const mailbox = {
  id: scope.mailboxId,
  tenantId: scope.tenantId,
  ownerUserId: scope.userId,
  emailAddress: address,
  active: true,
  revision: 1,
};
const input = {
  operation: 'create',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  to: [],
  cc: [],
  subject: 'Subject',
  text: 'Synthetic body',
};

function setup(
  fileOptions: Partial<
    Pick<Parameters<typeof createPrivateEmailDraftService>[0], 'resolveFiles' | 'verifyFiles'>
  > = {},
) {
  const authorize = jest.fn().mockResolvedValue(scope);
  const findMailbox = jest.fn().mockResolvedValue(mailbox);
  const readCredential = jest.fn().mockResolvedValue(credential);
  const dispatch = jest.fn().mockResolvedValue({ uid: 2, uidValidity: 1 });
  const saveProvider = jest.fn(
    async (
      ...[_connection, _draft, beforeDispatch]: Parameters<
        Parameters<typeof createPrivateEmailDraftService>[0]['saveProvider']
      >
    ) => {
      await beforeDispatch();
      return dispatch();
    },
  );
  const journal = {
    reserve: jest.fn().mockResolvedValue({ status: 'acquired' as const }),
    complete: jest.fn().mockResolvedValue(undefined),
    releaseBeforeDispatch: jest.fn().mockResolvedValue(undefined),
  };
  return {
    authorize,
    findMailbox,
    readCredential,
    saveProvider,
    journal,
    dispatch,
    write: createPrivateEmailDraftService({
      journal,
      vault,
      authorize,
      findMailbox,
      readCredential,
      saveProvider,
      ...fileOptions,
    }),
  };
}

it('uses only the bound mailbox credentials after dispatch-time authorization', async () => {
  const f = setup();
  await expect(f.write(input)).resolves.toEqual({ ok: true, draft: { uid: 2, uidValidity: 1 } });
  expect(f.saveProvider.mock.calls[0][0]).toMatchObject({
    emailAddress: address,
    secret: 'synthetic-secret',
  });
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  expect(f.journal.complete).toHaveBeenCalledTimes(1);
});

it('does not dispatch if the permission is revoked while the provider is preparing', async () => {
  const f = setup();
  f.authorize.mockResolvedValueOnce(scope).mockResolvedValueOnce(scope).mockResolvedValueOnce(null);
  await expect(f.write(input)).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.journal.complete).not.toHaveBeenCalled();
});

it('does not dispatch if the caller cancels during provider preparation', async () => {
  const f = setup();
  const controller = new AbortController();
  f.saveProvider.mockImplementationOnce(async (_connection, _draft, beforeDispatch) => {
    controller.abort();
    await beforeDispatch();
    return f.dispatch();
  });
  await expect(f.write(input, controller.signal)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_CANCELLED',
  });
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.journal.complete).not.toHaveBeenCalled();
  expect(f.journal.releaseBeforeDispatch).toHaveBeenCalledTimes(1);
});

it('does not dispatch when another owner mailbox is returned', async () => {
  const f = setup();
  f.findMailbox.mockResolvedValue({ ...mailbox, ownerUserId: 'other' });
  await expect(f.write(input)).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(f.readCredential).not.toHaveBeenCalled();
  expect(f.saveProvider).not.toHaveBeenCalled();
});

it('binds authorized attachment content into the journal and dispatches the same bytes', async () => {
  let content = Buffer.from('first version');
  const resolver = createDraftFileResolver({
    readAuthorized: async (_scope, ref) => ({
      ...ref,
      filename: 'x.txt',
      contentType: 'text/plain',
      content,
    }),
    isAuthorized: async () => true,
  });
  const resolveFiles: NonNullable<
    Parameters<typeof createPrivateEmailDraftService>[0]['resolveFiles']
  > = (actor, refs) =>
    resolver(
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
      },
      refs,
    );
  const verifyFiles = jest.fn().mockResolvedValue(true);
  const f = setup({ resolveFiles, verifyFiles });
  const withFile = { ...input, attachments: [{ fileId: 'file', version: 'v1' }] };
  await expect(f.write(withFile)).resolves.toMatchObject({ ok: true });
  const firstDigest = f.journal.reserve.mock.calls[0][0].digest;
  expect(f.saveProvider.mock.calls[0][1].attachments?.[0].content.toString()).toBe('first version');
  expect(verifyFiles).toHaveBeenCalledTimes(1);
  content = Buffer.from('changed bytes');
  await expect(f.write(withFile)).resolves.toMatchObject({ ok: true });
  expect(f.journal.reserve.mock.calls[1][0].digest).not.toBe(firstDigest);
});

it('refuses file writes if attachment permission is revoked before dispatch', async () => {
  const resolver = createDraftFileResolver({
    readAuthorized: async (_scope, ref) => ({
      ...ref,
      filename: 'x.txt',
      contentType: 'text/plain',
      content: Buffer.from('synthetic'),
    }),
    isAuthorized: async () => true,
  });
  const resolveFiles: NonNullable<
    Parameters<typeof createPrivateEmailDraftService>[0]['resolveFiles']
  > = (actor, refs) =>
    resolver(
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
      },
      refs,
    );
  const f = setup({ resolveFiles, verifyFiles: async () => false });
  await expect(
    f.write({ ...input, attachments: [{ fileId: 'file', version: 'v1' }] }),
  ).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.journal.releaseBeforeDispatch).toHaveBeenCalledTimes(1);
});

it('uses request-bound attachment rechecks to stop a changed file before draft dispatch', async () => {
  let bytes = 'abc';
  const access = createDraftAttachmentAccess({
    scope,
    lookup: async () => ({
      fileId: 'file',
      version: 'v1',
      filename: 'x.txt',
      contentType: 'text/plain',
      bytes: 3,
      storage: { source: 'local', filepath: '/synthetic' },
    }),
    runAsOwner: async (_owner, fn) => fn(),
    authorize: async () => true,
    openStorage: async () => Readable.from([Buffer.from(bytes)]),
  });
  const f = setup(access);
  f.saveProvider.mockImplementationOnce(async (_connection, _draft, beforeDispatch) => {
    bytes = 'xyz';
    await beforeDispatch();
    return f.dispatch();
  });
  await expect(
    f.write({ ...input, attachments: [{ fileId: 'file', version: 'v1' }] }),
  ).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.journal.releaseBeforeDispatch).toHaveBeenCalledTimes(1);
});

it('cancels a final attachment recheck without dispatching the draft', async () => {
  const resolver = createDraftFileResolver({
    readAuthorized: async (_scope, ref) => ({
      ...ref,
      filename: 'x.txt',
      contentType: 'text/plain',
      content: Buffer.from('synthetic'),
    }),
    isAuthorized: async () => true,
  });
  const resolveFiles: NonNullable<
    Parameters<typeof createPrivateEmailDraftService>[0]['resolveFiles']
  > = (actor, refs, signal) =>
    resolver(
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
      },
      refs,
      signal,
    );
  const controller = new AbortController();
  const verifyFiles = jest.fn(async (_scope, _manifest, signal) => {
    expect(signal).toBe(controller.signal);
    controller.abort();
    throw new Error('EMAIL_DRAFT_CANCELLED');
  });
  const f = setup({ resolveFiles, verifyFiles });
  await expect(
    f.write({ ...input, attachments: [{ fileId: 'file', version: 'v1' }] }, controller.signal),
  ).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_CANCELLED' });
  expect(verifyFiles).toHaveBeenCalledTimes(1);
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.journal.releaseBeforeDispatch).toHaveBeenCalledTimes(1);
});

it('does not dispatch if prepared attachment bytes change before the final check', async () => {
  const resolver = createDraftFileResolver({
    readAuthorized: async (_scope, ref) => ({
      ...ref,
      filename: 'x.txt',
      contentType: 'text/plain',
      content: Buffer.from('synthetic'),
    }),
    isAuthorized: async () => true,
  });
  const resolveFiles: NonNullable<
    Parameters<typeof createPrivateEmailDraftService>[0]['resolveFiles']
  > = (actor, refs) =>
    resolver(
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
      },
      refs,
    );
  const f = setup({ resolveFiles, verifyFiles: async () => true });
  f.saveProvider.mockImplementationOnce(async (_connection, draft, beforeDispatch) => {
    draft.attachments?.[0].content.fill(0);
    await beforeDispatch();
    return f.dispatch();
  });
  await expect(
    f.write({ ...input, attachments: [{ fileId: 'file', version: 'v1' }] }),
  ).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' });
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.journal.releaseBeforeDispatch).toHaveBeenCalledTimes(1);
});

it('isolates dispatched bytes and manifest from a resolver that retains its result', async () => {
  const resolver = createDraftFileResolver({
    readAuthorized: async (_scope, ref) => ({
      ...ref,
      filename: 'x.txt',
      contentType: 'text/plain',
      content: Buffer.from('original'),
    }),
    isAuthorized: async () => true,
  });
  let external: Awaited<ReturnType<typeof resolver>> | undefined;
  const resolveFiles: NonNullable<
    Parameters<typeof createPrivateEmailDraftService>[0]['resolveFiles']
  > = async (actor, refs) => {
    external = await resolver(
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
      },
      refs,
    );
    return external;
  };
  const f = setup({ resolveFiles, verifyFiles: async () => true });
  f.saveProvider.mockImplementationOnce(async (_connection, draft, beforeDispatch) => {
    external?.files[0].content.fill(0);
    if (external) external.manifest[0].filename = 'changed.txt';
    expect(draft.attachments?.[0].content.toString()).toBe('original');
    expect(draft.attachments?.[0].filename).toBe('x.txt');
    await beforeDispatch();
    return f.dispatch();
  });
  await expect(
    f.write({ ...input, attachments: [{ fileId: 'file', version: 'v1' }] }),
  ).resolves.toMatchObject({ ok: true });
});

it('propagates cancellation to an opening file and does not reserve a write', async () => {
  const reader = createDraftFileStreamReader({
    openAuthorized: async (_scope, _ref, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      }),
  });
  const resolver = createDraftFileResolver({
    readAuthorized: reader,
    isAuthorized: async () => true,
  });
  const resolveFiles: NonNullable<
    Parameters<typeof createPrivateEmailDraftService>[0]['resolveFiles']
  > = (actor, refs, signal) =>
    resolver(
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
      },
      refs,
      signal,
    );
  const f = setup({ resolveFiles, verifyFiles: async () => true });
  const controller = new AbortController();
  const pending = f.write(
    { ...input, attachments: [{ fileId: 'file', version: 'v1' }] },
    controller.signal,
  );
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await expect(pending).resolves.toEqual({ ok: false, code: 'EMAIL_DRAFT_CANCELLED' });
  expect(f.journal.reserve).not.toHaveBeenCalled();
  expect(f.dispatch).not.toHaveBeenCalled();
});
