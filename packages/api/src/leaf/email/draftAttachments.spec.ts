import { Readable } from 'node:stream';
import { createDraftAttachmentAccess } from './draftAttachments';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
};
const ref = { fileId: 'file', version: 'v1' };
const metadata = {
  ...ref,
  filename: 'file.txt',
  contentType: 'text/plain',
  bytes: 3,
  storage: { source: 'local', filepath: '/synthetic' },
};

it('binds attachment reads and rechecks their content to the complete request scope', async () => {
  let content = 'abc';
  let allowed = true;
  const lookup = jest.fn().mockResolvedValue(metadata);
  const runAsOwner = jest.fn(async (_owner, fn) => fn());
  const authorize = jest.fn(async () => allowed);
  const openStorage = jest.fn(async () => Readable.from([Buffer.from(content)]));
  const access = createDraftAttachmentAccess({ scope, lookup, runAsOwner, authorize, openStorage });
  const prepared = await access.resolveFiles(scope, [ref]);
  expect(await access.verifyFiles(scope, prepared.manifest)).toBe(true);
  expect(runAsOwner).toHaveBeenCalledWith(
    { tenantId: 'tenant', userId: 'owner' },
    expect.any(Function),
  );
  expect(authorize).toHaveBeenCalledWith(scope, undefined);
  const opened = openStorage.mock.calls.length;
  await expect(access.resolveFiles({ ...scope, mailboxId: 'other' }, [ref])).rejects.toThrow(
    'EMAIL_DRAFT_FILE_DENIED',
  );
  expect(await access.verifyFiles({ ...scope, sessionId: 'b'.repeat(64) }, prepared.manifest)).toBe(
    false,
  );
  expect(openStorage).toHaveBeenCalledTimes(opened);
  content = 'xyz';
  expect(await access.verifyFiles(scope, prepared.manifest)).toBe(false);
  allowed = false;
  expect(await access.verifyFiles(scope, prepared.manifest)).toBe(false);
});

it('passes cancellation through the final attachment recheck', async () => {
  const controller = new AbortController();
  const access = createDraftAttachmentAccess({
    scope,
    lookup: async () => metadata,
    runAsOwner: async (_owner, fn) => fn(),
    authorize: async () => true,
    openStorage: async (_scope, _storage, signal) => {
      expect(signal).toBe(controller.signal);
      controller.abort();
      return Readable.from([Buffer.from('abc')]);
    },
  });
  await expect(
    access.verifyFiles(
      scope,
      [
        {
          ...ref,
          filename: 'file.txt',
          contentType: 'text/plain',
          size: 3,
          sha256: 'a'.repeat(64),
        },
      ],
      controller.signal,
    ),
  ).rejects.toThrow('EMAIL_DRAFT_CANCELLED');
});
