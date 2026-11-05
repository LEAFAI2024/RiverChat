import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { ClaimMailboxAddressInput } from '~/types/mailboxAddressClaim';
import { createMailboxAddressClaimModel } from '~/models/mailboxAddressClaim';
import { createMailboxAddressClaimMethods } from './mailboxAddressClaim';
import { createClaimedMailboxWriter } from './mailboxClaimWrite';
import { tenantStorage } from '~/config/tenantContext';

const company = {
  tenantId: 'tenant-a',
  emailAddress: 'Shared@example.test',
  mailboxType: 'company' as const,
  mailboxId: 'company-a',
};
const personal = {
  tenantId: 'tenant-a',
  emailAddress: 'shared@example.test',
  mailboxType: 'private' as const,
  mailboxId: 'private-a',
  ownerUserId: 'user-a',
};

describe('claim-first mailbox writer', () => {
  let mongo: MongoMemoryServer;
  let model: ReturnType<typeof createMailboxAddressClaimModel>;
  let methods: ReturnType<typeof createMailboxAddressClaimMethods>;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    model = createMailboxAddressClaimModel(mongoose);
    methods = createMailboxAddressClaimMethods(mongoose);
    await model.init();
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
    delete mongoose.models.MailboxAddressClaim;
  });
  beforeEach(async () => {
    await tenantStorage.run({ tenantId: company.tenantId }, () => model.deleteMany({}).exec());
  });

  it('allows only the reserved company or private mailbox to write under concurrent requests', async () => {
    const write = jest.fn(async (input: ClaimMailboxAddressInput) => ({ id: input.mailboxId }));
    const writer = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: methods.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write,
    });
    const results = await tenantStorage.run({ tenantId: company.tenantId }, () =>
      Promise.all([writer(company), writer(personal)]),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, code: 'MAILBOX_ADDRESS_CONFLICT' },
    ]);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('retains a reservation after a failed write and permits the same mailbox to retry', async () => {
    const write = jest
      .fn()
      .mockRejectedValueOnce(new Error('synthetic storage failure'))
      .mockResolvedValue({ id: company.mailboxId });
    const writer = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: methods.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write,
    });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(company)),
    ).rejects.toThrow('synthetic storage failure');
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(personal)),
    ).resolves.toEqual({ ok: false, code: 'MAILBOX_ADDRESS_CONFLICT' });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(company)),
    ).resolves.toEqual({ ok: true, value: { id: company.mailboxId } });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('returns a verified existing result without repeating the write', async () => {
    const write = jest.fn().mockResolvedValue({ id: company.mailboxId });
    const reconcile = jest
      .fn()
      .mockResolvedValue({ kind: 'matching', value: { id: company.mailboxId } });
    const writer = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: methods.claimMailboxAddress,
      reconcile,
      write,
    });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(company)),
    ).resolves.toEqual({ ok: true, value: { id: company.mailboxId } });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(company)),
    ).resolves.toEqual({ ok: true, value: { id: company.mailboxId } });
    expect(write).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('does not write when cutover is not ready or the claim is inactive', async () => {
    const write = jest.fn();
    const blocked = createClaimedMailboxWriter({
      withCutoverFence: async () => {
        throw new Error('CUTOVER_NOT_READY');
      },
      claim: methods.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write,
    });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => blocked(company)),
    ).rejects.toThrow('CUTOVER_NOT_READY');
    const initial = await tenantStorage.run({ tenantId: company.tenantId }, () =>
      methods.claimMailboxAddress(company),
    );
    if (initial.kind !== 'claimed') throw new Error('Synthetic claim not created');
    await tenantStorage.run({ tenantId: company.tenantId }, () =>
      methods.updateMailboxAddressClaimState({
        ...company,
        expectedRevision: initial.claim.revision,
        state: 'disabled',
      }),
    );
    const inactiveClaim = await tenantStorage.run({ tenantId: company.tenantId }, () =>
      methods.findMailboxAddressClaim({
        tenantId: company.tenantId,
        emailAddress: company.emailAddress,
      }),
    );
    if (inactiveClaim.kind !== 'found') throw new Error('Inactive claim was not retained');
    const writer = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: async () => ({ kind: 'claimed', claim: inactiveClaim.claim }),
      reconcile: async () => ({ kind: 'retryable' as const }),
      write,
    });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(company)),
    ).resolves.toEqual({ ok: false, code: 'MAILBOX_ADDRESS_INACTIVE' });
    expect(write).not.toHaveBeenCalled();
  });

  it('fails closed on an unavailable claim store before attempting a mailbox write', async () => {
    const write = jest.fn();
    const writer = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: async () => {
        throw new Error('synthetic claim storage unavailable');
      },
      reconcile: async () => ({ kind: 'conflict' as const }),
      write,
    });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(company)),
    ).rejects.toThrow('synthetic claim storage unavailable');
    expect(write).not.toHaveBeenCalled();
  });

  it('reports a failed revision CAS as a conflict and retains the reservation', async () => {
    const writer = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: methods.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write: async () => null,
    });
    await expect(
      tenantStorage.run({ tenantId: company.tenantId }, () => writer(company)),
    ).resolves.toEqual({ ok: false, code: 'MAILBOX_WRITE_CONFLICT' });
    const claim = await tenantStorage.run({ tenantId: company.tenantId }, () =>
      methods.claimMailboxAddress(personal),
    );
    expect(claim).toEqual({ kind: 'conflict' });
  });
});
