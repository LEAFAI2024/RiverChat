import mongoose, { Types } from 'mongoose';
import { PrincipalType } from 'librechat-data-provider';
import { createAdministrationModels } from '../models/administration';
import { runAsSystem, tenantStorage } from '../config/tenantContext';
import { createAdministrationMethods } from './administration';
import { createSystemGrantModel } from '../models/systemGrant';
import { SystemCapabilities } from '../admin/capabilities';
import { createSystemGrantMethods } from './systemGrant';
import { createUserModel } from '../models/user';
import { createRoleModel } from '../models/role';
import { createRoleMethods } from './role';
import { createUserMethods } from './user';

// Logging is an external sink; all persistence, grants and transaction logic remain real.
jest.mock('../config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const uri = process.env.IDENTITY_TEST_MONGO_URI;
const database = `identity_fixture_${process.pid}`;
const ids = {
  owner: new Types.ObjectId(),
  admin: new Types.ObjectId(),
  user: new Types.ObjectId(),
  next: new Types.ObjectId(),
};
let methods: ReturnType<typeof createAdministrationMethods>;
let models: ReturnType<typeof createAdministrationModels>;

beforeAll(async () => {
  if (
    !uri ||
    !uri.startsWith('mongodb://127.0.0.1:27017/') ||
    process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-admin-fixture'
  )
    throw new Error('ISOLATED_IDENTITY_FIXTURE_REQUIRED');
  await mongoose.connect(uri, { dbName: database });
  createUserModel(mongoose);
  createRoleModel(mongoose);
  await createSystemGrantModel(mongoose).init();
  methods = createAdministrationMethods(mongoose);
  models = createAdministrationModels(mongoose);
  await methods.prepareAdministrationIndexes();
});

beforeEach(async () => {
  await Promise.all([
    runAsSystem(() => mongoose.models.User.deleteMany({})),
    models.SystemAdministration.deleteMany({}),
    models.AdministrationAssignment.deleteMany({}),
    models.AdministrationEvent.deleteMany({}),
    mongoose.models.SystemGrant.deleteMany({}),
    mongoose.models.Role.deleteMany({}),
  ]);
  await runAsSystem(() =>
    mongoose.models.User.create([
      {
        _id: ids.owner,
        email: 'owner@identity.invalid',
        provider: 'local',
        emailVerified: true,
        role: 'ADMIN',
      },
      {
        _id: ids.next,
        email: 'next@identity.invalid',
        provider: 'local',
        emailVerified: true,
        role: 'ADMIN',
      },
      {
        _id: ids.admin,
        email: 'admin@identity.invalid',
        provider: 'leaf',
        emailVerified: false,
        role: 'ADMIN',
        tenantId: 'fixture-tenant',
      },
      {
        _id: ids.user,
        email: 'user@identity.invalid',
        provider: 'leaf',
        emailVerified: false,
        role: 'USER',
        tenantId: 'fixture-tenant',
      },
    ]),
  );
  await mongoose.models.Role.create([{ name: 'ADMIN' }, { name: 'USER' }]);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const initialize = () =>
  methods.initializeAdministration({
    operationId: 'initialize-fixture',
    actorUserId: ids.owner.toString(),
    targetUserId: ids.owner.toString(),
    reason: 'Explicit isolated test bootstrap',
  });
const assignment = (revision = 1) => ({
  operationId: `assignment-${revision}`,
  actorUserId: ids.owner.toString(),
  targetUserId: ids.admin.toString(),
  expectedPolicyRevision: revision,
  reason: 'Fixture project administration',
  tenantId: 'fixture-tenant',
  scopeType: 'project' as const,
  scopeId: 'fixture-project',
  active: true,
  expectedAssignmentRevision: 0,
});

describe('single administration authority with real replica-set transactions', () => {
  it('retains all Owner privileges when the Owner is also a company founder', async () => {
    await initialize();
    const input = { tenantId: 'fixture-tenant', companyId: 'abcdefab-cdef-4abc-8def-abcdefabcdef', userId: ids.owner.toString(), operationId: 'owner-founder-001' };
    await methods.bootstrapCompanyFounder(input, async () => true);
    const grants = createSystemGrantMethods(mongoose);
    expect(await grants.hasCapabilityForPrincipals({ principals: [{ principalType: PrincipalType.USER, principalId: ids.owner }], capability: SystemCapabilities.MANAGE_USERS })).toBe(true);
    expect((await methods.readAdministrationAccess(ids.owner.toString())).isOwner).toBe(true);
  });
  it('creates only the verified founder company assignment and never regrants after revocation', async () => {
    await initialize();
    const input = { tenantId: 'fixture-tenant', companyId: 'abcdefab-cdef-4abc-8def-abcdefabcdef', userId: ids.user.toString(), operationId: 'founder-fixture-001' };
    await expect(methods.bootstrapCompanyFounder(input, async () => false)).rejects.toMatchObject({ code: 'ADMINISTRATION_TARGET_INVALID' });
    expect((await methods.listAdministrationAssignments(ids.user.toString()))).toEqual([]);
    await methods.bootstrapCompanyFounder(input, async () => true);
    expect(await methods.hasCompanyFounderReceipt(input)).toBe(true);
    expect(await methods.listAdministrationAssignments(ids.user.toString())).toMatchObject([{ scopeType: 'company', scopeId: input.companyId, active: true }]);
    await methods.changeAdministrationAssignment({ operationId: 'founder-revoke-001', actorUserId: ids.owner.toString(), targetUserId: ids.user.toString(), expectedPolicyRevision: 2, reason: 'Fixture revoke', tenantId: input.tenantId, scopeType: 'company', scopeId: input.companyId, active: false, expectedAssignmentRevision: 1 });
    await methods.bootstrapCompanyFounder(input, async () => true);
    expect(await methods.listAdministrationAssignments(ids.user.toString())).toMatchObject([{ scopeType: 'company', active: false, revision: 2 }]);
    await expect(methods.bootstrapCompanyFounder({ ...input, userId: ids.admin.toString() }, async () => true)).rejects.toMatchObject({ code: 'ADMINISTRATION_OPERATION_CONFLICT' });
  });
  it('blocks Owner demotion through the existing role writer and preserves its authority', async () => {
    await initialize();
    await expect(
      createRoleMethods(mongoose).updateUsersRoleByIds([ids.owner.toString()], 'USER', {
        expectedCurrentRole: 'ADMIN',
      }),
    ).rejects.toThrow('Transfer system ownership');
    expect((await methods.readAdministrationAccess(ids.owner.toString())).policyRevision).toBe(1);
    expect(await mongoose.models.User.findById(ids.owner).lean()).toMatchObject({ role: 'ADMIN' });
  });

  it('serializes Owner transfer against concurrent target demotion', async () => {
    await initialize();
    await Promise.allSettled([
      methods.transferAdministrationOwner({
        operationId: 'race-transfer-role',
        actorUserId: ids.owner.toString(),
        targetUserId: ids.next.toString(),
        expectedPolicyRevision: 1,
        reason: 'Fixture transfer race',
      }),
      createRoleMethods(mongoose).updateUsersRoleByIds([ids.next.toString()], 'USER', {
        expectedCurrentRole: 'ADMIN',
      }),
    ]);
    const policy = await models.SystemAdministration.findById('system').lean();
    expect(policy).not.toBeNull();
    const currentOwner = await mongoose.models.User.findById(policy!.ownerUserId).lean();
    expect(currentOwner).toMatchObject({ role: 'ADMIN' });
    expect(await models.SystemAdministration.countDocuments()).toBe(1);
  });

  it('returns plain account IDs and timestamps for administration APIs', async () => {
    await initialize();
    await methods.changeAdministrationAssignment(assignment());
    expect(await methods.listAdministrationAssignments(ids.admin.toString())).toEqual([
      {
        userId: ids.admin.toString(),
        tenantId: 'fixture-tenant',
        scopeType: 'project',
        scopeId: 'fixture-project',
        active: true,
        revision: 1,
      },
    ]);
    const events = await methods.listAdministrationEvents(ids.admin.toString());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: ids.owner.toString(),
      targetUserId: ids.admin.toString(),
      action: 'assignment_changed',
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(events[0]).not.toHaveProperty('_id');
  });

  it('fails explicitly before initialization, without treating ADMIN as Owner', async () => {
    await expect(methods.readAdministrationAccess(ids.admin.toString())).rejects.toMatchObject({
      code: 'ADMINISTRATION_NOT_INITIALIZED',
    });
  });

  it('initializes exactly one Owner on the existing account and writes its event', async () => {
    await initialize();
    expect(await models.SystemAdministration.countDocuments()).toBe(1);
    expect(await runAsSystem(() => mongoose.models.User.countDocuments())).toBe(4);
    expect((await methods.readAdministrationAccess(ids.owner.toString())).isOwner).toBe(true);
    expect((await methods.readAdministrationAccess(ids.admin.toString())).isOwner).toBe(false);
    expect(await models.AdministrationEvent.countDocuments({ action: 'owner_initialized' })).toBe(
      1,
    );
  });

  it('refuses a second bootstrap and never creates a second Owner', async () => {
    await initialize();
    await expect(
      methods.initializeAdministration({
        operationId: 'second-owner-try',
        actorUserId: ids.owner.toString(),
        targetUserId: ids.next.toString(),
        reason: 'Second bootstrap attempt',
      }),
    ).rejects.toMatchObject({ code: 'OWNER_ALREADY_INITIALIZED' });
    expect((await methods.readAdministrationAccess(ids.owner.toString())).isOwner).toBe(true);
  });

  it('removes legacy role-wide root grants while materializing Owner grants', async () => {
    const retired = await mongoose.models.SystemGrant.create({
      principalType: PrincipalType.ROLE,
      principalId: 'ADMIN',
      capability: SystemCapabilities.MANAGE_ROLES,
    });
    await initialize();
    expect((await methods.listAdministrationEvents())[0].retiredRoleGrants).toEqual([
      { grantId: retired._id.toString(), capability: SystemCapabilities.MANAGE_ROLES },
    ]);
    const grants = createSystemGrantMethods(mongoose);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.owner }],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(true);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [
          { principalType: PrincipalType.USER, principalId: ids.admin },
          { principalType: PrincipalType.ROLE, principalId: 'ADMIN' },
        ],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(false);
  });

  it('refuses missing or externally-owned recovery credentials for Owner', async () => {
    await expect(
      methods.initializeAdministration({
        operationId: 'invalid-owner-try',
        actorUserId: ids.owner.toString(),
        targetUserId: ids.admin.toString(),
        reason: 'Invalid recovery target',
      }),
    ).rejects.toMatchObject({ code: 'ADMINISTRATION_TARGET_INVALID' });
    expect(await models.SystemAdministration.countDocuments()).toBe(0);
    expect(await models.AdministrationEvent.countDocuments()).toBe(0);
  });

  it('prevents self-escalation and preserves data when the actor is not Owner', async () => {
    await initialize();
    await expect(
      methods.changeAdministrationAssignment({
        ...assignment(),
        actorUserId: ids.admin.toString(),
      }),
    ).rejects.toMatchObject({ code: 'ADMINISTRATION_CONFLICT' });
    expect(await models.AdministrationAssignment.countDocuments()).toBe(0);
    expect((await methods.readAdministrationAccess(ids.owner.toString())).policyRevision).toBe(1);
  });

  it('records an exact scoped assignment without granting global role management', async () => {
    await initialize();
    await methods.changeAdministrationAssignment(assignment());
    const access = await methods.readAdministrationAccess(ids.admin.toString());
    expect(access.assignments).toEqual([
      {
        tenantId: 'fixture-tenant',
        scopeType: 'project',
        scopeId: 'fixture-project',
        active: true,
        revision: 1,
      },
    ]);
    const grants = createSystemGrantMethods(mongoose);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.admin }],
        capability: SystemCapabilities.ACCESS_ADMIN,
      }),
    ).toBe(true);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.admin }],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(false);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.admin }],
        capability: SystemCapabilities.READ_USERS,
      }),
    ).toBe(false);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.admin }],
        capability: SystemCapabilities.MANAGE_USERS,
      }),
    ).toBe(false);
  });

  it('rolls back authority revision and grants if the assignment version conflicts', async () => {
    await initialize();
    await methods.changeAdministrationAssignment(assignment());
    await expect(
      methods.changeAdministrationAssignment({
        ...assignment(2),
        expectedAssignmentRevision: 0,
        active: false,
      }),
    ).rejects.toMatchObject({ code: 'ADMINISTRATION_CONFLICT' });
    expect((await methods.readAdministrationAccess(ids.owner.toString())).policyRevision).toBe(2);
    expect((await methods.readAdministrationAccess(ids.admin.toString())).assignments).toHaveLength(
      1,
    );
    expect(await models.AdministrationEvent.countDocuments()).toBe(2);
  });

  it('atomically transfers sole ownership, removing previous root access', async () => {
    await initialize();
    await methods.transferAdministrationOwner({
      operationId: 'transfer-fixture',
      actorUserId: ids.owner.toString(),
      targetUserId: ids.next.toString(),
      expectedPolicyRevision: 1,
      reason: 'Fixture ownership transfer',
    });
    expect((await methods.readAdministrationAccess(ids.next.toString())).isOwner).toBe(true);
    expect((await methods.readAdministrationAccess(ids.owner.toString())).isOwner).toBe(false);
    const grants = createSystemGrantMethods(mongoose);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.owner }],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(false);
    expect(await models.AdministrationEvent.countDocuments({ action: 'owner_transferred' })).toBe(
      1,
    );
  });

  it('allows one concurrent change at the same revision, never two competing Owners', async () => {
    await initialize();
    const input = {
      operationId: 'concurrent-transfer',
      actorUserId: ids.owner.toString(),
      targetUserId: ids.next.toString(),
      expectedPolicyRevision: 1,
      reason: 'Concurrent transfer fixture',
    };
    const results = await Promise.allSettled([
      methods.transferAdministrationOwner(input),
      methods.changeAdministrationAssignment(assignment()),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await models.SystemAdministration.countDocuments()).toBe(1);
    expect(await models.AdministrationEvent.countDocuments()).toBe(2);
  });

  it('keeps the original Owner if a duplicate operation ID prevents the audit append', async () => {
    await initialize();
    await expect(
      methods.transferAdministrationOwner({
        operationId: 'initialize-fixture',
        actorUserId: ids.owner.toString(),
        targetUserId: ids.next.toString(),
        expectedPolicyRevision: 1,
        reason: 'Duplicate operation fixture',
      }),
    ).rejects.toThrow();
    expect((await methods.readAdministrationAccess(ids.owner.toString())).isOwner).toBe(true);
    expect((await methods.readAdministrationAccess(ids.owner.toString())).policyRevision).toBe(1);
  });

  it('adopts an existing direct root grant and revokes it on Owner transfer', async () => {
    const grants = createSystemGrantMethods(mongoose);
    await grants.grantCapability({
      principalType: PrincipalType.USER,
      principalId: ids.owner,
      capability: SystemCapabilities.MANAGE_ROLES,
    });
    await initialize();
    const event = await models.AdministrationEvent.findOne({ action: 'owner_initialized' }).lean();
    expect(event?.adoptedCapabilities).toContain(SystemCapabilities.MANAGE_ROLES);
    await methods.transferAdministrationOwner({
      operationId: 'transfer-adopted',
      actorUserId: ids.owner.toString(),
      targetUserId: ids.next.toString(),
      expectedPolicyRevision: 1,
      reason: 'Adopted grant transfer fixture',
    });
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.owner }],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(false);
  });

  it('executes cross-tenant account verification inside the trusted system context', async () => {
    await tenantStorage.run({ tenantId: 'another-fixture-tenant' }, async () => {
      await initialize();
      expect((await methods.readAdministrationAccess(ids.owner.toString())).isOwner).toBe(true);
      await methods.changeAdministrationAssignment(assignment());
      expect(
        (await methods.readAdministrationAccess(ids.admin.toString())).assignments,
      ).toHaveLength(1);
    });
  });

  it('rejects generic grant and revoke on administration-managed rights', async () => {
    await initialize();
    const grants = createSystemGrantMethods(mongoose);
    const input = {
      principalType: PrincipalType.USER,
      principalId: ids.owner,
      capability: SystemCapabilities.MANAGE_ROLES,
    };
    await expect(grants.revokeCapability(input)).rejects.toMatchObject({
      code: 'ADMINISTRATION_MANAGED_GRANT',
    });
    await expect(grants.grantCapability(input)).rejects.toMatchObject({
      code: 'ADMINISTRATION_MANAGED_GRANT',
    });
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.owner }],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(true);
  });

  it('retains managed rights when generic principal cleanup is invoked', async () => {
    await initialize();
    const grants = createSystemGrantMethods(mongoose);
    expect(await grants.deleteGrantsForPrincipal(PrincipalType.USER, ids.owner)).toEqual([]);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.owner }],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(true);
  });

  it('compares account IDs by identity rather than hex letter case', async () => {
    await initialize();
    await expect(
      methods.transferAdministrationOwner({
        operationId: 'case-transfer-fixture',
        actorUserId: ids.owner.toString(),
        targetUserId: ids.owner.toString().toUpperCase(),
        expectedPolicyRevision: 1,
        reason: 'Same identity uppercase',
      }),
    ).rejects.toMatchObject({ code: 'ADMINISTRATION_TARGET_INVALID' });
    await methods.changeAdministrationAssignment({
      ...assignment(),
      targetUserId: ids.owner.toString().toUpperCase(),
    });
    const grants = createSystemGrantMethods(mongoose);
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.owner }],
        capability: SystemCapabilities.MANAGE_ROLES,
      }),
    ).toBe(true);
  });

  it('records adoption of a pre-existing entry grant when assigning a scoped Admin', async () => {
    await initialize();
    const grants = createSystemGrantMethods(mongoose);
    await grants.grantCapability({
      principalType: PrincipalType.USER,
      principalId: ids.admin,
      capability: SystemCapabilities.ACCESS_ADMIN,
    });
    await methods.changeAdministrationAssignment(assignment());
    const event = await models.AdministrationEvent.findOne({ action: 'assignment_changed' }).lean();
    expect(event?.adoptedCapabilities).toEqual([SystemCapabilities.ACCESS_ADMIN]);
    await methods.changeAdministrationAssignment({
      ...assignment(2),
      active: false,
      expectedAssignmentRevision: 1,
    });
    expect(
      await grants.hasCapabilityForPrincipals({
        principals: [{ principalType: PrincipalType.USER, principalId: ids.admin }],
        capability: SystemCapabilities.ACCESS_ADMIN,
      }),
    ).toBe(false);
  });
});

