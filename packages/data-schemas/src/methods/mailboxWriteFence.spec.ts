import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMailboxWriteBlocker, createMailboxWriteFence } from './mailboxWriteFence';
import { createMailboxWriteFenceModel } from '~/models/mailboxWriteFence';
import { tenantStorage } from '~/config/tenantContext';

describe('persistent mailbox write fence', () => {
  let mongo: MongoMemoryServer;
  let model: ReturnType<typeof createMailboxWriteFenceModel>;
  let fence: ReturnType<typeof createMailboxWriteFence>;
  const tenantId = 'synthetic-tenant';
  const context = { tenantId, userId: 'synthetic-user' };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    model = createMailboxWriteFenceModel(mongoose);
    await model.init();
    fence = createMailboxWriteFence(mongoose);
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
    delete mongoose.models.MailboxWriteFence;
  });
  beforeEach(async () => {
    await tenantStorage.run(context, () => model.deleteMany({}).exec());
  });

  it('does not create readiness implicitly and rejects missing or mismatched tenant context', async () => {
    const operation = jest.fn();
    await expect(fence(tenantId, operation)).rejects.toThrow('MAILBOX_WRITE_FENCE_CONTEXT_INVALID');
    await expect(
      tenantStorage.run({ tenantId: 'other' }, () => fence(tenantId, operation)),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_CONTEXT_INVALID');
    await expect(tenantStorage.run(context, () => fence(tenantId, operation))).rejects.toThrow(
      'MAILBOX_WRITE_FENCE_UNAVAILABLE',
    );
    expect(operation).not.toHaveBeenCalled();
  });

  it('creates a missing fence in the blocked state and never opens writes implicitly', async () => {
    const block = createMailboxWriteBlocker(mongoose);
    await tenantStorage.run(context, () => block(tenantId));

    await expect(
      tenantStorage.run(context, () =>
        model.findOne({ tenantId }).select('+lockToken').lean().exec(),
      ),
    ).resolves.toMatchObject({ state: 'blocked' });
    await expect(tenantStorage.run(context, () => block(tenantId))).resolves.toBeUndefined();
    await expect(
      tenantStorage.run(context, () => fence(tenantId, async () => 'write')),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
    expect(await tenantStorage.run(context, () => model.countDocuments({ tenantId }))).toBe(1);
  });

  it('serializes tenant writes and releases the lock only after successful completion', async () => {
    await tenantStorage.run(context, () => model.create({ tenantId, state: 'ready' }));
    let signalEntered: () => void = () => {};
    let allowFinish: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    const finish = new Promise<void>((resolve) => {
      allowFinish = resolve;
    });
    const first = tenantStorage.run(context, () =>
      fence(tenantId, async () => {
        signalEntered();
        await finish;
        return 'complete';
      }),
    );
    await entered;
    try {
      await expect(
        tenantStorage.run(context, () => fence(tenantId, async () => 'other')),
      ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
      const visible = await tenantStorage.run(context, () =>
        model.findOne({ tenantId }).lean().exec(),
      );
      expect(visible).not.toHaveProperty('lockToken');
    } finally {
      allowFinish();
    }
    await expect(first).resolves.toBe('complete');
    await expect(
      tenantStorage.run(context, () => fence(tenantId, async () => 'next')),
    ).resolves.toBe('next');
  });

  it('releases the tenant lock after a failed write so another process can proceed', async () => {
    await tenantStorage.run(context, () => model.create({ tenantId, state: 'ready' }));
    await expect(
      tenantStorage.run(context, () =>
        fence(tenantId, async () => {
          throw new Error('synthetic uncertain write');
        }),
      ),
    ).rejects.toThrow('synthetic uncertain write');
    const nextProcess = createMailboxWriteFence(mongoose);
    await expect(
      tenantStorage.run(context, () => nextProcess(tenantId, async () => 'retry')),
    ).resolves.toBe('retry');
    const stored = await tenantStorage.run(context, () =>
      model.findOne({ tenantId }).select('+lockToken').lean().exec(),
    );
    expect(stored).not.toHaveProperty('lockToken');
  });

  it('blocks cutover while a write is active and prevents new writes after blocking', async () => {
    await tenantStorage.run(context, () => model.create({ tenantId, state: 'ready' }));
    const block = createMailboxWriteBlocker(mongoose);
    let signalEntered: () => void = () => {};
    let allowFinish: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    const finish = new Promise<void>((resolve) => {
      allowFinish = resolve;
    });
    const first = tenantStorage.run(context, () =>
      fence(tenantId, async () => {
        signalEntered();
        await finish;
        return 'complete';
      }),
    );
    await entered;
    try {
      await expect(tenantStorage.run(context, () => block(tenantId))).rejects.toThrow(
        'MAILBOX_WRITE_FENCE_UNAVAILABLE',
      );
    } finally {
      allowFinish();
    }
    await first;
    await tenantStorage.run(context, () => block(tenantId));
    const operation = jest.fn();
    await expect(tenantStorage.run(context, () => fence(tenantId, operation))).rejects.toThrow(
      'MAILBOX_WRITE_FENCE_UNAVAILABLE',
    );
    expect(operation).not.toHaveBeenCalled();
  });

  it('refuses to operate when the required full unique tenant index is not present', async () => {
    const listIndexes = jest
      .spyOn(model, 'listIndexes')
      .mockResolvedValueOnce([
        { key: { tenantId: 1 }, unique: true, sparse: true, name: 'unsafe' },
      ] as never);
    const fresh = createMailboxWriteFence(mongoose);
    const operation = jest.fn();
    try {
      await expect(tenantStorage.run(context, () => fresh(tenantId, operation))).rejects.toThrow(
        'MAILBOX_WRITE_FENCE_INDEX_MISSING',
      );
      expect(operation).not.toHaveBeenCalled();
    } finally {
      listIndexes.mockRestore();
    }
  });
});
