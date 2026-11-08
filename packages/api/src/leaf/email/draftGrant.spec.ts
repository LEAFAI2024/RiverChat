import { createPrivateDraftGrantService } from './draftGrant';

const reservation = {
  tenantId: 'tenant-a',
  userId: 'user-a',
  sessionId: 'a'.repeat(64),
  projectId: 'project-a',
  conversationId: 'conversation-a',
  mailboxId: 'mailbox-a',
  mailboxRevision: 1,
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  attemptId: 'b63eddac-25cd-4246-8752-28617b02eff9',
  digest: 'a'.repeat(64),
};
const input = {
  mime: Buffer.from('synthetic draft'),
  cookie: 'roundcube_sessid=synthetic',
  operation: 'create' as const,
};

function fixture(key = Buffer.alloc(32, 9)) {
  let armed: unknown;
  let allowed = true;
  const arm = jest.fn(async (_reservation: unknown, grant: unknown) => {
    armed = grant;
  });
  const authorizeAndConsume = jest.fn(async (_reservation: unknown, grant: unknown) => {
    if (!allowed) return false;
    if (JSON.stringify(armed) !== JSON.stringify(grant)) return false;
    armed = undefined;
    return true;
  });
  const readFileBindings = jest.fn().mockResolvedValue([]);
  const runAsOwner = jest.fn(async (_reservation, fn) => fn());
  const service = createPrivateDraftGrantService({
    key,
    lifetimeMs: 30_000,
    arm,
    readFileBindings,
    authorizeAndConsume,
    runAsOwner,
  });
  return {
    service,
    arm,
    readFileBindings,
    authorizeAndConsume,
    runAsOwner,
    revoke: () => {
      allowed = false;
    },
  };
}

it('binds a grant to its signed reservation, contents and session and consumes it once', async () => {
  const f = fixture();
  const token = await f.service.issue(reservation, input);
  expect(Buffer.from(token, 'base64url').toString('utf8')).not.toContain(reservation.sessionId);
  expect(f.arm).toHaveBeenCalledWith(
    reservation,
    expect.objectContaining({
      ticketHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      mimeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      sessionHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    }),
  );
  await expect(
    f.service.consume(token, { ...input, mime: Buffer.from('different') }),
  ).resolves.toBe(false);
  await expect(f.service.consume(token, { ...input, cookie: 'other' })).resolves.toBe(false);
  const altered = (token[0] === 'A' ? 'B' : 'A') + token.slice(1);
  await expect(f.service.consume(altered, input)).resolves.toBe(false);
  for (const offset of [0, 12, 28]) {
    const bytes = Buffer.from(token, 'base64url');
    bytes[offset] ^= 1;
    await expect(f.service.consume(bytes.toString('base64url'), input)).resolves.toBe(false);
  }
  await expect(f.service.consume(`${token}=`, input)).resolves.toBe(false);
  await expect(fixture(Buffer.alloc(32, 8)).service.consume(token, input)).resolves.toBe(false);
  expect(f.authorizeAndConsume).not.toHaveBeenCalled();
  await expect(f.service.consume(token, input)).resolves.toBe(true);
  await expect(f.service.consume(token, input)).resolves.toBe(false);
  expect(f.authorizeAndConsume).toHaveBeenCalledWith(reservation, expect.any(Object), []);
});

it('rechecks access before consuming, and rejects malformed or expired proofs', async () => {
  const f = fixture();
  const token = await f.service.issue(reservation, input);
  f.revoke();
  await expect(f.service.consume(token, input)).resolves.toBe(false);
  expect(f.authorizeAndConsume).toHaveBeenCalledTimes(1);
  await expect(f.service.consume('invalid', input)).resolves.toBe(false);
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
  try {
    await expect(f.service.consume(token, input)).resolves.toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it('fails closed on invalid keys, scope, inputs and journal failure', async () => {
  const f = fixture();
  await expect(f.service.issue({ ...reservation, projectId: '' }, input)).rejects.toThrow();
  await expect(f.service.issue(reservation, { ...input, cookie: 'x\r\ny' })).rejects.toThrow(
    'EMAIL_DRAFT_GRANT_INVALID',
  );
  f.arm.mockRejectedValueOnce(new Error('store unavailable'));
  await expect(f.service.issue(reservation, input)).rejects.toThrow('store unavailable');
  expect(() =>
    createPrivateDraftGrantService({
      key: Buffer.alloc(1),
      lifetimeMs: 30_000,
      arm: f.arm,
      readFileBindings: f.readFileBindings,
      authorizeAndConsume: f.authorizeAndConsume,
      runAsOwner: f.runAsOwner,
    }),
  ).toThrow('EMAIL_DRAFT_GRANT_CONFIGURATION_INVALID');
});

it('requires valid journal file bindings before the final authorization callback', async () => {
  const f = fixture();
  const token = await f.service.issue(reservation, input);
  f.readFileBindings
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([{ fileId: 'x', version: 'v', sha256: 'bad', size: 1 }]);
  await expect(f.service.consume(token, input)).resolves.toBe(false);
  await expect(f.service.consume(token, input)).resolves.toBe(false);
  expect(f.authorizeAndConsume).not.toHaveBeenCalled();
  f.readFileBindings.mockResolvedValueOnce([
    { fileId: 'x', version: 'v', sha256: 'b'.repeat(64), size: 1 },
  ]);
  await expect(f.service.consume(token, input)).resolves.toBe(true);
  expect(f.authorizeAndConsume).toHaveBeenCalledWith(reservation, expect.any(Object), [
    { fileId: 'x', version: 'v', sha256: 'b'.repeat(64), size: 1 },
  ]);
});

it('binds update grants to the exact prior UID independent of object key order', async () => {
  const f = fixture();
  const previous = { uid: 7, uidValidity: 42 };
  const update = { ...input, operation: 'update' as const, previous };
  const updateReservation = { ...reservation, previous };
  const token = await f.service.issue(updateReservation, update);
  await expect(
    f.service.consume(token, { ...update, previous: { uid: 7, uidValidity: 43 } }),
  ).resolves.toBe(false);
  await expect(
    f.service.consume(token, { ...update, previous: { uidValidity: 42, uid: 7 } }),
  ).resolves.toBe(true);
  await expect(
    f.service.issue({ ...reservation, previous: { uid: 8, uidValidity: 42 } }, update),
  ).rejects.toThrow('EMAIL_DRAFT_GRANT_INVALID');
});
