import { createHash } from 'node:crypto';
import type { PrivateEmailActor } from './private';
import { createPrivateDraftReadScopedGrantService } from './draftReadScopedGrant';

const actor = {
  tenantId: 't',
  userId: 'u',
  sessionId: 's',
  projectId: 'p',
  conversationId: 'c',
  surface: 'ai' as const,
};
const identity = { mailboxId: 'm', mailboxRevision: 1, folder: 'Drafts', uid: 7, uidValidity: 13 };
const sessionHash = createHash('sha256').update('cookie=owner').digest('hex');
function setup() {
  let current = { ...actor };
  let proofKey = '';
  let live = true;
  const equalScope = (a: PrivateEmailActor, b: PrivateEmailActor) =>
    a.tenantId === b.tenantId &&
    a.userId === b.userId &&
    a.sessionId === b.sessionId &&
    a.projectId === b.projectId &&
    a.conversationId === b.conversationId &&
    a.surface === b.surface;
  const authorizeAndArm = jest.fn(
    async (scope: PrivateEmailActor, proof: { ticketHash: string }) => {
      if (!live || !equalScope(scope, actor)) return false;
      proofKey = proof.ticketHash;
      return true;
    },
  );
  const authorizeAndConsume = jest.fn(
    async (scope: PrivateEmailActor, proof: { ticketHash: string }) => {
      if (!live || !equalScope(scope, current) || proof.ticketHash !== proofKey) return false;
      proofKey = '';
      return true;
    },
  );
  const service = createPrivateDraftReadScopedGrantService({
    key: Buffer.alloc(32, 9),
    lifetimeMs: 1000,
    authorizeAndArm,
    authorizeAndConsume,
  });
  return {
    service,
    authorizeAndConsume,
    change: (value: typeof actor) => {
      current = value;
    },
    revoke: () => {
      live = false;
    },
  };
}
it('recovers authenticated original scope, consumes once and rejects replay', async () => {
  const { service, authorizeAndConsume } = setup();
  const token = await service.issue(actor, { cookie: 'cookie=owner', identity });
  expect(token).not.toContain('cookie=owner');
  expect(await service.consumeHashes(token, { sessionHash, identity })).toBe(true);
  expect(authorizeAndConsume.mock.calls[0][0]).toEqual(actor);
  expect(await service.consumeHashes(token, { sessionHash, identity })).toBe(false);
});
it.each(['userId', 'sessionId', 'projectId'] as const)(
  'rejects changed current %s',
  async (field) => {
    const f = setup();
    const token = await f.service.issue(actor, { cookie: 'cookie=owner', identity });
    f.change({ ...actor, [field]: 'other' });
    expect(await f.service.consumeHashes(token, { sessionHash, identity })).toBe(false);
  },
);
it('rejects revoked access, altered token, session and mailbox identity', async () => {
  const f = setup();
  const token = await f.service.issue(actor, { cookie: 'cookie=owner', identity });
  const changed = (token[0] === 'A' ? 'B' : 'A') + token.slice(1);
  expect(await f.service.consumeHashes(changed, { sessionHash, identity })).toBe(false);
  expect(await f.service.consumeHashes(token, { sessionHash: 'a'.repeat(64), identity })).toBe(
    false,
  );
  expect(
    await f.service.consumeHashes(token, { sessionHash, identity: { ...identity, uid: 8 } }),
  ).toBe(false);
  f.revoke();
  expect(await f.service.consumeHashes(token, { sessionHash, identity })).toBe(false);
});
it('rejects an expired token before accessing storage', async () => {
  jest.useFakeTimers();
  try {
    const f = setup();
    const token = await f.service.issue(actor, { cookie: 'cookie=owner', identity });
    jest.advanceTimersByTime(1001);
    expect(await f.service.consumeHashes(token, { sessionHash, identity })).toBe(false);
    expect(f.authorizeAndConsume).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it('does not restore scope after key rotation and never invokes the consumer', async () => {
  const first = setup();
  const token = await first.service.issue(actor, { cookie: 'cookie=owner', identity });
  const consume = jest.fn().mockResolvedValue(true);
  const rotated = createPrivateDraftReadScopedGrantService({
    key: Buffer.alloc(32, 8),
    lifetimeMs: 1000,
    authorizeAndArm: async () => true,
    authorizeAndConsume: consume,
  });
  expect(await rotated.consumeHashes(token, { sessionHash, identity })).toBe(false);
  expect(consume).not.toHaveBeenCalled();
});

it('supports a 1024-byte folder and maximum-length Unicode actor scope', async () => {
  const part = '界'.repeat(256);
  const maxActor = {
    tenantId: part,
    userId: part,
    sessionId: part,
    projectId: part,
    conversationId: part,
    surface: 'ai' as const,
  };
  const maxIdentity = { ...identity, mailboxId: 'm'.repeat(256), folder: 'f'.repeat(1024) };
  const service = createPrivateDraftReadScopedGrantService({
    key: Buffer.alloc(32, 9),
    lifetimeMs: 1000,
    authorizeAndArm: async () => true,
    authorizeAndConsume: async () => true,
  });
  const token = await service.issue(maxActor, { cookie: 'cookie=owner', identity: maxIdentity });
  expect(token.length).toBeLessThanOrEqual(6144);
  expect(await service.consumeHashes(token, { sessionHash, identity: maxIdentity })).toBe(true);
  await expect(
    service.issue(maxActor, {
      cookie: 'cookie=owner',
      identity: { ...maxIdentity, folder: '界'.repeat(342) },
    }),
  ).rejects.toThrow();
});

it.each(['\\'.repeat(256), '"'.repeat(256), '😀'.repeat(128)])(
  'keeps maximum escaped and non-BMP scope within the token bound',
  async (part) => {
    const maxActor = {
      tenantId: part,
      userId: part,
      sessionId: part,
      projectId: part,
      conversationId: part,
      surface: 'ai' as const,
    };
    const maxIdentity = { ...identity, mailboxId: 'm'.repeat(256), folder: 'f'.repeat(1024) };
    const service = createPrivateDraftReadScopedGrantService({
      key: Buffer.alloc(32, 9),
      lifetimeMs: 1000,
      authorizeAndArm: async () => true,
      authorizeAndConsume: async () => true,
    });
    const token = await service.issue(maxActor, { cookie: 'cookie=owner', identity: maxIdentity });
    expect(token.length).toBeLessThanOrEqual(6144);
    expect(await service.consumeHashes(token, { sessionHash, identity: maxIdentity })).toBe(true);
  },
);

it('preserves legitimate whitespace in a folder name', async () => {
  const f = setup();
  const spaced = { ...identity, folder: ' Drafts ' };
  const token = await f.service.issue(actor, { cookie: 'cookie=owner', identity: spaced });
  expect(await f.service.consumeHashes(token, { sessionHash, identity: spaced })).toBe(true);
});
