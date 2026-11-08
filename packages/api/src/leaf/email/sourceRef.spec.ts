import { createPrivateEmailSourceReferences } from './sourceRef';

const actor = {
  tenantId: 'tenant-a',
  userId: 'user-a',
  sessionId: 'session-a',
  surface: 'ai' as const,
  projectId: 'project-a',
};
const source = {
  tenantId: 'tenant-a',
  ownerUserId: 'user-a',
  mailboxId: 'mailbox-a',
  mailboxRevision: 3,
  folder: 'INBOX',
  uidValidity: '12',
  uid: '42',
  messageRevision: 'synthetic-revision-1',
};

function setup() {
  const checkSource = jest.fn().mockResolvedValue('allowed');
  const references = createPrivateEmailSourceReferences({
    key: Buffer.alloc(32, 7),
    maxHandleBytes: 4096,
    checkSource,
  });
  return { references, checkSource };
}

it('creates an encrypted owner-bound handle and rechecks current authorization on resolve', async () => {
  const { references, checkSource } = setup();
  const issued = await references.issue(actor, source);
  expect(issued.ok).toBe(true);
  if (!issued.ok) throw new Error('Synthetic handle not issued');
  expect(issued.handle).not.toContain(source.mailboxId);
  expect(issued.handle).not.toContain(source.messageRevision);
  await expect(references.resolve(actor, issued.handle)).resolves.toEqual({
    ok: true,
    source,
    sourceId: issued.sourceId,
    sourceRevision: issued.sourceRevision,
  });
  expect(checkSource).toHaveBeenCalledTimes(2);
});

it('keeps the source ID stable while changing the revision when mailbox or message versions change', async () => {
  const { references } = setup();
  const first = await references.issue(actor, source);
  const repeated = await references.issue(actor, source);
  const changedMessage = await references.issue(actor, {
    ...source,
    messageRevision: 'synthetic-revision-2',
  });
  const changedUidValidity = await references.issue(actor, {
    ...source,
    uidValidity: '13',
  });
  if (!first.ok || !repeated.ok || !changedMessage.ok || !changedUidValidity.ok) {
    throw new Error('Synthetic source was not issued');
  }
  expect(repeated.handle).not.toBe(first.handle);
  expect(repeated.sourceId).toBe(first.sourceId);
  expect(changedMessage.sourceId).toBe(first.sourceId);
  expect(changedMessage.sourceRevision).not.toBe(first.sourceRevision);
  expect(changedUidValidity.sourceId).not.toBe(first.sourceId);
});

it('rejects handles presented by another user or tenant, or modified in transit', async () => {
  const { references, checkSource } = setup();
  const issued = await references.issue(actor, source);
  if (!issued.ok) throw new Error('Synthetic handle not issued');
  await expect(references.resolve({ ...actor, userId: 'user-b' }, issued.handle)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_INVALID',
  });
  await expect(
    references.resolve({ ...actor, tenantId: 'tenant-b' }, issued.handle),
  ).resolves.toEqual({ ok: false, code: 'EMAIL_SOURCE_INVALID' });
  const parts = issued.handle.split('.');
  parts[3] = `${parts[3][0] === 'A' ? 'B' : 'A'}${parts[3].slice(1)}`;
  await expect(references.resolve(actor, parts.join('.'))).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_INVALID',
  });
  expect(checkSource).toHaveBeenCalledTimes(1);
});

it.each([
  ['denied', 'EMAIL_SOURCE_DENIED'],
  ['stale', 'EMAIL_SOURCE_STALE'],
  ['unavailable', 'EMAIL_SOURCE_UNAVAILABLE'],
] as const)('fails closed if source validation returns %s after issuance', async (state, code) => {
  const { references, checkSource } = setup();
  const issued = await references.issue(actor, source);
  if (!issued.ok) throw new Error('Synthetic handle not issued');
  checkSource.mockResolvedValue(state);
  await expect(references.resolve(actor, issued.handle)).resolves.toEqual({ ok: false, code });
});

it('never issues a source for a different owner or missing IMAP version information', async () => {
  const { references, checkSource } = setup();
  await expect(references.issue(actor, { ...source, ownerUserId: 'user-b' })).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_INVALID',
  });
  await expect(references.issue(actor, { ...source, uidValidity: '' })).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_INVALID',
  });
  await expect(references.issue(actor, { ...source, uid: '4294967296' })).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SOURCE_INVALID',
  });
  expect(checkSource).not.toHaveBeenCalled();
});

it('does not hide unexpected source-check errors as valid or absent data', async () => {
  const { references, checkSource } = setup();
  checkSource.mockRejectedValue(new Error('synthetic storage outage'));
  await expect(references.issue(actor, source)).rejects.toThrow('synthetic storage outage');
});
