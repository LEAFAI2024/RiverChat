import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { SocialAgentDelegation } from './socialAgent';
import { runAsSystem, tenantStorage, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { createSocialIdentityModel } from '~/models/socialIdentity';
import { createSocialAgentModel } from '~/models/socialAgent';
import { createSocialAgentMethods } from './socialAgent';
import { createSocialMethods } from './social';

describe('Social agent registry', () => {
  let server: MongoMemoryServer;
  let sequence = 0;
  let clock = Date.parse('2026-11-07T00:00:00Z');
  const methods = createSocialAgentMethods(mongoose, {
    newId: () => (++sequence).toString(16).padStart(32, '0'),
    now: () => clock,
  });
  const persons = createSocialMethods(mongoose);
  const tenant = <T>(tenantId: string, operation: () => Promise<T>) =>
    tenantStorage.run({ tenantId }, operation);
  const grant = {
    id: 'grant-1',
    delegateUserId: 'delegate',
    scope: 'send' as const,
    projectId: 'project',
    projectScope: 'project' as const,
    expiresAt: new Date('2026-11-08T00:00:00Z'),
    revokedAt: null,
  };
  const selector = {
    tenantId: 'a',
    agentId: 'same-agent',
    ownerUserId: 'owner-a',
    delegateUserId: 'delegate',
    scope: 'send' as const,
    projectId: 'project',
    projectScope: 'project' as const,
  };

  // Existing grants are seeded as legacy records; updateSocialAgent no longer creates them.
  const seedLegacyGrant = async (value: SocialAgentDelegation) => {
    const result = await createSocialAgentModel(mongoose).collection.updateOne(
      { tenantId: 'a', agentId: 'same-agent', revision: 1 },
      { $set: { delegations: [value] } },
    );
    expect(result.matchedCount).toBe(1);
  };

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    await Promise.all([
      createSocialAgentModel(mongoose).createIndexes(),
      createSocialIdentityModel(mongoose).createIndexes(),
    ]);
  });
  afterEach(async () => {
    await Promise.all([
      createSocialAgentModel(mongoose).collection.deleteMany({}),
      createSocialIdentityModel(mongoose).collection.deleteMany({}),
    ]);
    clock = Date.parse('2026-11-07T00:00:00Z');
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('loads only the exact active delegation and current revision for the owner and tenant', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'owner-a',
      }),
    );
    await seedLegacyGrant(grant);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [grant],
        updatedBy: 'owner-a',
      }),
    );
    const exact = { ...selector, delegationId: grant.id };
    expect(await tenant('a', () => methods.getActiveSocialAgentDelegation(exact))).toMatchObject({
      revision: 2,
      delegation: { id: grant.id, delegateUserId: 'delegate' },
    });
    for (const changed of [
      { delegationId: 'other' },
      { ownerUserId: 'other' },
      { delegateUserId: 'other' },
      { projectId: 'other' },
      { scope: 'receive' as const },
    ]) {
      expect(
        await tenant('a', () => methods.getActiveSocialAgentDelegation({ ...exact, ...changed })),
      ).toBeNull();
    }
    await expect(
      tenant('a', () => methods.getActiveSocialAgentDelegation({ ...exact, delegationId: '' })),
    ).rejects.toThrow();
    const saved = await tenant('a', () =>
      methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' }),
    );
    if (!saved) throw new Error('missing agent');
    await createSocialIdentityModel(mongoose).collection.insertOne({
      userId: 'collision',
      openIMUserId: saved.openIMUserId,
      state: 'active',
    });
    expect(await tenant('a', () => methods.getActiveSocialAgentDelegation(exact))).toBeNull();
    await createSocialIdentityModel(mongoose).collection.deleteOne({ userId: 'collision' });
    await expect(tenant('b', () => methods.getActiveSocialAgentDelegation(exact))).rejects.toThrow(
      'SOCIAL_AGENT_TENANT_SCOPE_REQUIRED',
    );
    clock = grant.expiresAt.getTime();
    expect(await tenant('a', () => methods.getActiveSocialAgentDelegation(exact))).toBeNull();
    clock = Date.parse('2026-11-07T00:00:00Z');
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 2,
        state: 'active',
        delegations: [{ ...grant, revokedAt: new Date(clock) }],
        updatedBy: 'owner-a',
      }),
    );
    expect(await tenant('a', () => methods.getActiveSocialAgentDelegation(exact))).toBeNull();
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 3,
        state: 'disabled',
        delegations: [{ ...grant, revokedAt: new Date(clock) }],
        updatedBy: 'owner-a',
      }),
    );
    expect(await tenant('a', () => methods.getActiveSocialAgentDelegation(exact))).toBeNull();
  });

  it('rejects a delegation revoked during the identity collision lookup', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'owner-a',
      }),
    );
    await seedLegacyGrant(grant);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [grant],
        updatedBy: 'owner-a',
      }),
    );
    const identity = createSocialIdentityModel(mongoose);
    const spy = jest.spyOn(identity, 'exists').mockImplementationOnce(
      () =>
        ({
          then: (resolve: (value: null) => void, reject: (error: unknown) => void) => {
            void createSocialAgentModel(mongoose)
              .collection.updateOne(
                { tenantId: 'a', agentId: 'same-agent' },
                {
                  $set: { delegations: [{ ...grant, revokedAt: new Date(clock) }] },
                  $inc: { revision: 1 },
                },
              )
              .then(() => resolve(null), reject);
          },
        }) as unknown as ReturnType<typeof identity.exists>,
    );
    try {
      expect(
        await tenant('a', () =>
          methods.getActiveSocialAgentDelegation({ ...selector, delegationId: grant.id }),
        ),
      ).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('enforces exact unscoped matching and rejects an otherwise valid disabled agent', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'owner-a',
      }),
    );
    const unscoped = { ...grant, projectId: null, projectScope: 'unscoped' as const };
    await seedLegacyGrant(unscoped);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [unscoped],
        updatedBy: 'owner-a',
      }),
    );
    const exact = {
      ...selector,
      delegationId: grant.id,
      projectId: null,
      projectScope: 'unscoped' as const,
    };
    expect(await tenant('a', () => methods.getActiveSocialAgentDelegation(exact))).toMatchObject({
      revision: 2,
    });
    expect(
      await tenant('a', () =>
        methods.getActiveSocialAgentDelegation({
          ...exact,
          projectScope: 'project',
          projectId: 'project',
        }),
      ),
    ).toBeNull();
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 2,
        state: 'disabled',
        delegations: [unscoped],
        updatedBy: 'owner-a',
      }),
    );
    expect(await tenant('a', () => methods.getActiveSocialAgentDelegation(exact))).toBeNull();
  });

  it('propagates storage failures instead of reporting an absent grant', async () => {
    const model = createSocialAgentModel(mongoose);
    const spy = jest.spyOn(model, 'find').mockImplementationOnce(() => {
      throw new Error('synthetic database unavailable');
    });
    try {
      await expect(
        tenant('a', () =>
          methods.getActiveSocialAgentDelegation({ ...selector, delegationId: grant.id }),
        ),
      ).rejects.toThrow('synthetic database unavailable');
    } finally {
      spy.mockRestore();
    }
  });

  it('revokes the exact grant on a disabled agent without reviving it', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'owner-a',
      }),
    );
    await seedLegacyGrant(grant);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [grant],
        updatedBy: 'owner-a',
      }),
    );
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 2,
        state: 'disabled',
        delegations: [grant],
        updatedBy: 'owner-a',
      }),
    );
    const revoke = {
      ...selector,
      delegationId: grant.id,
      expectedRevision: 3,
    };
    await expect(tenant('b', () => methods.revokeSocialAgentDelegation(revoke))).rejects.toThrow(
      'SOCIAL_AGENT_TENANT_SCOPE_REQUIRED',
    );
    expect(
      await tenant('a', () =>
        methods.revokeSocialAgentDelegation({ ...revoke, ownerUserId: 'other' }),
      ),
    ).toBe('conflict_or_missing');
    expect(
      await tenant('a', () => methods.revokeSocialAgentDelegation({ ...revoke, scope: 'receive' })),
    ).toBe('conflict_or_missing');
    for (const change of [
      { delegateUserId: 'other' },
      { delegationId: 'other' },
      { projectId: 'other' },
      { expectedRevision: Number.MAX_SAFE_INTEGER },
    ]) {
      expect(
        await tenant('a', () => methods.revokeSocialAgentDelegation({ ...revoke, ...change })),
      ).toBe('conflict_or_missing');
    }
    clock = NaN;
    await expect(tenant('a', () => methods.revokeSocialAgentDelegation(revoke))).rejects.toThrow(
      'SOCIAL_AGENT_CLOCK_UNAVAILABLE',
    );
    clock = Date.parse('2026-11-07T00:00:00Z');
    const results = await Promise.all([
      tenant('a', () => methods.revokeSocialAgentDelegation(revoke)),
      tenant('a', () => methods.revokeSocialAgentDelegation(revoke)),
    ]);
    expect(results.sort()).toEqual(['conflict_or_missing', 'revoked']);
    const saved = await tenant('a', () =>
      methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' }),
    );
    expect(saved).toMatchObject({
      state: 'disabled',
      revision: 4,
      delegations: [{ id: grant.id, revokedAt: new Date(clock) }],
    });
    expect(
      await tenant('a', () =>
        methods.getActiveSocialAgentDelegation({ ...selector, delegationId: grant.id }),
      ),
    ).toBeNull();
    expect(
      await tenant('a', () =>
        methods.revokeSocialAgentDelegation({ ...revoke, expectedRevision: 4 }),
      ),
    ).toBe('conflict_or_missing');
  });

  it('does not overwrite a simultaneous grant update at the same revision', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'owner-a',
      }),
    );
    await seedLegacyGrant(grant);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [grant],
        updatedBy: 'owner-a',
      }),
    );
    const revoke = { ...selector, delegationId: grant.id, expectedRevision: 2 };
    const [removed, changed] = await Promise.all([
      tenant('a', () => methods.revokeSocialAgentDelegation(revoke)),
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 2,
          state: 'active',
          delegations: [grant, { ...grant, id: 'grant-2' }],
          updatedBy: 'owner-a',
        }),
      ),
    ]);
    expect([removed === 'revoked', changed === 'updated'].filter(Boolean)).toHaveLength(1);
    expect(
      (await tenant('a', () => methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' })))
        ?.revision,
    ).toBe(3);
  });

  it('does not overflow a persisted maximum revision during revocation', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'owner-a',
      }),
    );
    await seedLegacyGrant(grant);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [grant],
        updatedBy: 'owner-a',
      }),
    );
    await createSocialAgentModel(mongoose).collection.updateOne(
      { tenantId: 'a', agentId: 'same-agent' },
      { $set: { revision: Number.MAX_SAFE_INTEGER } },
    );
    expect(
      await tenant('a', () =>
        methods.revokeSocialAgentDelegation({
          ...selector,
          delegationId: grant.id,
          expectedRevision: Number.MAX_SAFE_INTEGER,
        }),
      ),
    ).toBe('conflict_or_missing');
    expect(
      await tenant('a', () => methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' })),
    ).toMatchObject({
      revision: Number.MAX_SAFE_INTEGER,
      delegations: [{ id: grant.id, revokedAt: null }],
    });
  });

  it('propagates an ambiguous write failure while the persisted grant may already be revoked', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'owner-a',
      }),
    );
    await seedLegacyGrant(grant);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [grant],
        updatedBy: 'owner-a',
      }),
    );
    const model = createSocialAgentModel(mongoose);
    const spy = jest.spyOn(model, 'updateOne').mockImplementationOnce(
      () =>
        ({
          exec: async () => {
            await model.collection.updateOne(
              { tenantId: 'a', agentId: 'same-agent', revision: 2 },
              {
                $set: { delegations: [{ ...grant, revokedAt: new Date(clock) }] },
                $inc: { revision: 1 },
              },
            );
            throw new Error('synthetic acknowledgment timeout');
          },
        }) as unknown as ReturnType<typeof model.updateOne>,
    );
    try {
      await expect(
        tenant('a', () =>
          methods.revokeSocialAgentDelegation({
            ...selector,
            delegationId: grant.id,
            expectedRevision: 2,
          }),
        ),
      ).rejects.toThrow('synthetic acknowledgment timeout');
    } finally {
      spy.mockRestore();
    }
    expect(
      await tenant('a', () => methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' })),
    ).toMatchObject({ revision: 3, delegations: [{ id: grant.id, revokedAt: new Date(clock) }] });
  });

  it('isolates same agent IDs across tenants and reserves a distinct human-free namespace', async () => {
    await expect(
      persons.reserveSocialIdentity({
        userId: 'human',
        openIMUserId: `im_agent_${'a'.repeat(32)}`,
      }),
    ).resolves.toEqual({ status: 'conflict' });
    for (const tenantId of ['a', 'b']) {
      await expect(
        tenant(tenantId, () =>
          methods.reserveSocialAgent({
            tenantId,
            agentId: 'same-agent',
            ownerUserId: `owner-${tenantId}`,
            updatedBy: 'admin',
          }),
        ),
      ).resolves.toBe('created');
    }
    const a = await tenant('a', () =>
      methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' }),
    );
    const b = await tenant('b', () =>
      methods.getSocialAgent({ tenantId: 'b', agentId: 'same-agent' }),
    );
    expect(a?.openIMUserId).not.toBe(b?.openIMUserId);
    expect(a).toMatchObject({ ownerUserId: 'owner-a', state: 'provisioning', revision: 1 });
    await expect(
      tenant('b', () => methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' })),
    ).rejects.toThrow('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
    await expect(
      tenant('a', () =>
        methods.reserveSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          ownerUserId: 'fake-owner',
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict');
  });

  it('checks stored owner, status, scope, expiry and revocation without claiming authorization', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'admin',
      }),
    );
    await expect(tenant('a', () => methods.hasStoredSocialAgentDelegation(selector))).resolves.toBe(
      false,
    );
    await seedLegacyGrant(grant);
    await expect(
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 1,
          state: 'active',
          delegations: [grant],
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('updated');
    await expect(tenant('a', () => methods.hasStoredSocialAgentDelegation(selector))).resolves.toBe(
      true,
    );
    const forgedOwner = {
      tenantId: 'a',
      agentId: 'same-agent',
      expectedRevision: 2,
      state: 'active' as const,
      delegations: [grant],
      updatedBy: 'admin',
      ownerUserId: 'fake-owner',
    };
    await expect(tenant('a', () => methods.updateSocialAgent(forgedOwner))).rejects.toThrow();
    expect(
      (await tenant('a', () => methods.getSocialAgent({ tenantId: 'a', agentId: 'same-agent' })))
        ?.ownerUserId,
    ).toBe('owner-a');
    const altered = [
      { ...grant, delegateUserId: 'other' },
      { ...grant, scope: 'receive' as const },
      { ...grant, projectId: 'other' },
      { ...grant, projectId: null, projectScope: 'unscoped' as const },
      { ...grant, expiresAt: new Date(grant.expiresAt.getTime() + 1) },
    ];
    for (const changed of altered) {
      await expect(
        tenant('a', () =>
          methods.updateSocialAgent({
            tenantId: 'a',
            agentId: 'same-agent',
            expectedRevision: 2,
            state: 'active',
            delegations: [changed],
            updatedBy: 'admin',
          }),
        ),
      ).resolves.toBe('conflict_or_missing');
    }
    await expect(
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 2,
          state: 'active',
          delegations: [],
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict_or_missing');
    await expect(
      tenant('a', () =>
        methods.hasStoredSocialAgentDelegation({ ...selector, ownerUserId: 'fake-owner' }),
      ),
    ).resolves.toBe(false);
    await expect(
      tenant('a', () =>
        methods.hasStoredSocialAgentDelegation({ ...selector, projectId: 'another' }),
      ),
    ).resolves.toBe(false);
    clock = grant.expiresAt.getTime();
    await expect(tenant('a', () => methods.hasStoredSocialAgentDelegation(selector))).resolves.toBe(
      false,
    );
    clock = Date.parse('2026-11-07T00:00:00Z');
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 2,
        state: 'active',
        delegations: [{ ...grant, revokedAt: new Date(clock) }],
        updatedBy: 'admin',
      }),
    );
    await expect(tenant('a', () => methods.hasStoredSocialAgentDelegation(selector))).resolves.toBe(
      false,
    );
    await expect(
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 3,
          state: 'active',
          delegations: [grant],
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict_or_missing');
    await expect(
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 3,
          state: 'active',
          delegations: [],
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict_or_missing');
    await expect(
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 3,
          state: 'active',
          delegations: [{ ...grant, revokedAt: new Date(clock + 1) }],
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict_or_missing');
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 3,
        state: 'disabled',
        delegations: [{ ...grant, revokedAt: new Date(clock) }],
        updatedBy: 'admin',
      }),
    );
    await expect(tenant('a', () => methods.hasStoredSocialAgentDelegation(selector))).resolves.toBe(
      false,
    );
    await expect(
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 4,
          state: 'active',
          delegations: [grant],
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict_or_missing');
    await expect(
      tenant('a', () =>
        methods.hasStoredSocialAgentDelegation({ ...selector, agentId: 'unregistered' }),
      ),
    ).resolves.toBe(false);
  });

  it('resolves only an active agent in the authorized tenant from its OpenIM ID', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'agent',
        ownerUserId: 'owner',
        updatedBy: 'admin',
      }),
    );
    const record = await tenant('a', () =>
      methods.getSocialAgent({ tenantId: 'a', agentId: 'agent' }),
    );
    if (!record) throw new Error('expected agent');
    const lookup = { tenantId: 'a', openIMUserId: record.openIMUserId };
    await expect(methods.getActiveSocialAgentByOpenIMUserId(lookup)).rejects.toThrow(
      'SOCIAL_AGENT_TENANT_SCOPE_REQUIRED',
    );
    await expect(
      runAsSystem(() =>
        methods.getActiveSocialAgentByOpenIMUserId({ ...lookup, tenantId: SYSTEM_TENANT_ID }),
      ),
    ).rejects.toThrow('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
    await expect(
      tenant('a', () => methods.getActiveSocialAgentByOpenIMUserId(lookup)),
    ).resolves.toBeNull();
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [],
        updatedBy: 'admin',
      }),
    );
    await expect(
      tenant('a', () => methods.getActiveSocialAgentByOpenIMUserId(lookup)),
    ).resolves.toMatchObject({ agentId: 'agent', ownerUserId: 'owner', state: 'active' });
    await expect(
      tenant('b', () => methods.getActiveSocialAgentByOpenIMUserId(lookup)),
    ).rejects.toThrow('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
    await expect(
      tenant('b', () => methods.getActiveSocialAgentByOpenIMUserId({ ...lookup, tenantId: 'b' })),
    ).resolves.toBeNull();
    await expect(
      tenant('a', () =>
        methods.getActiveSocialAgentByOpenIMUserId({ ...lookup, openIMUserId: 'human' }),
      ),
    ).rejects.toThrow();
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'agent',
        expectedRevision: 2,
        state: 'disabled',
        delegations: [],
        updatedBy: 'admin',
      }),
    );
    await expect(
      tenant('a', () => methods.getActiveSocialAgentByOpenIMUserId(lookup)),
    ).resolves.toBeNull();
  });

  it('fails closed on ambiguous active OpenIM mappings even when an index is missing', async () => {
    const isolated = new mongoose.Mongoose();
    try {
      await isolated.connect(server.getUri(), { dbName: 'agent_ambiguity', autoIndex: false });
      const model = createSocialAgentModel(isolated);
      const openIMUserId = `im_agent_${'a'.repeat(32)}`;
      const row = {
        tenantId: 'a',
        openIMUserId,
        ownerUserId: 'owner',
        state: 'active',
        revision: 1,
        delegations: [],
        updatedBy: 'admin',
        updatedAt: new Date(),
      };
      await model.collection.insertMany([
        { ...row, agentId: 'first' },
        { ...row, agentId: 'second' },
      ]);
      const local = createSocialAgentMethods(isolated);
      await expect(
        tenant('a', () =>
          local.getActiveSocialAgentByOpenIMUserId({ tenantId: 'a', openIMUserId }),
        ),
      ).rejects.toThrow('SOCIAL_AGENT_AMBIGUOUS');
    } finally {
      await isolated.disconnect();
    }
  });

  it('refuses a legacy human collision and concurrent revision overwrite', async () => {
    const fixed = 'f'.repeat(32);
    const fixedMethods = createSocialAgentMethods(mongoose, { newId: () => fixed });
    await createSocialIdentityModel(mongoose).collection.insertOne({
      userId: 'legacy-human',
      openIMUserId: `im_agent_${fixed}`,
      state: 'active',
    });
    await expect(
      runAsSystem(() =>
        fixedMethods.reserveSocialAgent({
          tenantId: 'a',
          agentId: 'agent',
          ownerUserId: 'owner',
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict');
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'admin',
      }),
    );
    await seedLegacyGrant(grant);
    const update = () =>
      tenant('a', () =>
        methods.updateSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          expectedRevision: 1,
          state: 'active',
          delegations: [grant],
          updatedBy: 'admin',
        }),
      );
    expect((await Promise.all([update(), update()])).sort()).toEqual([
      'conflict_or_missing',
      'updated',
    ]);
  });

  it('treats concurrent reservations for the same owner as idempotent', async () => {
    const reserve = () =>
      tenant('a', () =>
        methods.reserveSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          ownerUserId: 'owner-a',
          updatedBy: 'admin',
        }),
      );
    expect((await Promise.all([reserve(), reserve()])).sort()).toEqual(['created', 'exists']);
    expect(
      await createSocialAgentModel(mongoose).countDocuments({
        tenantId: 'a',
        agentId: 'same-agent',
      }),
    ).toBe(1);
  });

  it('treats unscoped as an exact null-project selector, not a wildcard', async () => {
    await tenant('a', () =>
      methods.reserveSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        ownerUserId: 'owner-a',
        updatedBy: 'admin',
      }),
    );
    const unscoped = {
      ...grant,
      scope: 'receive' as const,
      projectId: null,
      projectScope: 'unscoped' as const,
    };
    await seedLegacyGrant(unscoped);
    await tenant('a', () =>
      methods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [unscoped],
        updatedBy: 'admin',
      }),
    );
    await expect(
      tenant('a', () =>
        methods.hasStoredSocialAgentDelegation({
          ...selector,
          scope: 'receive',
          projectId: null,
          projectScope: 'unscoped',
        }),
      ),
    ).resolves.toBe(true);
    await expect(
      tenant('a', () => methods.hasStoredSocialAgentDelegation({ ...selector, scope: 'receive' })),
    ).resolves.toBe(false);
    await expect(
      tenant('a', () =>
        methods.hasStoredSocialAgentDelegation({
          ...selector,
          projectId: null,
          projectScope: 'unscoped',
        }),
      ),
    ).resolves.toBe(false);
  });

  it('rejects a repeated Agent OpenIM ID across tenants and a legacy human appearing later', async () => {
    const fixed = 'e'.repeat(32);
    const sameIdMethods = createSocialAgentMethods(mongoose, {
      newId: () => fixed,
      now: () => clock,
    });
    await expect(
      tenant('a', () =>
        sameIdMethods.reserveSocialAgent({
          tenantId: 'a',
          agentId: 'same-agent',
          ownerUserId: 'owner-a',
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('created');
    await expect(
      tenant('b', () =>
        sameIdMethods.reserveSocialAgent({
          tenantId: 'b',
          agentId: 'other-agent',
          ownerUserId: 'owner-b',
          updatedBy: 'admin',
        }),
      ),
    ).resolves.toBe('conflict');
    await seedLegacyGrant(grant);
    await tenant('a', () =>
      sameIdMethods.updateSocialAgent({
        tenantId: 'a',
        agentId: 'same-agent',
        expectedRevision: 1,
        state: 'active',
        delegations: [grant],
        updatedBy: 'admin',
      }),
    );
    await createSocialIdentityModel(mongoose).collection.insertOne({
      userId: 'legacy-human',
      openIMUserId: `im_agent_${fixed}`,
      state: 'active',
    });
    await expect(
      tenant('a', () => sameIdMethods.hasStoredSocialAgentDelegation(selector)),
    ).resolves.toBe(false);
  });
});
