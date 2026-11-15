import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { ClaimMailboxAddressInput } from '~/types/mailboxAddressClaim';
import {
  createGuardedPrivateMailboxMethods,
  guardPrivateMailboxWrites,
} from './privateMailboxGuard';
import { createMailboxClaimCutover, createMailboxClaimMigration } from './mailboxMigration';
import { createMailboxWriteBlocker, createMailboxWriteFence } from './mailboxWriteFence';
import { createMailboxAddressClaimModel } from '~/models/mailboxAddressClaim';
import { createMailboxWriteFenceModel } from '~/models/mailboxWriteFence';
import { createMailboxAddressClaimMethods } from './mailboxAddressClaim';
import { createCompanyMailboxModel } from '~/models/companyMailbox';
import { createPrivateMailboxModel } from '~/models/privateMailbox';
import { guardCompanyMailboxWrites } from './companyMailboxGuard';
import { createClaimedMailboxWriter } from './mailboxClaimWrite';
import { createPrivateMailboxMethods } from './privateMailbox';
import { createCompanyMailboxMethods } from './companyMailbox';
import { tenantStorage } from '~/config/tenantContext';

describe('claim-first writes with real synthetic mailbox repositories', () => {
  let mongo: MongoMemoryServer;
  let claimModel: ReturnType<typeof createMailboxAddressClaimModel>;
  let companyModel: ReturnType<typeof createCompanyMailboxModel>;
  let privateModel: ReturnType<typeof createPrivateMailboxModel>;
  let fenceModel: ReturnType<typeof createMailboxWriteFenceModel>;
  let claims: ReturnType<typeof createMailboxAddressClaimMethods>;
  let companies: ReturnType<typeof createCompanyMailboxMethods>;
  let privateMailboxes: ReturnType<typeof createPrivateMailboxMethods>;
  const tenantId = 'synthetic-tenant';
  const userId = new mongoose.Types.ObjectId().toString();
  const context = { tenantId, userId };
  const companyData = (id: string, emailAddress: string) => ({
    id,
    tenantId,
    displayName: 'Synthetic company',
    emailAddress,
    authUsername: emailAddress,
    encryptedAuthSecret: 'synthetic-encrypted',
    credentialPresent: true,
    connectionIdentity: {
      username: emailAddress,
      storageHost: 'mail.example.test',
      storagePort: 993,
      storageSecurity: 'ssl' as const,
    },
    connectionVerified: true,
    active: true,
    revision: 1,
    createdBy: userId,
    updatedBy: userId,
  });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    claimModel = createMailboxAddressClaimModel(mongoose);
    companyModel = createCompanyMailboxModel(mongoose);
    privateModel = createPrivateMailboxModel(mongoose);
    fenceModel = createMailboxWriteFenceModel(mongoose);
    await Promise.all([
      claimModel.init(),
      companyModel.init(),
      privateModel.init(),
      fenceModel.init(),
    ]);
    claims = createMailboxAddressClaimMethods(mongoose);
    companies = createCompanyMailboxMethods(mongoose);
    privateMailboxes = createPrivateMailboxMethods(mongoose, async () => true);
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
    delete mongoose.models.MailboxAddressClaim;
    delete mongoose.models.CompanyMailbox;
    delete mongoose.models.PrivateMailbox;
    delete mongoose.models.MailboxWriteFence;
  });
  beforeEach(async () => {
    await tenantStorage.run(context, async () => {
      await Promise.all([
        claimModel.deleteMany({}),
        companyModel.deleteMany({}),
        privateModel.deleteMany({}),
        fenceModel.deleteMany({}),
      ]);
    });
  });

  it('uses the persistent cutover fence around a real claim and mailbox write', async () => {
    await tenantStorage.run(context, () => fenceModel.create({ tenantId, state: 'ready' }));
    const writer = createClaimedMailboxWriter({
      withCutoverFence: createMailboxWriteFence(mongoose),
      claim: claims.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write: async (input) =>
        companies.createCompanyMailbox(companyData(input.mailboxId, input.emailAddress)),
    });
    const request = {
      tenantId,
      emailAddress: 'fenced@example.test',
      mailboxType: 'company' as const,
      mailboxId: new mongoose.Types.ObjectId().toString(),
    };
    const result = await tenantStorage.run(context, () => writer(request));
    expect(result.ok).toBe(true);
    await tenantStorage.run(context, () => createMailboxWriteBlocker(mongoose)(tenantId));
    await expect(
      tenantStorage.run(context, () =>
        writer({
          ...request,
          emailAddress: 'blocked@example.test',
          mailboxId: new mongoose.Types.ObjectId().toString(),
        }),
      ),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
    expect(await tenantStorage.run(context, () => companyModel.countDocuments({}))).toBe(1);
    expect(await tenantStorage.run(context, () => claimModel.countDocuments({}))).toBe(1);
  });

  it('guards the company write entry against private address collisions and blocks during cutover', async () => {
    const guarded = guardCompanyMailboxWrites(
      mongoose,
      companies,
      claims,
      createMailboxWriteFence(mongoose),
    );
    const id = new mongoose.Types.ObjectId().toString();
    const data = companyData(id, 'company@example.test');
    await expect(
      tenantStorage.run(context, () => guarded.createCompanyMailbox(data)),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
    await tenantStorage.run(context, () => fenceModel.create({ tenantId, state: 'ready' }));
    await tenantStorage.run(context, () =>
      claims.claimMailboxAddress({
        tenantId,
        emailAddress: 'private@example.test',
        mailboxType: 'private',
        mailboxId: new mongoose.Types.ObjectId().toString(),
        ownerUserId: userId,
      }),
    );
    const created = await tenantStorage.run(context, () => guarded.createCompanyMailbox(data));
    expect(created.id).toBe(id);
    const change = {
      id,
      tenantId,
      expectedRevision: 1,
      updatedBy: userId,
      fields: { emailAddress: 'private@example.test' },
    };
    await expect(
      tenantStorage.run(context, () => guarded.updateCompanyMailbox(change)),
    ).rejects.toThrow('COMPANY_MAILBOX_ADDRESS_CONFLICT');
    const updated = await tenantStorage.run(context, () =>
      guarded.updateCompanyMailbox({ ...change, fields: { displayName: 'Updated' } }),
    );
    expect(updated?.displayName).toBe('Updated');
    await tenantStorage.run(context, () => createMailboxWriteBlocker(mongoose)(tenantId));
    await expect(
      tenantStorage.run(context, () =>
        guarded.updateCompanyMailbox({ ...change, expectedRevision: 2 }),
      ),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
  });

  it('releases a company reservation after a confirmed failed insert and allows a safe retry', async () => {
    await tenantStorage.run(context, () => fenceModel.create({ tenantId, state: 'ready' }));
    const failingMethods = {
      ...companies,
      createCompanyMailbox: jest
        .fn(companies.createCompanyMailbox)
        .mockRejectedValueOnce(new Error('synthetic rejected insert')),
    };
    const guarded = guardCompanyMailboxWrites(
      mongoose,
      failingMethods,
      claims,
      createMailboxWriteFence(mongoose),
    );
    const firstId = new mongoose.Types.ObjectId().toString();
    await expect(
      tenantStorage.run(context, () =>
        guarded.createCompanyMailbox(companyData(firstId, 'retry-company@example.test')),
      ),
    ).rejects.toThrow('synthetic rejected insert');
    const released = await tenantStorage.run(context, () =>
      claims.findMailboxAddressClaim({ tenantId, emailAddress: 'retry-company@example.test' }),
    );
    expect(released).toMatchObject({
      kind: 'found',
      claim: { state: 'disabled', mailboxId: firstId },
    });

    const retry = await tenantStorage.run(context, () =>
      guarded.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'retry-company@example.test'),
      ),
    );
    expect(retry.emailAddress).toBe('retry-company@example.test');
    expect(
      await tenantStorage.run(context, () =>
        companyModel.countDocuments({ emailAddress: retry.emailAddress }),
      ),
    ).toBe(1);
  });

  it('retires the previous company address after rename and frees a CAS-failed reservation', async () => {
    await tenantStorage.run(context, () => fenceModel.create({ tenantId, state: 'ready' }));
    const guarded = guardCompanyMailboxWrites(
      mongoose,
      companies,
      claims,
      createMailboxWriteFence(mongoose),
    );
    const id = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run(context, () =>
      guarded.createCompanyMailbox(companyData(id, 'before-rename@example.test')),
    );
    const renamed = await tenantStorage.run(context, () =>
      guarded.updateCompanyMailbox({
        id,
        tenantId,
        expectedRevision: 1,
        updatedBy: userId,
        fields: { emailAddress: 'after-rename@example.test' },
      }),
    );
    expect(renamed?.emailAddress).toBe('after-rename@example.test');
    const oldClaim = await tenantStorage.run(context, () =>
      claims.findMailboxAddressClaim({ tenantId, emailAddress: 'before-rename@example.test' }),
    );
    const newClaim = await tenantStorage.run(context, () =>
      claims.findMailboxAddressClaim({ tenantId, emailAddress: 'after-rename@example.test' }),
    );
    expect(oldClaim).toMatchObject({ kind: 'found', claim: { state: 'disabled' } });
    expect(newClaim).toMatchObject({ kind: 'found', claim: { state: 'active', mailboxId: id } });

    const stale = await tenantStorage.run(context, () =>
      guarded.updateCompanyMailbox({
        id,
        tenantId,
        expectedRevision: 1,
        updatedBy: userId,
        fields: { emailAddress: 'unused-after-cas@example.test' },
      }),
    );
    expect(stale).toBeNull();
    const reusable = await tenantStorage.run(context, () =>
      claims.claimMailboxAddress({
        tenantId,
        emailAddress: 'unused-after-cas@example.test',
        mailboxType: 'company',
        mailboxId: new mongoose.Types.ObjectId().toString(),
      }),
    );
    expect(reusable.kind).toBe('claimed');

    const failingUpdate = jest.fn(companies.updateCompanyMailbox).mockResolvedValueOnce(null);
    const compareAndSwapGuard = guardCompanyMailboxWrites(
      mongoose,
      { ...companies, updateCompanyMailbox: failingUpdate },
      claims,
      createMailboxWriteFence(mongoose),
    );
    const missedCasAddress = 'missed-cas@example.test';
    const missedCas = await tenantStorage.run(context, () =>
      compareAndSwapGuard.updateCompanyMailbox({
        id,
        tenantId,
        expectedRevision: 2,
        updatedBy: userId,
        fields: { emailAddress: missedCasAddress },
      }),
    );
    expect(missedCas).toBeNull();
    expect(
      await tenantStorage.run(context, () =>
        claims.findMailboxAddressClaim({ tenantId, emailAddress: missedCasAddress }),
      ),
    ).toMatchObject({ kind: 'found', claim: { state: 'disabled' } });
    await expect(
      tenantStorage.run(context, () =>
        claims.claimMailboxAddress({
          tenantId,
          emailAddress: missedCasAddress,
          mailboxType: 'company',
          mailboxId: new mongoose.Types.ObjectId().toString(),
        }),
      ),
    ).resolves.toMatchObject({ kind: 'claimed' });
  });

  it('plans and applies synthetic legacy inventory claims while the cutover fence is blocked', async () => {
    const companyId = new mongoose.Types.ObjectId().toString();
    const privateId = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run(context, async () => {
      await companies.createCompanyMailbox(companyData(companyId, 'legacy-company@example.test'));
      await privateMailboxes.create(context, {
        id: privateId,
        emailAddress: 'legacy-private@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      });
      await fenceModel.create({ tenantId, state: 'ready' });
      await createMailboxWriteBlocker(mongoose)(tenantId);
    });
    const migrate = createMailboxClaimMigration(mongoose);
    await expect(tenantStorage.run(context, () => migrate(tenantId))).resolves.toEqual({
      migrated: 2,
    });
    await expect(tenantStorage.run(context, () => migrate(tenantId))).resolves.toEqual({
      migrated: 2,
    });
    expect(await tenantStorage.run(context, () => claimModel.countDocuments({ tenantId }))).toBe(2);
    const guarded = guardCompanyMailboxWrites(
      mongoose,
      companies,
      claims,
      createMailboxWriteFence(mongoose),
    );
    await expect(
      tenantStorage.run(context, () =>
        guarded.createCompanyMailbox(
          companyData(new mongoose.Types.ObjectId().toString(), 'blocked@example.test'),
        ),
      ),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
  });

  it('previews an uninitialized tenant without writing a fence or address claims', async () => {
    const migrate = createMailboxClaimMigration(mongoose);
    const init = jest.spyOn(fenceModel, 'init');
    const listIndexes = jest.spyOn(fenceModel, 'listIndexes').mockResolvedValueOnce([] as never);
    try {
      await expect(
        tenantStorage.run(context, () => migrate(tenantId, { dryRun: true })),
      ).resolves.toEqual({
        dryRun: true,
        fenceState: 'missing',
        fenceIndexReady: false,
        companyMailboxes: 0,
        privateMailboxes: 0,
        claimsToCreate: 0,
        claimsToDisable: 0,
      });
      expect(init).not.toHaveBeenCalled();
    } finally {
      init.mockRestore();
      listIndexes.mockRestore();
    }
    expect(await tenantStorage.run(context, () => fenceModel.countDocuments({ tenantId }))).toBe(0);
    expect(await tenantStorage.run(context, () => claimModel.countDocuments({ tenantId }))).toBe(0);
  });

  it('previews a populated tenant without creating collections or indexes', async () => {
    const companyId = new mongoose.Types.ObjectId().toString();
    const privateId = new mongoose.Types.ObjectId().toString();
    const collectionName = claimModel.collection.name;
    await tenantStorage.run(context, async () => {
      await companies.createCompanyMailbox(companyData(companyId, 'dry-company@example.test'));
      await privateMailboxes.create(context, {
        id: privateId,
        emailAddress: 'dry-private@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      });
    });

    await claimModel.collection.drop();
    await mongoose.connection.db!.createCollection(collectionName);
    const now = new Date();
    await mongoose.connection.db!.collection(collectionName).insertOne({
      _id: new mongoose.Types.ObjectId(),
      tenantId,
      canonicalAddress: 'dry-company@example.test',
      mailboxType: 'company',
      mailboxId: companyId,
      state: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });
    const init = jest.spyOn(claimModel, 'init');
    const readDatabaseState = async () => {
      const names = (
        await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray()
      )
        .map(({ name }) => name)
        .sort();
      return Promise.all(
        names.map(async (name) => {
          const collection = mongoose.connection.db!.collection(name);
          const [indexes, count] = await Promise.all([
            collection.indexes(),
            collection.countDocuments({}),
          ]);
          return {
            name,
            indexes: indexes.map((index) => JSON.stringify(index)).sort(),
            count,
          };
        }),
      );
    };

    const before = await readDatabaseState();
    try {
      await expect(
        tenantStorage.run(context, () =>
          createMailboxClaimMigration(mongoose)(tenantId, { dryRun: true }),
        ),
      ).resolves.toMatchObject({
        dryRun: true,
        companyMailboxes: 1,
        privateMailboxes: 1,
        claimsToCreate: 1,
        claimsToDisable: 0,
      });
      expect(init).not.toHaveBeenCalled();
      expect(await readDatabaseState()).toEqual(before);

      const duplicateId = new mongoose.Types.ObjectId();
      await mongoose.connection.db!.collection(collectionName).insertOne({
        _id: duplicateId,
        tenantId,
        canonicalAddress: 'dry-company@example.test',
        mailboxType: 'company',
        mailboxId: companyId,
        state: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });
      const beforeConflict = await readDatabaseState();
      await expect(
        tenantStorage.run(context, () =>
          createMailboxClaimMigration(mongoose)(tenantId, { dryRun: true }),
        ),
      ).rejects.toThrow('MAILBOX_MIGRATION_CLAIM_CONFLICT');
      expect(init).not.toHaveBeenCalled();
      expect(await readDatabaseState()).toEqual(beforeConflict);
      await mongoose.connection.db!.collection(collectionName).deleteOne({ _id: duplicateId });

      await claimModel.collection.drop();
      const beforeMissingCollection = await readDatabaseState();
      await expect(
        tenantStorage.run(context, () =>
          createMailboxClaimMigration(mongoose)(tenantId, { dryRun: true }),
        ),
      ).resolves.toMatchObject({
        dryRun: true,
        companyMailboxes: 1,
        privateMailboxes: 1,
        claimsToCreate: 2,
      });
      expect(init).not.toHaveBeenCalled();
      expect(await readDatabaseState()).toEqual(beforeMissingCollection);
    } finally {
      init.mockRestore();
      await claimModel.collection.createIndex(
        { tenantId: 1, canonicalAddress: 1 },
        { unique: true },
      );
    }
  });

  it('initializes an empty tenant, completes claim cutover, then accepts a private mailbox', async () => {
    const cutover = createMailboxClaimCutover(mongoose);
    await expect(tenantStorage.run(context, () => cutover(tenantId))).resolves.toEqual({
      migrated: 0,
    });
    await expect(
      tenantStorage.run(context, () => fenceModel.findOne({ tenantId }).lean().exec()),
    ).resolves.toMatchObject({ state: 'ready' });

    const privateMailboxes = createGuardedPrivateMailboxMethods(mongoose, async () => true);
    const mailbox = await tenantStorage.run(context, () =>
      privateMailboxes.create(context, {
        id: new mongoose.Types.ObjectId().toString(),
        emailAddress: 'owner@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      }),
    );
    expect(mailbox.emailAddress).toBe('owner@example.test');
    expect(await tenantStorage.run(context, () => claimModel.countDocuments({ tenantId }))).toBe(1);
  });

  it('serializes review preference updates with the send authorization fence', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const guarded = createGuardedPrivateMailboxMethods(mongoose, async () => true);
    await tenantStorage.run(context, async () => {
      await fenceModel.create({ tenantId, state: 'ready' });
      await privateMailboxes.create(context, {
        id,
        emailAddress: 'owner@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      });
      let release = () => {};
      let acquired = () => {};
      const entered = new Promise<void>((resolve) => {
        acquired = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inFlight = guarded.withReviewFence(context, async () => {
        acquired();
        await gate;
      });
      await entered;
      try {
        await expect(guarded.writeReviewMode(context, id, 'manual_review')).rejects.toThrow(
          'MAILBOX_WRITE_FENCE_UNAVAILABLE',
        );
        expect(await guarded.readReviewMode(context, id)).toBe('risk_policy');
      } finally {
        release();
        await inFlight;
      }
      await expect(guarded.writeReviewMode(context, id, 'manual_review')).resolves.toBe(true);
      expect(await guarded.readReviewMode(context, id)).toBe('manual_review');
    });
  });

  it('keeps the newly initialized fence blocked when legacy addresses conflict', async () => {
    await tenantStorage.run(context, async () => {
      await companies.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'collision@example.test'),
      );
      await privateMailboxes.create(context, {
        id: new mongoose.Types.ObjectId().toString(),
        emailAddress: 'collision@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      });
    });

    await expect(
      tenantStorage.run(context, () => createMailboxClaimCutover(mongoose)(tenantId)),
    ).rejects.toThrow('MAILBOX_MIGRATION_INVENTORY_CONFLICT');
    await expect(
      tenantStorage.run(context, () => fenceModel.findOne({ tenantId }).lean().exec()),
    ).resolves.toMatchObject({ state: 'blocked' });
    await expect(
      tenantStorage.run(context, () =>
        createGuardedPrivateMailboxMethods(mongoose, async () => true).create(context, {
          id: new mongoose.Types.ObjectId().toString(),
          emailAddress: 'another@example.test',
          authMode: 'password',
          sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
        }),
      ),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
  });

  it('does not migrate when the fence is open or legacy inventory contains conflicting addresses', async () => {
    const migrate = createMailboxClaimMigration(mongoose);
    await tenantStorage.run(context, async () => {
      await companies.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'same@example.test'),
      );
      await privateMailboxes.create(context, {
        id: new mongoose.Types.ObjectId().toString(),
        emailAddress: 'same@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      });
      await fenceModel.create({ tenantId, state: 'ready' });
    });
    await expect(tenantStorage.run(context, () => migrate(tenantId))).rejects.toThrow(
      'MAILBOX_MIGRATION_FENCE_NOT_BLOCKED',
    );
    await tenantStorage.run(context, () => createMailboxWriteBlocker(mongoose)(tenantId));
    await expect(tenantStorage.run(context, () => migrate(tenantId))).rejects.toThrow(
      'MAILBOX_MIGRATION_INVENTORY_CONFLICT',
    );
    expect(await tenantStorage.run(context, () => claimModel.countDocuments({ tenantId }))).toBe(0);
  });

  it('resumes a partially migrated inactive mailbox without reactivating its claim', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    await tenantStorage.run(context, async () => {
      await companies.createCompanyMailbox({
        ...companyData(id, 'inactive@example.test'),
        active: false,
      });
      await claims.claimMailboxAddress({
        tenantId,
        emailAddress: 'inactive@example.test',
        mailboxType: 'company',
        mailboxId: id,
      });
      await fenceModel.create({ tenantId, state: 'blocked' });
    });
    const migrate = createMailboxClaimMigration(mongoose);
    await tenantStorage.run(context, () => migrate(tenantId));
    const found = await tenantStorage.run(context, () =>
      claims.findMailboxAddressClaim({ tenantId, emailAddress: 'inactive@example.test' }),
    );
    expect(found.kind === 'found' && found.claim.state).toBe('disabled');
    await expect(tenantStorage.run(context, () => migrate(tenantId))).resolves.toEqual({
      migrated: 1,
    });
  });

  it('preflights existing claim ownership before inserting any new migration claims', async () => {
    await tenantStorage.run(context, async () => {
      await companies.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'first@example.test'),
      );
      await companies.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'second@example.test'),
      );
      await claims.claimMailboxAddress({
        tenantId,
        emailAddress: 'second@example.test',
        mailboxType: 'private',
        mailboxId: new mongoose.Types.ObjectId().toString(),
        ownerUserId: userId,
      });
      await fenceModel.create({ tenantId, state: 'blocked' });
    });
    await expect(
      tenantStorage.run(context, () => createMailboxClaimMigration(mongoose)(tenantId)),
    ).rejects.toThrow('MAILBOX_MIGRATION_CLAIM_CONFLICT');
    expect(await tenantStorage.run(context, () => claimModel.countDocuments({ tenantId }))).toBe(1);
  });

  it('detects a legacy writer changing the inventory during migration and stays blocked', async () => {
    await tenantStorage.run(context, async () => {
      await companies.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'initial@example.test'),
      );
      await fenceModel.create({ tenantId, state: 'blocked' });
    });
    const originalCreate = claimModel.create.bind(claimModel);
    const spy = jest.spyOn(claimModel, 'create').mockImplementationOnce(async (...args) => {
      const created = await originalCreate(...args);
      await companies.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'late@example.test'),
      );
      return created;
    });
    try {
      await expect(
        tenantStorage.run(context, () => createMailboxClaimMigration(mongoose)(tenantId)),
      ).rejects.toThrow('MAILBOX_MIGRATION_INVENTORY_CHANGED');
      const state = await tenantStorage.run(context, () => fenceModel.findOne({ tenantId }).lean());
      expect(state?.state).toBe('blocked');
    } finally {
      spy.mockRestore();
    }
  });

  it('protects private mailbox creation with the same company address claim and tenant fence', async () => {
    await tenantStorage.run(context, () => fenceModel.create({ tenantId, state: 'ready' }));
    const fence = createMailboxWriteFence(mongoose);
    const guardedCompany = guardCompanyMailboxWrites(mongoose, companies, claims, fence);
    const guardedPrivate = createGuardedPrivateMailboxMethods(mongoose, async () => true);
    await tenantStorage.run(context, () =>
      guardedCompany.createCompanyMailbox(
        companyData(new mongoose.Types.ObjectId().toString(), 'taken@example.test'),
      ),
    );
    const input = {
      id: new mongoose.Types.ObjectId().toString(),
      emailAddress: 'TAKEN@example.test',
      authMode: 'password' as const,
      sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
    };
    await expect(
      tenantStorage.run(context, () => guardedPrivate.create(context, input)),
    ).rejects.toThrow('PRIVATE_MAILBOX_ADDRESS_CONFLICT');
    await expect(
      tenantStorage.run({ tenantId, userId: 'other' }, () =>
        guardedPrivate.create(context, { ...input, emailAddress: 'owner@example.test' }),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
    const created = await tenantStorage.run(context, () =>
      guardedPrivate.create(context, { ...input, emailAddress: 'owner@example.test' }),
    );
    expect(created.ownerUserId).toBe(userId);
    await tenantStorage.run(context, () => createMailboxWriteBlocker(mongoose)(tenantId));
    await expect(
      tenantStorage.run(context, () => guardedPrivate.revoke(context, input.id, 1)),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
  });

  it('revokes a private address claim and permits only its owner to reconnect it', async () => {
    await tenantStorage.run(context, () => fenceModel.create({ tenantId, state: 'ready' }));
    const guarded = createGuardedPrivateMailboxMethods(mongoose, async () => true);
    const firstId = new mongoose.Types.ObjectId().toString();
    const created = await tenantStorage.run(context, () =>
      guarded.create(context, {
        id: firstId,
        emailAddress: 'reconnect@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      }),
    );
    expect(await tenantStorage.run(context, () => guarded.revoke(context, created.id, 1))).toBe(
      true,
    );
    const revokedClaim = await tenantStorage.run(context, () =>
      claims.findMailboxAddressClaim({ tenantId, emailAddress: 'reconnect@example.test' }),
    );
    expect(revokedClaim).toMatchObject({
      kind: 'found',
      claim: { state: 'revoked', ownerUserId: userId },
    });

    const secondId = new mongoose.Types.ObjectId().toString();
    const reconnected = await tenantStorage.run(context, () =>
      guarded.create(context, {
        id: secondId,
        emailAddress: 'reconnect@example.test',
        authMode: 'password',
        sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
      }),
    );
    expect(reconnected.id).toBe(secondId);
    const otherUserId = new mongoose.Types.ObjectId().toString();
    await expect(
      tenantStorage.run({ tenantId, userId: otherUserId }, () =>
        guarded.create(
          { tenantId, userId: otherUserId },
          {
            id: new mongoose.Types.ObjectId().toString(),
            emailAddress: 'reconnect@example.test',
            authMode: 'password',
            sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
          },
        ),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_ADDRESS_CONFLICT');
  });

  it('releases a private reservation after a confirmed failed insert', async () => {
    await tenantStorage.run(context, () => fenceModel.create({ tenantId, state: 'ready' }));
    const create = jest
      .fn(privateMailboxes.create)
      .mockRejectedValueOnce(new Error('synthetic rejected private insert'));
    const guarded = guardPrivateMailboxWrites(
      { ...privateMailboxes, create },
      claims,
      createMailboxWriteFence(mongoose),
    );
    const firstId = new mongoose.Types.ObjectId().toString();
    const input = {
      emailAddress: 'retry-private@example.test',
      authMode: 'password' as const,
      sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
    };
    await expect(
      tenantStorage.run(context, () => guarded.create(context, { ...input, id: firstId })),
    ).rejects.toThrow('synthetic rejected private insert');
    expect(
      await tenantStorage.run(context, () =>
        claims.findMailboxAddressClaim({ tenantId, emailAddress: input.emailAddress }),
      ),
    ).toMatchObject({ kind: 'found', claim: { state: 'disabled', ownerUserId: userId } });

    const created = await tenantStorage.run(context, () =>
      guarded.create(context, { ...input, id: new mongoose.Types.ObjectId().toString() }),
    );
    expect(created.emailAddress).toBe(input.emailAddress);
  });

  it('writes at most one real company/private document for concurrent identical addresses', async () => {
    const companyId = new mongoose.Types.ObjectId().toString();
    const privateId = new mongoose.Types.ObjectId().toString();
    const company = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: claims.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write: async (input) =>
        companies.createCompanyMailbox(companyData(input.mailboxId, input.emailAddress)),
    });
    const personal = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: claims.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write: async (input) =>
        privateMailboxes.create(context, {
          id: input.mailboxId,
          emailAddress: input.emailAddress,
          authMode: 'password',
          sealedCredential: 'v1.bm9uY2U.dGFn.Y2lwaGVydGV4dA',
        }),
    });
    const results = await tenantStorage.run(context, () =>
      Promise.all([
        company({
          tenantId,
          emailAddress: ' SHARED@example.test ',
          mailboxType: 'company',
          mailboxId: companyId,
        }),
        personal({
          tenantId,
          emailAddress: 'shared@example.test',
          mailboxType: 'private',
          mailboxId: privateId,
          ownerUserId: userId,
        }),
      ]),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, code: 'MAILBOX_ADDRESS_CONFLICT' },
    ]);
    const counts = await tenantStorage.run(context, () =>
      Promise.all([
        companyModel.countDocuments({}),
        privateModel.countDocuments({}),
        claimModel.countDocuments({}),
      ]),
    );
    expect(counts[0] + counts[1]).toBe(1);
    expect(counts[2]).toBe(1);
  });

  it('reports stale company rename as conflict and keeps the unused new address reserved', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const create = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: claims.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write: async (input) =>
        companies.createCompanyMailbox(companyData(input.mailboxId, input.emailAddress)),
    });
    const rename = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: claims.claimMailboxAddress,
      reconcile: async () => ({ kind: 'retryable' as const }),
      write: async (input) =>
        companies.updateCompanyMailbox({
          id: input.mailboxId,
          tenantId,
          expectedRevision: 99,
          updatedBy: userId,
          fields: { emailAddress: input.emailAddress },
        }),
    });
    await tenantStorage.run(context, () =>
      create({ tenantId, emailAddress: 'old@example.test', mailboxType: 'company', mailboxId: id }),
    );
    const changed = await tenantStorage.run(context, () =>
      rename({ tenantId, emailAddress: 'new@example.test', mailboxType: 'company', mailboxId: id }),
    );
    expect(changed).toEqual({ ok: false, code: 'MAILBOX_WRITE_CONFLICT' });
    const mailbox = await tenantStorage.run(context, () =>
      companies.findCompanyMailboxById(id, tenantId),
    );
    expect(mailbox?.emailAddress).toBe('old@example.test');
    const other = await tenantStorage.run(context, () =>
      claims.claimMailboxAddress({
        tenantId,
        emailAddress: 'new@example.test',
        mailboxType: 'private',
        mailboxId: new mongoose.Types.ObjectId().toString(),
        ownerUserId: userId,
      }),
    );
    expect(other).toEqual({ kind: 'conflict' });
  });

  it('retains a reservation when a real mailbox insert succeeded but the result is uncertain', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    const write = jest.fn(async (input: ClaimMailboxAddressInput) => {
      await companies.createCompanyMailbox(companyData(input.mailboxId, input.emailAddress));
      throw new Error('synthetic lost response');
    });
    const writer = createClaimedMailboxWriter({
      withCutoverFence: async (_tenant, operation) => operation(),
      claim: claims.claimMailboxAddress,
      reconcile: async () => ({ kind: 'conflict' as const }),
      write,
    });
    const request = {
      tenantId,
      emailAddress: 'unknown@example.test',
      mailboxType: 'company' as const,
      mailboxId: id,
    };
    await expect(tenantStorage.run(context, () => writer(request))).rejects.toThrow(
      'synthetic lost response',
    );
    const stored = await tenantStorage.run(context, () =>
      companies.findCompanyMailboxById(id, tenantId),
    );
    expect(stored?.emailAddress).toBe('unknown@example.test');
    await expect(tenantStorage.run(context, () => writer(request))).resolves.toEqual({
      ok: false,
      code: 'MAILBOX_WRITE_CONFLICT',
    });
    expect(write).toHaveBeenCalledTimes(1);
    const other = await tenantStorage.run(context, () =>
      claims.claimMailboxAddress({
        ...request,
        mailboxType: 'private',
        mailboxId: new mongoose.Types.ObjectId().toString(),
        ownerUserId: userId,
      }),
    );
    expect(other).toEqual({ kind: 'conflict' });
  });
});