describe('multiple project administrators', () => {
  it('lets only the Owner grant two independent administrators and revoke one', async () => {
    await initialize();
    await methods.changeAdministrationAssignment(assignment());
    await methods.changeAdministrationAssignment({
      ...assignment(2),
      targetUserId: ids.next.toString(),
    });
    expect((await methods.readAdministrationAccess(ids.admin.toString())).assignments).toHaveLength(
      1,
    );
    expect((await methods.readAdministrationAccess(ids.next.toString())).assignments).toHaveLength(
      1,
    );
    await expect(
      methods.changeAdministrationAssignment({
        ...assignment(3),
        actorUserId: ids.admin.toString(),
        targetUserId: ids.user.toString(),
      }),
    ).rejects.toMatchObject({ code: 'ADMINISTRATION_CONFLICT' });
    expect((await methods.readAdministrationAccess(ids.owner.toString())).policyRevision).toBe(3);
    expect((await methods.readAdministrationAccess(ids.user.toString())).assignments).toHaveLength(
      0,
    );
    await methods.changeAdministrationAssignment({
      ...assignment(3),
      active: false,
      expectedAssignmentRevision: 1,
    });
    expect((await methods.readAdministrationAccess(ids.admin.toString())).assignments).toHaveLength(
      0,
    );
    expect((await methods.readAdministrationAccess(ids.next.toString())).assignments).toHaveLength(
      1,
    );
  });
});

