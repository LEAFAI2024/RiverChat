import { createPrivateEmailSendGrantService } from './sendGrant';

const reservation = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  operationId: '11111111-1111-4111-8111-111111111111',
  attemptId: '22222222-2222-4222-8222-222222222222',
  digest: 'b'.repeat(64),
};
const hashes = {
  mimeHash: 'c'.repeat(64),
  sessionHash: 'd'.repeat(64),
  envelopeHash: 'e'.repeat(64),
};
function setup() {
  const arm = jest.fn().mockResolvedValue(undefined);
  const consume = jest.fn().mockResolvedValue(true);
  const authorizeCurrent = jest.fn().mockResolvedValue(true);
  const runAsOwner = jest.fn(async (_reservation, fn) => fn());
  return {
    arm,
    consume,
    authorizeCurrent,
    runAsOwner,
    grant: createPrivateEmailSendGrantService({
      key: Buffer.alloc(32, 7),
      lifetimeMs: 60_000,
      arm,
      consume,
      authorizeCurrent,
      runAsOwner,
    }),
  };
}
it('binds the encrypted grant to the durable reservation and fresh authorization', async () => {
  const f = setup();
  const token = await f.grant.issue(reservation, hashes);
  expect(token).not.toContain('owner');
  await expect(
    f.grant.consumeHashes(token, { ...hashes, operationId: reservation.operationId }),
  ).resolves.toBe(true);
  expect(f.authorizeCurrent).toHaveBeenCalledWith(reservation);
  expect(f.consume).toHaveBeenCalledWith(reservation, f.arm.mock.calls[0][1]);
});
it.each(['mimeHash', 'sessionHash', 'envelopeHash'] as const)(
  'rejects a changed %s before tenant execution',
  async (field) => {
    const f = setup();
    const token = await f.grant.issue(reservation, hashes);
    f.runAsOwner.mockClear();
    await expect(
      f.grant.consumeHashes(token, {
        ...hashes,
        [field]: 'f'.repeat(64),
        operationId: reservation.operationId,
      }),
    ).resolves.toBe(false);
    expect(f.runAsOwner).not.toHaveBeenCalled();
  },
);
it('rejects tampered tokens and revocation without consuming', async () => {
  const f = setup();
  const token = await f.grant.issue(reservation, hashes);
  const bindings = { ...hashes, operationId: reservation.operationId };
  const bytes = Buffer.from(token, 'base64url');
  bytes[30] ^= 1;
  await expect(f.grant.consumeHashes(bytes.toString('base64url'), bindings)).resolves.toBe(false);
  f.authorizeCurrent.mockResolvedValue(false);
  await expect(f.grant.consumeHashes(token, bindings)).resolves.toBe(false);
  expect(f.consume).not.toHaveBeenCalled();
});
it('preserves durable consumer rejection and outages', async () => {
  const f = setup();
  const token = await f.grant.issue(reservation, hashes);
  const bindings = { ...hashes, operationId: reservation.operationId };
  f.consume.mockResolvedValue(false);
  await expect(f.grant.consumeHashes(token, bindings)).resolves.toBe(false);
  f.consume.mockRejectedValue(new Error('database unavailable'));
  await expect(f.grant.consumeHashes(token, bindings)).rejects.toThrow('database unavailable');
});

it('holds the review preference fence across authorization and the one-use grant consume', async () => {
  let locked = false;
  const grant = createPrivateEmailSendGrantService({
    key: Buffer.alloc(32, 7),
    lifetimeMs: 60_000,
    arm: async () => {},
    runAsOwner: async (_reservation, fn) => fn(),
    withReviewFence: async (_reservation, fn) => {
      locked = true;
      try {
        return await fn();
      } finally {
        locked = false;
      }
    },
    authorizeCurrent: async () => locked,
    consume: async () => locked,
  });
  const token = await grant.issue(reservation, hashes);
  await expect(
    grant.consumeHashes(token, { ...hashes, operationId: reservation.operationId }),
  ).resolves.toBe(true);
  expect(locked).toBe(false);
});
