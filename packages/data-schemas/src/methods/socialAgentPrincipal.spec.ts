import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createSocialAgentPrincipalMethods } from './socialAgentPrincipal';
import { createSocialAgentMethods } from './socialAgent';
import { tenantStorage } from '~/config/tenantContext';
import { createSocialMethods } from './social';

it('registers a platform Agent principal without a human owner and keeps identity stable through revoke', async () => {
  const server = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri());
    const tenant = <T>(fn: () => Promise<T>) => tenantStorage.run({ tenantId: 'tenant' }, fn);
    const social = createSocialMethods(db);
    const registry = createSocialAgentPrincipalMethods(db, {
      getAgent: async () => null,
      verifyOwner: async () => false,
      hasHumanIdentity: social.hasSocialIdentityByOpenIMUserId,
    });
    const selector = {
      tenantId: 'tenant',
      agentId: 'saved-master-agent-id',
    };
    const pending = await tenant(() => registry.reservePlatform(selector));
    expect(pending).toMatchObject({
      tenantId: selector.tenantId,
      definitionId: selector.agentId,
      instanceId: selector.agentId,
      ownerUserId: null,
      state: 'pending',
      revision: 1,
    });
    expect(pending.principalId).toBe(selector.agentId);
    expect(pending.openIMUserId).toBe(selector.agentId);
    expect(await tenant(() => registry.reservePlatform(selector))).toEqual(pending);
    expect(await tenant(() => registry.getActivePlatform(selector))).toBeNull();
    const active = await tenant(() => registry.activatePlatform(selector, pending.revision));
    expect(active).toMatchObject({
      principalId: pending.principalId,
      openIMUserId: pending.openIMUserId,
      ownerUserId: null,
      state: 'active',
      revision: 2,
    });
    expect(
      await tenant(() =>
        registry.getActiveByPrincipal({ tenantId: 'tenant', principalId: pending.principalId }),
      ),
    ).toEqual(active);
    const revoked = await tenant(() => registry.revokePlatform(selector, active.revision));
    expect(revoked).toMatchObject({
      principalId: pending.principalId,
      openIMUserId: pending.openIMUserId,
      state: 'revoked',
      revision: 3,
    });
    expect(await tenant(() => registry.getActivePlatform(selector))).toBeNull();
    await expect(tenant(() => registry.activatePlatform(selector, 3))).rejects.toThrow(
      'SOCIAL_PRINCIPAL_REVOKED',
    );
    expect(await tenant(() => registry.reservePlatform(selector))).toEqual(revoked);
  } finally {
    await db.disconnect();
    await server.stop();
  }
}, 60_000);

it('resolves an active platform Agent by its mapped OpenIM user ID', async () => {
  const server = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri());
    const tenant = <T>(fn: () => Promise<T>) => tenantStorage.run({ tenantId: 'tenant' }, fn);
    const social = createSocialMethods(db);
    const registry = createSocialAgentPrincipalMethods(db, {
      getAgent: async () => null,
      verifyOwner: async () => false,
      hasHumanIdentity: social.hasSocialIdentityByOpenIMUserId,
    });
    const selector = { tenantId: 'tenant', agentId: 'saved-agent-id' };
    const pending = await tenant(() => registry.reservePlatform(selector));
    await tenant(() => registry.activatePlatform(selector, pending.revision));
    const openIMUserId = `im_agent_${'a'.repeat(32)}`;
    await db.models.SocialAgentPrincipal.collection.updateOne(
      { tenantId: selector.tenantId, instanceId: selector.agentId },
      { $set: { openIMUserId } },
    );

    await expect(
      tenant(() =>
        registry.getActivePlatformByOpenIMUserId({
          tenantId: 'tenant',
          openIMUserId,
        }),
      ),
    ).resolves.toMatchObject({
      tenantId: selector.tenantId,
      instanceId: selector.agentId,
      openIMUserId,
      ownerUserId: null,
      state: 'active',
    });
    await expect(
      tenant(() =>
        registry.getActivePlatformByOpenIMUserId({
          tenantId: 'other-tenant',
          openIMUserId,
        }),
      ),
    ).rejects.toThrow('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
  } finally {
    await db.disconnect();
    await server.stop();
  }
}, 60_000);

