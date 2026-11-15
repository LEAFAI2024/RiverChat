import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateMailboxModel } from '~/models/privateMailbox';
import { createPrivateMailboxMethods } from './privateMailbox';
import { tenantStorage } from '~/config/tenantContext';

const owner = { tenantId: 'tenant-a', userId: 'owner' };
const ciphertext = 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA';

describe('private mailbox repository', () => {
  let server: MongoMemoryServer;
  let model: ReturnType<typeof createPrivateMailboxModel>;
  let methods: ReturnType<typeof createPrivateMailboxMethods>;
  const verifyCredential = jest.fn().mockResolvedValue(true);

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    model = createPrivateMailboxModel(mongoose);
    await model.init();
    methods = createPrivateMailboxMethods(mongoose, verifyCredential);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
    delete mongoose.models.PrivateMailbox;
  });

  beforeEach(async () => {
    verifyCredential.mockReset().mockResolvedValue(true);
    await model.deleteMany({});
  });

  it('persists the review choice only for the owner and connected mailbox', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const other = { ...owner, userId: 'other' };
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, async () => {
      await methods.create(owner, {
        id,
        emailAddress: 'owner@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      });
      expect(await methods.readReviewMode(owner, id)).toBe('risk_policy');
      expect(await methods.writeReviewMode(owner, id, 'manual_review')).toBe(true);
      expect(await methods.readReviewMode(owner, id)).toBe('manual_review');
      expect((await methods.find(owner, id))?.revision).toBe(1);
    });
    await tenantStorage.run({ tenantId: other.tenantId, userId: other.userId }, async () => {
      expect(await methods.readReviewMode(other, id)).toBeNull();
      expect(await methods.writeReviewMode(other, id, 'risk_policy')).toBe(false);
    });
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, async () => {
      expect(await methods.readReviewMode(owner, id)).toBe('manual_review');
      expect(await methods.writeReviewMode(owner, id, 'risk_policy')).toBe(true);
      expect(await methods.readReviewMode(owner, id)).toBe('risk_policy');
    });
  });

  it('stores only sealed credentials and never includes them in mailbox identity', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const created = await tenantStorage.run(
      { tenantId: owner.tenantId, userId: owner.userId },
      () =>
        methods.create(owner, {
          id,
          emailAddress: 'Owner@example.com',
          authMode: 'password',
          sealedCredential: ciphertext,
        }),
    );
    expect(created).toMatchObject({
      id,
      tenantId: owner.tenantId,
      ownerUserId: owner.userId,
      emailAddress: 'owner@example.com',
      revision: 1,
    });
    expect(created).not.toHaveProperty('sealedCredential');
    const normalQuery = await tenantStorage.run(
      { tenantId: owner.tenantId, userId: owner.userId },
      () => model.findById(id).lean(),
    );
    expect(normalQuery).not.toHaveProperty('sealedCredential');
    const secret = await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      methods.readCredential(owner, id, 1),
    );
    expect(secret).toEqual({
      emailAddress: 'owner@example.com',
      authMode: 'password',
      sealedCredential: ciphertext,
      revision: 1,
    });
  });

  it('blocks other users and tenants from identity and credentials', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      methods.create(owner, {
        id,
        emailAddress: 'owner@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      }),
    );
    const other = { ...owner, userId: 'other' };
    expect(
      await tenantStorage.run({ tenantId: other.tenantId, userId: other.userId }, () =>
        methods.find(other, id),
      ),
    ).toBeNull();
    expect(
      await tenantStorage.run({ tenantId: other.tenantId, userId: other.userId }, () =>
        methods.readCredential(other, id, 1),
      ),
    ).toBeNull();
    const foreign = { ...owner, tenantId: 'tenant-b' };
    expect(
      await tenantStorage.run({ tenantId: foreign.tenantId, userId: foreign.userId }, () =>
        methods.find(foreign, id),
      ),
    ).toBeNull();
    expect(
      await tenantStorage.run({ tenantId: foreign.tenantId, userId: foreign.userId }, () =>
        methods.readCredential(foreign, id, 1),
      ),
    ).toBeNull();
  });

  it('lists only active summaries for the verified owner and never includes sealed credentials', async () => {
    const ownerId = new mongoose.Types.ObjectId().toString();
    const otherId = new mongoose.Types.ObjectId().toString();
    const revokedId = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, async () => {
      await methods.create(owner, {
        id: ownerId,
        emailAddress: 'owner@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      });
      await tenantStorage.run({ tenantId: owner.tenantId, userId: 'other' }, () =>
        methods.create(
          { ...owner, userId: 'other' },
          {
            id: otherId,
            emailAddress: 'other@example.com',
            authMode: 'password',
            sealedCredential: ciphertext,
          },
        ),
      );
      await methods.create(owner, {
        id: revokedId,
        emailAddress: 'revoked@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      });
      await methods.revoke(owner, revokedId, 1);
    });
    const listed = await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      methods.list(owner),
    );
    expect(listed).toEqual([
      expect.objectContaining({ id: ownerId, emailAddress: 'owner@example.com', active: true }),
    ]);
    expect(JSON.stringify(listed)).not.toContain(ciphertext);
    await expect(methods.list(owner)).rejects.toThrow('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
  });

  it('requires matching authenticated tenant and owner context, including when strict mode is off', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const input = {
      id,
      emailAddress: 'owner@example.com',
      authMode: 'password' as const,
      sealedCredential: ciphertext,
    };
    await expect(methods.create(owner, input)).rejects.toThrow('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
    await expect(
      tenantStorage.run({ tenantId: owner.tenantId }, () => methods.create(owner, input)),
    ).rejects.toThrow('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
    await expect(
      tenantStorage.run({ tenantId: owner.tenantId, userId: 'other' }, () =>
        methods.create(owner, input),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
    await expect(
      tenantStorage.run({ tenantId: 'tenant-b', userId: owner.userId }, () =>
        methods.create(owner, input),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
    await expect(
      tenantStorage.run({ tenantId: '__SYSTEM__', userId: owner.userId }, () =>
        methods.create(owner, input),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
    const wrongOwner = { tenantId: owner.tenantId, userId: 'other' };
    const operations: Array<() => Promise<unknown>> = [
      () => methods.find(owner, id),
      () => methods.readCredential(owner, id, 1),
      () => methods.replaceCredential(owner, id, 1, ciphertext),
      () => methods.revoke(owner, id, 1),
    ];
    for (const operation of operations) {
      await expect(tenantStorage.run(wrongOwner, operation)).rejects.toThrow(
        'PRIVATE_MAILBOX_CONTEXT_MISMATCH',
      );
    }
    expect(verifyCredential).not.toHaveBeenCalled();
    expect(
      await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        model.countDocuments({}),
      ),
    ).toBe(0);
  });

  it('increments revision on secret replacement and revocation removes the saved ciphertext', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      methods.create(owner, {
        id,
        emailAddress: 'owner@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      }),
    );
    const replacement = 'v1.bm9uY2U.dGFn.bmV3';
    const updated = await tenantStorage.run(
      { tenantId: owner.tenantId, userId: owner.userId },
      () => methods.replaceCredential(owner, id, 1, replacement),
    );
    expect(updated?.revision).toBe(2);
    expect(
      await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.readCredential(owner, id, 1),
      ),
    ).toBeNull();
    expect(
      await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.revoke(owner, id, 1),
      ),
    ).toBe(false);
    expect(
      await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.revoke(owner, id, 2),
      ),
    ).toBe(true);
    expect(
      await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.find(owner, id),
      ),
    ).toBeNull();
    const stored = await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      model.findById(id).select('+sealedCredential').lean(),
    );
    expect(stored?.sealedCredential).toBeUndefined();
  });

  it('redeems a sign-in ticket once and rejects expired or superseded tickets', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      methods.create(owner, {
        id,
        emailAddress: 'owner@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      }),
    );
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const now = new Date();
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, async () => {
      await expect(
        methods.issueSignInTicket(owner, id, 1, hashA, new Date(now.getTime() + 60_000)),
      ).resolves.toBe(true);
      await expect(
        methods.issueSignInTicket(owner, id, 1, hashB, new Date(now.getTime() + 60_000)),
      ).resolves.toBe(true);
    });
    await expect(methods.consumeSignInTicket(id, hashA, now)).resolves.toBeNull();
    const [first, replay] = await Promise.all([
      methods.consumeSignInTicket(id, hashB, now),
      methods.consumeSignInTicket(id, hashB, now),
    ]);
    expect([first, replay].filter(Boolean)).toHaveLength(1);
    expect(first ?? replay).toMatchObject({
      id,
      tenantId: owner.tenantId,
      ownerUserId: owner.userId,
      emailAddress: 'owner@example.com',
      sealedCredential: ciphertext,
      active: true,
    });

    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      model.updateOne(
        { _id: id },
        { $set: { signInTicketHash: hashA, signInTicketExpiresAt: new Date(now.getTime() - 1) } },
      ),
    );
    await expect(methods.consumeSignInTicket(id, hashA, now)).resolves.toBeNull();
  });

  it('invalidates a pending sign-in ticket when mailbox credentials change', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, async () => {
      await methods.create(owner, {
        id,
        emailAddress: 'owner@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      });
      await methods.issueSignInTicket(owner, id, 1, 'c'.repeat(64), new Date(Date.now() + 60_000));
      await methods.replaceCredential(owner, id, 1, 'v1.bm9uY2U.dGFn.bmV3');
    });
    await expect(methods.consumeSignInTicket(id, 'c'.repeat(64), new Date())).resolves.toBeNull();
  });

  it('rejects plaintext credential input', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    await expect(
      tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.create(owner, {
          id,
          emailAddress: 'owner@example.com',
          authMode: 'password',
          sealedCredential: 'plaintext',
        }),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_CREDENTIAL_INVALID');
  });

  it('rejects forged or wrong-owner ciphertext before writing', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    verifyCredential.mockResolvedValue(false);
    await expect(
      tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.create(owner, {
          id,
          emailAddress: 'owner@example.com',
          authMode: 'password',
          sealedCredential: ciphertext,
        }),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_CREDENTIAL_INVALID');
    expect(
      await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        model.countDocuments({}),
      ),
    ).toBe(0);
    expect(verifyCredential).toHaveBeenCalledWith(owner, id, ciphertext);
  });

  it('does not register one active private mailbox to two owners in the same tenant', async () => {
    const first = new mongoose.Types.ObjectId().toString();
    const second = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      methods.create(owner, {
        id: first,
        emailAddress: 'owner@example.com',
        authMode: 'password',
        sealedCredential: ciphertext,
      }),
    );
    await expect(
      tenantStorage.run({ tenantId: owner.tenantId, userId: 'other' }, () =>
        methods.create(
          { ...owner, userId: 'other' },
          {
            id: second,
            emailAddress: 'OWNER@example.com',
            authMode: 'password',
            sealedCredential: ciphertext,
          },
        ),
      ),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
