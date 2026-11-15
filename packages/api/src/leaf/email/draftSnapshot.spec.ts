import { createHash } from 'node:crypto';
import { createPrivateDraftSnapshotService } from './draftSnapshot';

const actor = {
  userId: 'owner',
  tenantId: 'tenant',
  sessionId: 'session',
  surface: 'ai' as const,
  projectId: 'project',
};
const identity = {
  mailboxId: 'mailbox',
  mailboxRevision: 2,
  folder: 'Drafts',
  uid: 7,
  uidValidity: 13,
};
const source = { ...identity, tenantId: 'tenant', ownerUserId: 'owner' };
const original = Buffer.from(
  'Bcc: private@example.test\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Disposition: attachment; filename=test.bin\r\n\r\n\x00\xff\r\n--x--\r\n',
  'latin1',
);

function setup() {
  const readAuthorized = jest.fn().mockResolvedValue({ source, mime: original });
  const authorize = jest.fn().mockResolvedValue(true);
  return {
    readAuthorized,
    authorize,
    service: createPrivateDraftSnapshotService({ readAuthorized, authorize }),
  };
}

it('preserves exact RFC822 bytes including BCC and binary attachment and verifies the revision', async () => {
  const { service } = setup();
  const result = await service.read(actor, identity);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('expected snapshot');
  expect(result.mime.equals(original)).toBe(true);
  expect(result.revision).toBe(createHash('sha256').update(original).digest('hex'));
  expect((await service.revalidate(actor, identity, result.revision)).ok).toBe(true);
});

it('denies another account and access revoked after reading', async () => {
  const { service, authorize } = setup();
  expect(await service.read({ ...actor, userId: 'other' }, identity)).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_DENIED',
  });
  authorize.mockResolvedValue(false);
  expect(await service.read(actor, identity)).toEqual({ ok: false, code: 'EMAIL_DRAFT_DENIED' });
});

it.each(['mailboxId', 'mailboxRevision', 'folder', 'uid', 'uidValidity'] as const)(
  'rejects an unexpected %s from the authorized source',
  async (field) => {
    const { service, readAuthorized } = setup();
    readAuthorized.mockResolvedValue({
      source: { ...source, [field]: typeof source[field] === 'number' ? 99 : 'other' },
      mime: original,
    });
    expect(await service.read(actor, identity)).toEqual({ ok: false, code: 'EMAIL_DRAFT_STALE' });
  },
);

it('rejects changed bytes before approval can use them', async () => {
  const { service, readAuthorized } = setup();
  const revision = createHash('sha256').update(original).digest('hex');
  readAuthorized.mockResolvedValue({
    source,
    mime: Buffer.concat([original, Buffer.from('changed')]),
  });
  expect(await service.revalidate(actor, identity, revision)).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_STALE',
  });
});

it('does not turn an upstream failure into a successful snapshot', async () => {
  const { service, readAuthorized } = setup();
  readAuthorized.mockRejectedValue(new Error('upstream unavailable'));
  await expect(service.read(actor, identity)).rejects.toThrow('upstream unavailable');
});

it('passes the trusted actor and source to the host and checks access after the read', async () => {
  const { service, readAuthorized, authorize } = setup();
  await service.read(actor, identity);
  expect(readAuthorized).toHaveBeenCalledWith(actor, identity);
  expect(authorize).toHaveBeenCalledWith(actor, source);
  expect(readAuthorized.mock.invocationCallOrder[0]).toBeLessThan(
    authorize.mock.invocationCallOrder[0],
  );
});

it('denies a different tenant and an invalid identity or revision', async () => {
  const { service, readAuthorized } = setup();
  expect(await service.read({ ...actor, tenantId: 'other' }, identity)).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_DENIED',
  });
  expect(await service.read(actor, { ...identity, uid: 0 })).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_DENIED',
  });
  expect(await service.revalidate(actor, identity, 'bad')).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_DENIED',
  });
  expect(readAuthorized).toHaveBeenCalledTimes(1);
});

it.each([Buffer.alloc(0), Buffer.alloc(120001), 'not bytes'])(
  'rejects invalid or oversized raw content',
  async (mime) => {
    const { service, readAuthorized } = setup();
    readAuthorized.mockResolvedValue({ source, mime });
    expect(await service.read(actor, identity)).toEqual({ ok: false, code: 'EMAIL_DRAFT_STALE' });
  },
);

it('propagates reauthorization failures', async () => {
  const { service, authorize } = setup();
  authorize.mockRejectedValue(new Error('authorization unavailable'));
  await expect(service.read(actor, identity)).rejects.toThrow('authorization unavailable');
});

it.each(['actor', 'identity'] as const)('rejects %s mutation while reading', async (target) => {
  const localActor = { ...actor };
  const localIdentity = { ...identity };
  let release!: (value: { source: typeof source; mime: Buffer }) => void;
  const readAuthorized = jest.fn(
    () =>
      new Promise<{ source: typeof source; mime: Buffer }>((resolve) => {
        release = resolve;
      }),
  );
  const service = createPrivateDraftSnapshotService({
    readAuthorized,
    authorize: async () => true,
  });
  const pending = service.read(localActor, localIdentity);
  if (target === 'actor') localActor.userId = 'other';
  else localIdentity.uid = 9;
  release({ source: { ...source }, mime: original });
  expect(await pending).toEqual({ ok: false, code: 'EMAIL_DRAFT_DENIED' });
});

it('rejects source mutation during the authorization await', async () => {
  const localSource = { ...source };
  let release!: (value: boolean) => void;
  let called!: () => void;
  const entered = new Promise<void>((resolve) => {
    called = resolve;
  });
  const service = createPrivateDraftSnapshotService({
    readAuthorized: async () => ({ source: localSource, mime: original }),
    authorize: () =>
      new Promise<boolean>((resolve) => {
        release = resolve;
        called();
      }),
  });
  const pending = service.read({ ...actor }, { ...identity });
  await entered;
  localSource.ownerUserId = 'other';
  release(true);
  expect(await pending).toEqual({ ok: false, code: 'EMAIL_DRAFT_DENIED' });
});

it('only accepts literal true from authorization', async () => {
  const { service, authorize } = setup();
  authorize.mockResolvedValue('yes');
  expect(await service.read(actor, identity)).toEqual({ ok: false, code: 'EMAIL_DRAFT_DENIED' });
});