it('reserves a distinct opaque pending principal for each personal instance and never revives a revoked mapping', async () => {
  const server = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri());
    const tenant = <T>(fn: () => Promise<T>) => tenantStorage.run({ tenantId: 'tenant' }, fn);
    const agents = createSocialAgentMethods(db);
    const social = createSocialMethods(db);
    const provision = async (definitionId: string) => {
      const { record } = await tenant(() =>
        agents.reserveSocialAgentInstance({
          tenantId: 'tenant',
          ownerUserId: 'owner',
          definitionId,
          updatedBy: 'owner',
        }),
      );
      expect(
        await tenant(() =>
          agents.updateSocialAgent({
            tenantId: 'tenant',
            agentId: record.agentId,
            expectedRevision: 1,
            state: 'active',
            delegations: [],
            updatedBy: 'owner',
          }),
        ),
      ).toBe('updated');
      return record;
    };
    const first = await provision('staff');
    const second = await provision('operating');
    const early = await provision('early-revoke');
    const racing = await provision('racing');
    const lost = await provision('lost-ack');
    const activeRace = await provision('active-race');
    const revokeWins = await provision('revoke-wins');
    const lostActive = await provision('lost-active');
    const lookupRace = await provision('lookup-race');
    let ownerAllowed = true;
    const registry = createSocialAgentPrincipalMethods(db, {
      getAgent: (query) => tenant(() => agents.getSocialAgent(query)),
      hasHumanIdentity: social.hasSocialIdentityByOpenIMUserId,
      // Synthetic session authority only. The actual host must supply its verified owner/session.
      verifyOwner: async () => ownerAllowed,
    });
    const select = (record: typeof first) => ({
      tenantId: 'tenant',
      ownerUserId: 'owner',
      definitionId: record.definitionId!,
      instanceId: record.agentId,
    });
    const [a, replay] = await Promise.all([
      tenant(() => registry.reserve(select(first))),
      tenant(() => registry.reserve(select(first))),
    ]);
    expect(a).toEqual(replay);
    expect(a.state).toBe('pending');
    expect(await tenant(() => registry.getActive(select(first)))).toBeNull();
    expect(
      await tenant(() =>
        registry.getActiveByPrincipal({ tenantId: 'tenant', principalId: a.principalId }),
      ),
    ).toBeNull();
    expect(a.principalId).not.toBe(first.agentId);
    expect(a.principalId).not.toBe(first.openIMUserId);
    const b = await tenant(() => registry.reserve(select(second)));
    expect(b.principalId).not.toBe(a.principalId);
    await expect(
      tenant(() => registry.reserve({ ...select(first), ownerUserId: 'other' })),
    ).rejects.toThrow('SOCIAL_PRINCIPAL_UNAUTHORIZED');
    await expect(
      tenantStorage.run({ tenantId: 'other' }, () => registry.get(select(first))),
    ).rejects.toThrow('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
    ownerAllowed = false;
    await expect(tenant(() => registry.get(select(first)))).rejects.toThrow(
      'SOCIAL_PRINCIPAL_UNAUTHORIZED',
    );
    ownerAllowed = true;
    const active = await tenant(() => registry.activate(select(first), 1));
    expect(active).toMatchObject({ state: 'active', revision: 2, principalId: a.principalId });
    expect(await tenant(() => registry.getActive(select(first)))).toEqual(active);
    expect(
      await tenant(() =>
        registry.getActiveByPrincipal({ tenantId: 'tenant', principalId: a.principalId }),
      ),
    ).toEqual(active);
    expect(
      await tenant(() =>
        registry.getActiveByPrincipal({
          tenantId: 'tenant',
          principalId: `hub_agent_${'0'.repeat(32)}`,
        }),
      ),
    ).toBeNull();
    await expect(
      tenantStorage.run({ tenantId: 'other' }, () =>
        registry.getActiveByPrincipal({ tenantId: 'tenant', principalId: a.principalId }),
      ),
    ).rejects.toThrow('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
    const collision = await db.models.SocialIdentity.collection.insertOne({
      userId: 'human',
      openIMUserId: first.openIMUserId,
      state: 'disabled',
    });
    await expect(tenant(() => registry.getActive(select(first)))).rejects.toThrow(
      'SOCIAL_PRINCIPAL_UNAUTHORIZED',
    );
    await expect(
      tenant(() =>
        registry.getActiveByPrincipal({ tenantId: 'tenant', principalId: a.principalId }),
      ),
    ).rejects.toThrow('SOCIAL_PRINCIPAL_UNAUTHORIZED');
    await db.models.SocialIdentity.collection.deleteOne({ _id: collision.insertedId });
    const revoked = await tenant(() => registry.revoke(select(first), 1));
    expect(revoked).toMatchObject({ state: 'revoked', revision: 3, principalId: a.principalId });
    expect(await tenant(() => registry.getActive(select(first)))).toBeNull();
    expect(
      await tenant(() =>
        registry.getActiveByPrincipal({ tenantId: 'tenant', principalId: a.principalId }),
      ),
    ).toBeNull();
    await expect(tenant(() => registry.activate(select(first), 1))).rejects.toThrow(
      'SOCIAL_PRINCIPAL_REVOKED',
    );
    expect(await tenant(() => registry.reserve(select(first)))).toEqual(revoked);
    const tombstone = await tenant(() => registry.revoke(select(early), 1));
    expect(tombstone).toMatchObject({ state: 'revoked', revision: 1 });
    expect(await tenant(() => registry.reserve(select(early)))).toEqual(tombstone);
    const racePending = await tenant(() => registry.reserve(select(activeRace)));
    const racingResults = await Promise.allSettled([
      tenant(() => registry.activate(select(activeRace), racePending.revision)),
      tenant(() => registry.revoke(select(activeRace), racePending.revision)),
    ]);
    expect(racingResults[1].status).toBe('fulfilled');
    expect((await tenant(() => registry.get(select(activeRace))))?.state).toBe('revoked');
    expect(await tenant(() => registry.getActive(select(activeRace)))).toBeNull();
    const revokeWinsPending = await tenant(() => registry.reserve(select(revokeWins)));
    let releaseCollisionCheck!: () => void;
    let enteredCollisionCheck!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredCollisionCheck = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseCollisionCheck = resolve;
    });
    const blockedRegistry = createSocialAgentPrincipalMethods(db, {
      getAgent: (query) => tenant(() => agents.getSocialAgent(query)),
      verifyOwner: async () => true,
      hasHumanIdentity: async (openIMUserId) => {
        enteredCollisionCheck();
        await release;
        return social.hasSocialIdentityByOpenIMUserId(openIMUserId);
      },
    });
    const lateActivate = tenant(() =>
      blockedRegistry.activate(select(revokeWins), revokeWinsPending.revision),
    );
    await entered;
    expect((await tenant(() => registry.revoke(select(revokeWins), 1)))?.state).toBe('revoked');
    releaseCollisionCheck();
    await expect(lateActivate).rejects.toThrow('SOCIAL_PRINCIPAL_REVOKED');
    const lookupPending = await tenant(() => registry.reserve(select(lookupRace)));
    const lookupActive = await tenant(() =>
      registry.activate(select(lookupRace), lookupPending.revision),
    );
    let releaseLookup!: () => void;
    let enteredLookup!: () => void;
    const lookupEntered = new Promise<void>((resolve) => {
      enteredLookup = resolve;
    });
    const lookupRelease = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const lookupRegistry = createSocialAgentPrincipalMethods(db, {
      getAgent: (query) => tenant(() => agents.getSocialAgent(query)),
      verifyOwner: async () => true,
      hasHumanIdentity: async (openIMUserId) => {
        enteredLookup();
        await lookupRelease;
        return social.hasSocialIdentityByOpenIMUserId(openIMUserId);
      },
    });
    const lateLookup = tenant(() =>
      lookupRegistry.getActiveByPrincipal({
        tenantId: 'tenant',
        principalId: lookupActive.principalId,
      }),
    );
    await lookupEntered;
    expect(
      (await tenant(() => registry.revoke(select(lookupRace), lookupActive.revision)))?.state,
    ).toBe('revoked');
    releaseLookup();
    expect(await lateLookup).toBeNull();
    const pendingLostActive = await tenant(() => registry.reserve(select(lostActive)));
    const activeCollection = db.models.SocialAgentPrincipal.collection;
    const originalUpdate = activeCollection.updateOne.bind(activeCollection);
    const lostUpdate = jest
      .spyOn(activeCollection, 'updateOne')
      .mockImplementationOnce(async (...args) => {
        await originalUpdate(...args);
        throw new Error('synthetic activation acknowledgement lost');
      });
    await expect(
      tenant(() => registry.activate(select(lostActive), pendingLostActive.revision)),
    ).rejects.toThrow('synthetic activation acknowledgement lost');
    lostUpdate.mockRestore();
    expect((await tenant(() => registry.get(select(lostActive))))?.state).toBe('active');
    expect((await tenant(() => registry.revoke(select(lostActive), 1)))?.state).toBe('revoked');
    const [, raceRevoke] = await Promise.all([
      tenant(() => registry.reserve(select(racing))),
      tenant(() => registry.revoke(select(racing), 1)),
    ]);
    expect(raceRevoke?.state).toBe('revoked');
    expect((await tenant(() => registry.get(select(racing))))?.state).toBe('revoked');
    const collection = db.models.SocialAgentPrincipal.collection;
    const originalInsert = collection.insertOne.bind(collection);
    const spy = jest.spyOn(collection, 'insertOne').mockImplementationOnce(async (...args) => {
      await originalInsert(...args);
      throw new Error('synthetic principal acknowledgement lost');
    });
    await expect(tenant(() => registry.reserve(select(lost)))).rejects.toThrow(
      'synthetic principal acknowledgement lost',
    );
    spy.mockRestore();
    const recovered = await tenant(() => registry.get(select(lost)));
    expect(recovered?.state).toBe('pending');
    expect(await tenant(() => registry.reserve(select(lost)))).toEqual(recovered);
  } finally {
    await db.disconnect();
    await server.stop();
  }
}, 60_000);