describe('organization retention admission', () => {
  it('refuses bootstrap while an existing account erasure is in progress', async () => {
    await runAsSystem(
      async () =>
        await mongoose.models.User.updateOne(
          { _id: ids.user },
          { $set: { tenantId: 'target-tenant', agentTriggerDeletionStartedAt: new Date() } },
        ),
    );
    await expect(
      tenantStorage.run({ tenantId: 'different-tenant' }, initialize),
    ).rejects.toMatchObject({ code: 'ACCOUNT_ERASURE_IN_PROGRESS' });
    expect(await models.SystemAdministration.countDocuments()).toBe(0);
  });

  it('leaves registration rollback available before organization administration is initialized', async () => {
    await expect(
      createUserMethods(mongoose).assertAccountErasureAllowed(),
    ).resolves.toBeUndefined();
  });

  it('blocks new and recovered deletion fences without mutating the retained account', async () => {
    await initialize();
    const users = createUserMethods(mongoose);
    for (const operation of [
      () => users.assertAccountErasureAllowed(),
      () => users.beginAgentTriggerUserDeletion(ids.user.toString(), new Date()),
      () => users.recoverStaleAgentTriggerUserDeletion(ids.user.toString(), new Date()),
    ]) {
      await expect(operation()).rejects.toMatchObject({
        code: 'ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN',
      });
    }
    const user = await runAsSystem(() => mongoose.models.User.findById(ids.user).lean());
    expect(user).not.toBeNull();
    expect(user).not.toHaveProperty('agentTriggerDeletionStartedAt');
  });

  it('does not admit erasure when the policy database read fails', async () => {
    const read = jest
      .spyOn(models.SystemAdministration, 'exists')
      .mockRejectedValueOnce(new Error('policy unavailable'));
    try {
      await expect(createUserMethods(mongoose).assertAccountErasureAllowed()).rejects.toThrow(
        'policy unavailable',
      );
    } finally {
      read.mockRestore();
    }
  });
});
