import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { tenantStorage, runAsSystem, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { createAuditedSocialPolicyMethods } from './socialPolicyAdmin';
import { createSocialPolicyModel } from '~/models/socialPolicy';
import { createSocialPolicyMethods } from './socialPolicy';
import { createAuditLogMethods } from './auditLog';
import { createModels } from '~/models';

describe('Social policy repository', () => {
  let server: MongoMemoryReplSet;
  const audited = createAuditedSocialPolicyMethods(mongoose, createAuditLogMethods(mongoose));
  const methods = {
    ...createSocialPolicyMethods(mongoose),
    async initialize(input: { tenantId: string; updatedBy: string }) {
      const result = await audited.write({
        tenantId: input.tenantId,
        actorId: input.updatedBy,
        expectedRevision: null,
        rules: [],
      });
      return result === 'updated' ? 'created' : 'exists';
    },
    replace(input: {
      tenantId: string;
      updatedBy: string;
      expectedRevision: number;
      rules: import('./socialPolicy').SocialPolicyRule[];
    }) {
      return audited.write({
        tenantId: input.tenantId,
        actorId: input.updatedBy,
        expectedRevision: input.expectedRevision,
        rules: input.rules,
      });
    },
  };
  const tenant = <T>(id: string, operation: () => Promise<T>) =>
    tenantStorage.run({ tenantId: id }, operation);
  const deny = {
    id: 'rule-1',
    effect: 'deny' as const,
    direction: 'outbound' as const,
    subject: null,
    counterparty: { tenantId: 'other-tenant', kind: 'project' as const, id: 'project-1' },
  };

  beforeAll(async () => {
    server = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    createModels(mongoose);
    await mongoose.connect(server.getUri());
    await createSocialPolicyModel(mongoose).createIndexes();
  });
  afterEach(async () => {
    const model = createSocialPolicyModel(mongoose);
    await model.collection.deleteMany({});
    await mongoose.model('AuditLog').collection.deleteMany({});
    await model.createIndexes();
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('distinguishes missing configuration from an explicitly initialized empty policy', async () => {
    await expect(tenant('a', () => methods.getSocialPolicy('a'))).resolves.toBeNull();
    await expect(
      tenant('a', () => methods.initialize({ tenantId: 'a', updatedBy: 'admin-a' })),
    ).resolves.toBe('created');
    await expect(
      tenant('a', () => methods.initialize({ tenantId: 'a', updatedBy: 'admin-a' })),
    ).resolves.toBe('exists');
    await expect(tenant('a', () => methods.getSocialPolicy('a'))).resolves.toMatchObject({
      tenantId: 'a',
      revision: 1,
      rules: [],
      updatedBy: 'admin-a',
    });
    await expect(tenant('b', () => methods.getSocialPolicy('b'))).resolves.toBeNull();
    await expect(methods.getSocialPolicy('a')).rejects.toThrow(
      'SOCIAL_POLICY_TENANT_SCOPE_REQUIRED',
    );
    await expect(tenant('b', () => methods.getSocialPolicy('a'))).rejects.toThrow(
      'SOCIAL_POLICY_TENANT_SCOPE_REQUIRED',
    );
    await expect(runAsSystem(() => methods.getSocialPolicy('a'))).resolves.toMatchObject({
      tenantId: 'a',
    });
  });

  it('updates atomically by revision without losing concurrent changes', async () => {
    await tenant('a', () => methods.initialize({ tenantId: 'a', updatedBy: 'admin-a' }));
    const update = (updatedBy: string) =>
      tenant('a', () =>
        methods.replace({
          tenantId: 'a',
          expectedRevision: 1,
          rules: [deny],
          updatedBy,
        }),
      );
    const results = await Promise.all([update('admin-a'), update('admin-b')]);
    expect(results.sort()).toEqual(['conflict_or_missing', 'updated']);
    await expect(tenant('a', () => methods.getSocialPolicy('a'))).resolves.toMatchObject({
      revision: 2,
      rules: [deny],
    });
    await expect(
      tenant('b', () =>
        methods.replace({
          tenantId: 'b',
          expectedRevision: 1,
          rules: [],
          updatedBy: 'admin-b',
        }),
      ),
    ).resolves.toBe('conflict_or_missing');
  });

  it('keeps the same rule and project IDs isolated by tenant', async () => {
    for (const tenantId of ['a', 'b']) {
      await tenant(tenantId, () => methods.initialize({ tenantId, updatedBy: 'admin' }));
      await tenant(tenantId, () =>
        methods.replace({
          tenantId,
          expectedRevision: 1,
          updatedBy: 'admin',
          rules: [
            {
              ...deny,
              subject: { kind: 'project', id: 'same-project' },
              counterparty: { ...deny.counterparty, tenantId: `target-${tenantId}` },
            },
          ],
        }),
      );
    }
    const a = await tenant('a', () => methods.getSocialPolicy('a'));
    const b = await tenant('b', () => methods.getSocialPolicy('b'));
    expect(a?.rules[0].counterparty.tenantId).toBe('target-a');
    expect(b?.rules[0].counterparty.tenantId).toBe('target-b');
    expect(a?.rules[0].id).toBe(b?.rules[0].id);
    await expect(runAsSystem(() => methods.getSocialPolicy(SYSTEM_TENANT_ID))).rejects.toThrow();
    await expect(
      tenant('a', () =>
        methods.replace({
          tenantId: 'a',
          expectedRevision: 2,
          updatedBy: 'admin',
          rules: [{ ...deny, counterparty: { ...deny.counterparty, tenantId: SYSTEM_TENANT_ID } }],
        }),
      ),
    ).rejects.toThrow();
  });

  it('does not turn malformed stored records, invalid rules or database failures into an empty policy', async () => {
    const model = createSocialPolicyModel(mongoose);
    await model.collection.insertOne({
      tenantId: 'a',
      revision: 1,
      rules: 'invalid',
      updatedBy: 'admin',
      updatedAt: new Date(),
    });
    await expect(tenant('a', () => methods.getSocialPolicy('a'))).rejects.toThrow();
    await expect(
      tenant('a', () =>
        methods.replace({
          tenantId: 'a',
          expectedRevision: 1,
          rules: [deny, deny],
          updatedBy: 'admin',
        }),
      ),
    ).rejects.toThrow();
    const spy = jest.spyOn(model.collection, 'find').mockImplementationOnce(() => {
      throw new Error('database unavailable');
    });
    await expect(tenant('a', () => methods.getSocialPolicy('a'))).rejects.toThrow(
      'database unavailable',
    );
    spy.mockRestore();
    await model.collection.updateOne({ tenantId: 'a' }, { $set: { rules: [] } });
    const updateSpy = jest
      .spyOn(model.collection, 'updateOne')
      .mockRejectedValueOnce(new Error('write unavailable'));
    await expect(
      tenant('a', () =>
        methods.replace({
          tenantId: 'a',
          expectedRevision: 1,
          rules: [deny],
          updatedBy: 'admin',
        }),
      ),
    ).rejects.toThrow('write unavailable');
    updateSpy.mockRestore();
  });

  it('refuses ambiguous policy data when the unique index is missing', async () => {
    const collection = createSocialPolicyModel(mongoose).collection;
    await collection.dropIndex('tenantId_1');
    const row = {
      tenantId: 'a',
      revision: 1,
      rules: [],
      updatedBy: 'admin',
      updatedAt: new Date(),
    };
    await collection.insertMany([row, { ...row }]);
    await expect(tenant('a', () => methods.getSocialPolicy('a'))).rejects.toThrow(
      'SOCIAL_POLICY_AMBIGUOUS',
    );
    await expect(
      tenant('a', () => methods.initialize({ tenantId: 'a', updatedBy: 'admin' })),
    ).rejects.toThrow();
    await expect(
      tenant('a', () =>
        methods.replace({
          tenantId: 'a',
          expectedRevision: 1,
          rules: [],
          updatedBy: 'admin',
        }),
      ),
    ).rejects.toThrow();
  });
});
