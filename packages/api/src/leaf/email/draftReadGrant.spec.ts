import { createHash } from 'node:crypto';
import type { PrivateEmailActor } from './private';
import { createPrivateDraftReadGrantService } from './draftReadGrant';

const actor = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'session',
  surface: 'ai' as const,
  projectId: 'project',
};
const identity = {
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  folder: 'Drafts',
  uid: 7,
  uidValidity: 13,
};

function setup() {
  let live = true;
  let armed:
    | { ticketHash: string; sessionHash: string; identity: typeof identity; expiresAt: Date }
    | undefined;
  const authorizeAndArm = jest.fn(
    async (who: PrivateEmailActor, proof: NonNullable<typeof armed>) => {
      if (!live || who.userId !== 'owner' || who.tenantId !== 'tenant') return false;
      armed = proof;
      return true;
    },
  );
  const authorizeAndConsume = jest.fn(
    async (proof: Omit<NonNullable<typeof armed>, 'expiresAt'>) => {
      if (
        !live ||
        !armed ||
        armed.expiresAt.getTime() <= Date.now() ||
        armed.ticketHash !== proof.ticketHash ||
        armed.sessionHash !== proof.sessionHash ||
        JSON.stringify(armed.identity) !== JSON.stringify(proof.identity)
      )
        return false;
      armed = undefined;
      return true;
    },
  );
  return {
    revoke: () => {
      live = false;
    },
    authorizeAndArm,
    authorizeAndConsume,
    service: createPrivateDraftReadGrantService({
      lifetimeMs: 1000,
      authorizeAndArm,
      authorizeAndConsume,
    }),
  };
}

it('binds a one-use proof to the authenticated session and exact draft identity', async () => {
  const { service } = setup();
  const token = await service.issue(actor, { cookie: 'session=one', identity });
  expect(await service.consume(token, { cookie: 'session=other', identity })).toBe(false);
  expect(
    await service.consume(token, { cookie: 'session=one', identity: { ...identity, uid: 8 } }),
  ).toBe(false);
  expect(await service.consume(token, { cookie: 'session=one', identity })).toBe(true);
  expect(await service.consume(token, { cookie: 'session=one', identity })).toBe(false);
});

it('rejects other accounts and access revoked before consumption', async () => {
  const f = setup();
  await expect(
    f.service.issue({ ...actor, userId: 'other' }, { cookie: 'session=one', identity }),
  ).rejects.toThrow('EMAIL_DRAFT_READ_DENIED');
  const token = await f.service.issue(actor, { cookie: 'session=one', identity });
  f.revoke();
  expect(await f.service.consume(token, { cookie: 'session=one', identity })).toBe(false);
});

it.each(['mailboxId', 'mailboxRevision', 'folder', 'uid', 'uidValidity'] as const)(
  'rejects a changed %s',
  async (key) => {
    const { service } = setup();
    const token = await service.issue(actor, { cookie: 'session=one', identity });
    const changed = { ...identity, [key]: typeof identity[key] === 'number' ? 99 : 'other' };
    expect(await service.consume(token, { cookie: 'session=one', identity: changed })).toBe(false);
  },
);

it('rejects malformed token and header without invoking storage', async () => {
  const { service, authorizeAndConsume } = setup();
  expect(await service.consume('bad', { cookie: 'session=one', identity })).toBe(false);
  expect(await service.consume('a'.repeat(43), { cookie: 'session=one\r\nx', identity })).toBe(
    false,
  );
  expect(authorizeAndConsume).not.toHaveBeenCalled();
});

it('propagates storage outages instead of authorizing them', async () => {
  const { service, authorizeAndConsume } = setup();
  const token = await service.issue(actor, { cookie: 'session=one', identity });
  authorizeAndConsume.mockRejectedValue(new Error('storage unavailable'));
  await expect(service.consume(token, { cookie: 'session=one', identity })).rejects.toThrow(
    'storage unavailable',
  );
});

it('rejects an expired proof through the storage contract', async () => {
  jest.useFakeTimers();
  try {
    const { service } = setup();
    const token = await service.issue(actor, { cookie: 'session=one', identity });
    jest.advanceTimersByTime(1001);
    expect(await service.consume(token, { cookie: 'session=one', identity })).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

it('redeems the session hash delivered by a trusted bridge exactly once', async () => {
  const { service, authorizeAndConsume } = setup();
  const token = await service.issue(actor, { cookie: 'session=one', identity });
  const sessionHash = createHash('sha256').update('session=one').digest('hex');
  expect(await service.consumeHashes(token, { sessionHash: 'bad', identity })).toBe(false);
  expect(authorizeAndConsume).not.toHaveBeenCalled();
  expect(await service.consumeHashes(token, { sessionHash, identity })).toBe(true);
  expect(await service.consumeHashes(token, { sessionHash, identity })).toBe(false);
});
