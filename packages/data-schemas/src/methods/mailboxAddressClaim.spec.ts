import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  canonicalizeMailboxAddress,
  createMailboxAddressClaimMethods,
  MailboxAddressClaimUnavailableError,
} from './mailboxAddressClaim';
import { createMailboxAddressClaimModel } from '~/models/mailboxAddressClaim';
import { tenantStorage } from '~/config/tenantContext';

const tenantA = 'mailbox-claim-tenant-a';
const tenantB = 'mailbox-claim-tenant-b';

describe('mailbox address claim methods', () => {
  let mongoServer: MongoMemoryServer;
  let model: ReturnType<typeof createMailboxAddressClaimModel>;
  let methods: ReturnType<typeof createMailboxAddressClaimMethods>;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    model = createMailboxAddressClaimModel(mongoose);
    methods = createMailboxAddressClaimMethods(mongoose);
    await model.init();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
    delete mongoose.models.MailboxAddressClaim;
  });

  beforeEach(async () => {
    await tenantStorage.run({ tenantId: tenantA }, () => model.deleteMany({}).exec());
    await tenantStorage.run({ tenantId: tenantB }, () => model.deleteMany({}).exec());
  });

  it('allows only one concurrent company/private claim for the same tenant and address', async () => {
    const outcomes = await tenantStorage.run({ tenantId: tenantA }, () =>
      Promise.all([
        methods.claimMailboxAddress({
          tenantId: tenantA,
          emailAddress: 'shared@example.com',
          mailboxType: 'company',
          mailboxId: 'company-mailbox-1',
        }),
        methods.claimMailboxAddress({
          tenantId: tenantA,
          emailAddress: 'shared@example.com',
          mailboxType: 'private',
          mailboxId: 'private-mailbox-1',
          ownerUserId: 'user-1',
        }),
      ]),
    );

    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['claimed', 'conflict']);
    const claims = await tenantStorage.run({ tenantId: tenantA }, () =>
      model.find({}).lean().exec(),
    );
    expect(claims).toHaveLength(1);
  });

  it('normalizes only surrounding whitespace and case, and reports an exact retry as already claimed', async () => {
    const first = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.claimMailboxAddress({
        tenantId: tenantA,
        emailAddress: '  Owner@Example.com  ',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-1',
        ownerUserId: 'user-1',
      }),
    );
    const retry = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.claimMailboxAddress({
        tenantId: tenantA,
        emailAddress: 'owner@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-1',
        ownerUserId: 'user-1',
      }),
    );

    expect(first.kind).toBe('claimed');
    expect(retry).toMatchObject({
      kind: 'already_claimed',
      claim: { canonicalAddress: 'owner@example.com' },
    });
  });

  it('isolates identical addresses across tenants and distinguishes absence', async () => {
    await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.claimMailboxAddress({
        tenantId: tenantA,
        emailAddress: 'shared@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-a',
        ownerUserId: 'user-a',
      }),
    );
    const otherTenant = await tenantStorage.run({ tenantId: tenantB }, () =>
      methods.claimMailboxAddress({
        tenantId: tenantB,
        emailAddress: 'shared@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-b',
        ownerUserId: 'user-b',
      }),
    );
    const missing = await tenantStorage.run({ tenantId: tenantB }, () =>
      methods.findMailboxAddressClaim({ tenantId: tenantB, emailAddress: 'missing@example.com' }),
    );

    expect(otherTenant.kind).toBe('claimed');
    expect(missing).toEqual({ kind: 'not_found' });
  });

  it('requires the supplied tenant to match the verified request context', async () => {
    await expect(
      tenantStorage.run({ tenantId: tenantA }, () =>
        methods.claimMailboxAddress({
          tenantId: tenantB,
          emailAddress: 'shared@example.com',
          mailboxType: 'company',
          mailboxId: 'company-mailbox-1',
        }),
      ),
    ).rejects.toThrow('MAILBOX_ADDRESS_TENANT_MISMATCH');
    await expect(
      tenantStorage.run({ tenantId: tenantA }, () =>
        methods.findMailboxAddressClaim({
          tenantId: tenantB,
          emailAddress: 'shared@example.com',
        }),
      ),
    ).rejects.toThrow('MAILBOX_ADDRESS_TENANT_MISMATCH');
    await expect(
      tenantStorage.run({ tenantId: tenantA }, () =>
        methods.updateMailboxAddressClaimState({
          tenantId: tenantB,
          emailAddress: 'shared@example.com',
          mailboxType: 'private',
          mailboxId: 'private-mailbox-1',
          ownerUserId: 'user-1',
          expectedRevision: 1,
          state: 'disabled',
        }),
      ),
    ).rejects.toThrow('MAILBOX_ADDRESS_TENANT_MISMATCH');
    await expect(
      methods.claimMailboxAddress({
        tenantId: tenantA,
        emailAddress: 'shared@example.com',
        mailboxType: 'company',
        mailboxId: 'company-mailbox-1',
      }),
    ).rejects.toThrow('MAILBOX_ADDRESS_TENANT_CONTEXT_REQUIRED');
    const absent = await tenantStorage.run({ tenantId: tenantB }, () =>
      methods.findMailboxAddressClaim({ tenantId: tenantB, emailAddress: 'shared@example.com' }),
    );

    expect(absent).toEqual({ kind: 'not_found' });
  });

  it('requires a tenant, a mailbox identity, a private owner, and a valid address', async () => {
    await expect(
      tenantStorage.run({ tenantId: tenantA }, () =>
        methods.claimMailboxAddress({
          tenantId: tenantA,
          emailAddress: 'owner@example.com',
          mailboxType: 'private',
          mailboxId: 'private-mailbox-1',
        }),
      ),
    ).rejects.toThrow('MAILBOX_ADDRESS_PRIVATE_OWNER_REQUIRED');
    await expect(
      tenantStorage.run({ tenantId: tenantA }, () =>
        methods.claimMailboxAddress({
          tenantId: tenantA,
          emailAddress: 'not-an-address',
          mailboxType: 'company',
          mailboxId: 'company-mailbox-1',
        }),
      ),
    ).rejects.toThrow('MAILBOX_ADDRESS_INVALID');
    expect(() => canonicalizeMailboxAddress('owner@localhost')).toThrow('MAILBOX_ADDRESS_INVALID');
    expect(canonicalizeMailboxAddress(' Owner@Example.com ')).toBe('owner@example.com');
  });

  it('reclaims inactive private addresses only for the same owner', async () => {
    const created = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.claimMailboxAddress({
        tenantId: tenantA,
        emailAddress: 'owner@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-1',
        ownerUserId: 'user-1',
      }),
    );
    expect(created.kind).toBe('claimed');
    const disabled = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.updateMailboxAddressClaimState({
        tenantId: tenantA,
        emailAddress: 'owner@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-1',
        ownerUserId: 'user-1',
        expectedRevision: 1,
        state: 'disabled',
      }),
    );
    const retryWhileDisabled = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.claimMailboxAddress({
        tenantId: tenantA,
        emailAddress: 'owner@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-1',
        ownerUserId: 'user-1',
      }),
    );
    const stale = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.updateMailboxAddressClaimState({
        tenantId: tenantA,
        emailAddress: 'owner@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-1',
        ownerUserId: 'user-1',
        expectedRevision: 1,
        state: 'revoked',
      }),
    );
    const takeover = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.claimMailboxAddress({
        tenantId: tenantA,
        emailAddress: 'owner@example.com',
        mailboxType: 'private',
        mailboxId: 'private-mailbox-2',
        ownerUserId: 'user-2',
      }),
    );
    const retained = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.findMailboxAddressClaim({ tenantId: tenantA, emailAddress: 'owner@example.com' }),
    );

    expect(disabled).toMatchObject({ kind: 'updated', claim: { state: 'disabled', revision: 2 } });
    expect(retryWhileDisabled).toMatchObject({
      kind: 'claimed',
      claim: { state: 'active', revision: 3 },
    });
    expect(stale).toEqual({ kind: 'revision_conflict' });
    expect(takeover).toEqual({ kind: 'conflict' });
    expect(retained).toMatchObject({
      kind: 'found',
      claim: { mailboxId: 'private-mailbox-1', state: 'active', revision: 3 },
    });
  });

  it('fails closed on storage errors instead of treating them as absent claims', async () => {
    const indexFailure = jest
      .spyOn(model, 'listIndexes')
      .mockRejectedValueOnce(new Error('synthetic storage outage'));
    const isolatedMethods = createMailboxAddressClaimMethods(mongoose);

    await expect(
      tenantStorage.run({ tenantId: tenantA }, () =>
        isolatedMethods.claimMailboxAddress({
          tenantId: tenantA,
          emailAddress: 'owner@example.com',
          mailboxType: 'private',
          mailboxId: 'private-mailbox-1',
          ownerUserId: 'user-1',
        }),
      ),
    ).rejects.toBeInstanceOf(MailboxAddressClaimUnavailableError);

    indexFailure.mockRestore();
    const absent = await tenantStorage.run({ tenantId: tenantA }, () =>
      methods.findMailboxAddressClaim({ tenantId: tenantA, emailAddress: 'owner@example.com' }),
    );
    expect(absent).toEqual({ kind: 'not_found' });
  });

  it('fails closed when only a partial or sparse address index exists', async () => {
    const indexes = await model.collection.indexes();
    const addressIndex = indexes.find(
      (index) => index.key.tenantId === 1 && index.key.canonicalAddress === 1,
    );
    expect(addressIndex).toBeDefined();
    await model.collection.dropIndex(addressIndex!.name!);

    try {
      for (const options of [
        { unique: true, sparse: true },
        { unique: true, partialFilterExpression: { mailboxType: 'private' } },
      ]) {
        await model.collection.createIndex({ tenantId: 1, canonicalAddress: 1 }, options);
        const isolatedMethods = createMailboxAddressClaimMethods(mongoose);
        await expect(
          tenantStorage.run({ tenantId: tenantA }, () =>
            isolatedMethods.claimMailboxAddress({
              tenantId: tenantA,
              emailAddress: 'owner@example.com',
              mailboxType: 'private',
              mailboxId: 'private-mailbox-1',
              ownerUserId: 'user-1',
            }),
          ),
        ).rejects.toBeInstanceOf(MailboxAddressClaimUnavailableError);
        await model.collection.dropIndex('tenantId_1_canonicalAddress_1');
      }
    } finally {
      await model.collection.dropIndex('tenantId_1_canonicalAddress_1').catch(() => undefined);
      await model.collection.createIndex({ tenantId: 1, canonicalAddress: 1 }, { unique: true });
    }
  });
});
