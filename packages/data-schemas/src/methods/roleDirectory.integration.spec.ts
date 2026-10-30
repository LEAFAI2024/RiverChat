import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { mkdtemp, readFile, readdir, unlink, rmdir, writeFile } from 'node:fs/promises';
import {
  PermissionTypes,
  Permissions,
  PrincipalType,
  PermissionBits,
  ResourceType,
} from 'librechat-data-provider';
import {
  createMCPAuthorityMethods,
  createMCPAuthorityBootRevision,
  createMCPAuthorityConfigSourceRevision,
  createMCPAuthorityCredentialRevision,
} from './mcpAuthority';
import { getTenantId, tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createUserRoleMergeFileOperator } from '../migrations/userRole';
import { runUserRoleMergeCli } from '../migrations/userRoleCli';
import { createUserRoleMergeMethods } from './roleMerge';
import { createUserGroupMethods } from './userGroup';
import { createRoleMethods } from './role';
import { createSystemGrantMethods } from './systemGrant';
import { SystemCapabilities } from '~/admin/capabilities';
import { resetTenantStrictCache } from '~/tenant/policy';
import { createAclEntryMethods } from './aclEntry';
import { createModels } from '../models';

const tenantId = 'canonical-role-test';
const policy = { tenantId, includeLegacyUnscoped: true };
const getUserRoleDirectory = async () => policy;
let server: MongoMemoryReplSet;
let models: ReturnType<typeof createModels>;
let roles: ReturnType<typeof createRoleMethods>;
let legacyId: Types.ObjectId;
let canonicalId: Types.ObjectId;
let legacyUserId: Types.ObjectId;
let scopedUserId: Types.ObjectId;
const savedBackups: string[] = [];
const merge = () =>
  createUserRoleMergeMethods(mongoose, {
    getUserRoleDirectory,
    // This isolated per-test replica set has no other writers or role-cache publishers.
    withRoleWritersFenced: async (_scope, operation) => operation(async () => {}),
    persistBackup: async (plan) => {
      savedBackups.push(plan.before);
      return `verified-test-backup:${plan.sha256}`;
    },
  });

beforeAll(async () => {
  server = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(server.getUri());
  models = createModels(mongoose);
  await Promise.all([models.Role.init(), models.User.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await runAsSystem(async () => {
    await Promise.all([models.Role.deleteMany({}), models.User.deleteMany({})]);
    const legacy = await models.Role.create({
      name: 'USER',
      description: 'Legacy definition',
      permissions: { LEAF_WHATSAPP: { USE: false, READ: false } },
    });
    legacyId = legacy._id;
    const canonical = await tenantStorage.run({ tenantId }, async () =>
      models.Role.create({
        name: 'USER',
        description: 'Retained definition',
        permissions: { LEAF_WHATSAPP: { USE: true, READ: true } },
      }),
    );
    canonicalId = canonical._id;
    await tenantStorage.run({ tenantId }, async () =>
      models.Role.create({ name: 'ADMIN', permissions: { LEAF_VOICE: { READ: true } } }),
    );
    const legacyUser = await models.User.create({
      name: 'Legacy fixture',
      email: 'legacy@test.invalid',
      role: 'USER',
      provider: 'local',
    });
    legacyUserId = legacyUser._id;
    const scopedUser = await tenantStorage.run({ tenantId }, async () =>
      models.User.create({
        name: 'Scoped fixture',
        email: 'scoped@test.invalid',
        role: 'USER',
        provider: 'local',
      }),
    );
    scopedUserId = scopedUser._id;
  });
  savedBackups.length = 0;
  roles = createRoleMethods(mongoose, { getUserRoleDirectory });
});

test('list, detail and edits select one USER while keeping user identities unchanged', async () => {
  const listed = await roles.listRoles();
  expect(listed.filter((role) => role.name === 'USER').map((role) => role._id.toString())).toEqual([
    canonicalId.toString(),
  ]);
  expect(await roles.countRoles()).toBe(2);
  expect((await roles.getRoleByName('USER'))._id.toString()).toBe(canonicalId.toString());
  await roles.updateAccessPermissions('USER', {
    [PermissionTypes.LEAF_WHATSAPP]: { [Permissions.READ]: false },
  });
  await tenantStorage.run({ tenantId }, async () => {
    expect((await roles.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(false);
  });
  const users = await runAsSystem(async () => models.User.find({}).select('_id tenantId').lean());
  const legacy = users.find((user) => user._id.equals(legacyUserId));
  const scoped = users.find((user) => user._id.equals(scopedUserId));
  expect(legacy).not.toHaveProperty('tenantId');
  expect(scoped?.tenantId).toBe(tenantId);
});

test('role member queries preserve the authenticated identity scope', async () => {
  await tenantStorage.run({ tenantId }, async () => {
    const members = await roles.listUsersByRole('USER');
    expect(members.map((user) => user._id.toString())).toEqual([scopedUserId.toString()]);
    expect(getTenantId()).toBe(tenantId);
  });
});

test('base and scoped role reads share the canonical cache after permission revocation', async () => {
  const entries = new Map<string, unknown>();
  const cache = {
    get: async (key: string) => entries.get(key),
    set: async (key: string, value: unknown) => {
      entries.set(key, value);
    },
    delete: async (key: string) => entries.delete(key),
  };
  const cached = createRoleMethods(mongoose, { getUserRoleDirectory, getCache: () => cache });
  const initial = await cached.getRoleByName('USER');
  expect(initial.permissions.LEAF_WHATSAPP?.READ).toBe(true);
  entries.set('USER', initial);
  await tenantStorage.run({ tenantId }, async () => {
    await cached.updateAccessPermissions('USER', { LEAF_WHATSAPP: { READ: false } });
  });
  expect(entries.has('USER')).toBe(false);
  expect((await cached.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(false);
  expect(entries.has(`USER:${tenantId}`)).toBe(true);
});

test('principal search returns one USER definition after mapping', async () => {
  const methods = createUserGroupMethods(mongoose, { getUserRoleDirectory });
  const principals = await methods.searchPrincipals('USER', 10, [PrincipalType.ROLE]);
  expect(principals).toHaveLength(1);
  expect(principals[0].id).toBe('USER');
});

test('another tenant retains its own definition and cannot edit the canonical role', async () => {
  await tenantStorage.run({ tenantId: 'foreign-role-test' }, async () => {
    const other = await models.Role.create({
      name: 'USER',
      permissions: { LEAF_WHATSAPP: { USE: false } },
    });
    expect((await roles.getRoleByName('USER'))._id.toString()).toBe(other._id.toString());
    await roles.updateRoleByName('USER', { description: 'Foreign edit' });
  });
  expect((await roles.getRoleByName('USER')).description).toBe('Retained definition');
});

test('missing canonical USER is an error and startup cannot replace it with the legacy role', async () => {
  await runAsSystem(async () => models.Role.deleteOne({ _id: canonicalId }));
  await expect(roles.getRoleByName('USER')).rejects.toThrow(
    'USER_ROLE_DIRECTORY_CANONICAL_MISSING',
  );
  await expect(runAsSystem(() => roles.initializeRoles())).rejects.toThrow(
    'USER_ROLE_DIRECTORY_CANONICAL_MISSING',
  );
  expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(1);
});

test('dry run saves nothing; apply requires verified backup, retains canonical permissions and is reversible', async () => {
  const methods = merge();
  const plan = await runAsSystem(() =>
    methods.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  expect(savedBackups).toHaveLength(0);
  expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(2);
  const receipt = await runAsSystem(() => methods.apply(plan));
  expect(savedBackups).toEqual([plan.before]);
  expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(1);
  expect((await roles.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(true);
  await runAsSystem(() => methods.rollback(receipt));
  expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(2);
  expect((await runAsSystem(async () => models.Role.findById(legacyId)))?.description).toBe(
    'Legacy definition',
  );
});

test('changed canonical or legacy permissions abort the entire merge', async () => {
  for (const changedId of [canonicalId, legacyId]) {
    const methods = merge();
    const plan = await runAsSystem(() =>
      methods.prepare({
        legacyId: legacyId.toString(),
        canonicalId: canonicalId.toString(),
        tenantId,
      }),
    );
    await runAsSystem(async () =>
      models.Role.updateOne(
        { _id: changedId },
        { $set: { 'permissions.LEAF_WHATSAPP.UPDATE': true }, $inc: { __v: 1 } },
      ),
    );
    await expect(runAsSystem(() => methods.apply(plan))).rejects.toThrow('USER_ROLE_MERGE_');
    expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(2);
  }
});

test('backup failure, forged plan and unauthorized calls cannot delete roles', async () => {
  const methods = merge();
  await expect(
    methods.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  ).rejects.toThrow('OPERATOR_REQUIRED');
  const plan = await runAsSystem(() =>
    methods.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  const failedBackup = createUserRoleMergeMethods(mongoose, {
    getUserRoleDirectory,
    withRoleWritersFenced: async (_scope, operation) => operation(async () => {}),
    persistBackup: async () => {
      throw new Error('BACKUP_FAILED');
    },
  });
  await expect(runAsSystem(() => failedBackup.apply(plan))).rejects.toThrow('BACKUP_FAILED');
  await expect(runAsSystem(() => methods.apply({ ...plan, before: '{}' }))).rejects.toThrow(
    'BACKUP_INVALID',
  );
  expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(2);
});

test('startup after merge never recreates the base USER', async () => {
  const methods = merge();
  const plan = await runAsSystem(() =>
    methods.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  await runAsSystem(() => methods.apply(plan));
  await runAsSystem(() => roles.initializeRoles());
  expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(1);
  expect((await roles.getRoleByName('USER'))._id.toString()).toBe(canonicalId.toString());
});

test('file operator preserves verified full backups and apply/rollback receipts', async () => {
  const recordDirectory = await mkdtemp(join(tmpdir(), 'user-role-operator-'));
  try {
    const operator = createUserRoleMergeFileOperator(mongoose, {
      recordDirectory,
      recordStorage: { verifyDirectory: async () => {}, verifyFile: async () => {} },
      getUserRoleDirectory,
      // Isolated fixture has no other writers or cache publishers.
      withRoleWritersFenced: async (_scope, operation) => operation(async () => {}),
    });
    const planned = await runAsSystem(() =>
      operator.dryRun({
        legacyId: legacyId.toString(),
        canonicalId: canonicalId.toString(),
        tenantId,
      }),
    );
    expect(JSON.parse(await readFile(planned.planPath, 'utf8'))).toEqual(planned.plan);
    const applied = await runAsSystem(() => operator.apply(planned.plan));
    expect(await readFile(applied.receipt.backupRef, 'utf8')).toBe(planned.plan.before);
    expect(JSON.parse(await readFile(applied.receiptPath, 'utf8'))).toEqual(applied.receipt);
    await runAsSystem(() => operator.rollback(applied.receipt));
    expect(await runAsSystem(async () => models.Role.countDocuments({ name: 'USER' }))).toBe(2);
  } finally {
    // The test owns this exact mkdtemp directory; unlink its direct files, without recursive deletion.
    for (const name of await readdir(recordDirectory)) await unlink(join(recordDirectory, name));
    await rmdir(recordDirectory);
  }
});

test('MCP authority uses the canonical definition for an unchanged legacy identity and sees revocation', async () => {
  await roles.updateAccessPermissions('USER', { MCP_SERVERS: { USE: true } });
  const methods = merge();
  const plan = await runAsSystem(() =>
    methods.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  await runAsSystem(() => methods.apply(plan));
  const authority = createMCPAuthorityMethods(mongoose, { getUserRoleDirectory });
  const resolvedConfig = { type: 'sse' as const, url: 'https://role-directory.test.invalid/mcp' };
  const boot = createMCPAuthorityBootRevision('role-directory-boot', {
    mcpServers: { 'role-directory-server': resolvedConfig },
  });
  const proof = await authority.resolveMCPAuthorityProof({
    userId: legacyUserId.toString(),
    boot,
    targets: [
      {
        serverName: 'role-directory-server',
        source: 'config',
        sourceRevision: createMCPAuthorityConfigSourceRevision(boot.digest, []),
        expectedCredentialRevision: createMCPAuthorityCredentialRevision([], []),
        expectedOAuthGrantGeneration: null,
        resolvedConfig,
      },
    ],
  });
  await roles.updateAccessPermissions('USER', { MCP_SERVERS: { USE: false } });
  await expect(
    authority.assertMCPAuthorityProofsCurrent({ proofs: [proof], boot }),
  ).rejects.toEqual(expect.objectContaining({ reason: 'mcp_use_revoked' }));
});

test('ADMIN merge requires the selected voice-read permission and preserves it after retirement', async () => {
  const legacy = await runAsSystem(() =>
    models.Role.create({ name: 'ADMIN', permissions: { LEAF_VOICE: { READ: false } } }),
  );
  const canonical = await tenantStorage.run({ tenantId }, () =>
    models.Role.findOne({ name: 'ADMIN' }).lean().exec(),
  );
  expect(canonical).toBeTruthy();
  const methods = merge();
  const plan = await runAsSystem(() =>
    methods.prepare({
      roleName: 'ADMIN',
      legacyId: legacy._id.toString(),
      canonicalId: canonical!._id.toString(),
      tenantId,
    }),
  );
  const receipt = await runAsSystem(() => methods.apply(plan));
  expect((await roles.getRoleByName('ADMIN')).permissions.LEAF_VOICE?.READ).toBe(true);
  expect(await runAsSystem(() => models.Role.countDocuments({ name: 'ADMIN' }))).toBe(1);
  await runAsSystem(() => methods.rollback(receipt));
  expect(await runAsSystem(() => models.Role.countDocuments({ name: 'ADMIN' }))).toBe(2);
});

test('ADMIN merge refuses unapproved permission differences', async () => {
  const legacy = await runAsSystem(() =>
    models.Role.create({
      name: 'ADMIN',
      permissions: { LEAF_VOICE: { READ: false }, LEAF_WHATSAPP: { READ: false } },
    }),
  );
  const canonical = await tenantStorage.run({ tenantId }, () =>
    models.Role.findOne({ name: 'ADMIN' }).lean().exec(),
  );
  await expect(
    runAsSystem(() =>
      merge().prepare({
        roleName: 'ADMIN',
        legacyId: legacy._id.toString(),
        canonicalId: canonical!._id.toString(),
        tenantId,
      }),
    ),
  ).rejects.toThrow('ADMIN_ROLE_MERGE_PERMISSIONS_CHANGED');
});

test('legacy member assignment fences the canonical roles without changing identity scope', async () => {
  await runAsSystem(() =>
    roles.updateUsersRoleByIds([legacyUserId.toString()], 'ADMIN', { expectedTenantId: null }),
  );
  const user = await runAsSystem(() => models.User.findById(legacyUserId).lean().exec());
  expect(user?.role).toBe('ADMIN');
  expect(user?.tenantId).toBeUndefined();
});

test('other tenant system roles remain visible and retain their own permissions', async () => {
  await tenantStorage.run({ tenantId: 'other-tenant' }, async () => {
    await models.Role.create({ name: 'USER', permissions: { LEAF_WHATSAPP: { READ: false } } });
    await models.Role.create({ name: 'ADMIN', permissions: { LEAF_VOICE: { READ: false } } });
    expect((await roles.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(false);
    expect((await roles.getRoleByName('ADMIN')).permissions.LEAF_VOICE?.READ).toBe(false);
  });
  const list = await runAsSystem(() => roles.listRoles());
  expect(
    list
      .filter((role) => role.tenantId === 'other-tenant')
      .map((role) => role.name)
      .sort(),
  ).toEqual(['ADMIN', 'USER']);
});

test('migration supports explicit null base tenant and rollback preserves null exactly', async () => {
  await runAsSystem(async () => {
    await models.Role.collection.updateOne({ _id: legacyId }, { $set: { tenantId: null } });
  });
  const methods = merge();
  const plan = await runAsSystem(() =>
    methods.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  const receipt = await runAsSystem(() => methods.apply(plan));
  await runAsSystem(() => methods.rollback(receipt));
  const restored = await models.Role.collection.findOne({ _id: legacyId });
  expect(Object.prototype.hasOwnProperty.call(restored, 'tenantId')).toBe(true);
  expect(restored?.tenantId).toBeNull();
});

test('migration CAS rejects changing legacy scope from missing to null after prepare', async () => {
  const methods = merge();
  const plan = await runAsSystem(() =>
    methods.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  await models.Role.collection.updateOne({ _id: legacyId }, { $set: { tenantId: null } });
  await expect(runAsSystem(() => methods.apply(plan))).rejects.toThrow(
    'USER_ROLE_MERGE_LEGACY_CHANGED',
  );
});

test('canonical role membership includes both mapped scopes and excludes another tenant', async () => {
  await tenantStorage.run({ tenantId: 'other-tenant' }, () =>
    models.User.create({
      name: 'Other',
      email: 'other@test.invalid',
      role: 'USER',
      provider: 'local',
    }),
  );
  const [users, total] = await runAsSystem(() =>
    Promise.all([roles.listUsersByRoleId(canonicalId), roles.countUsersByRoleId(canonicalId)]),
  );
  expect(users.map((user) => user._id.toString()).sort()).toEqual(
    [legacyUserId.toString(), scopedUserId.toString()].sort(),
  );
  expect(total).toBe(2);
  expect(await runAsSystem(() => roles.roleAllowsMemberScope(canonicalId, null))).toBe(true);
  expect(await runAsSystem(() => roles.roleAllowsMemberScope(canonicalId, tenantId))).toBe(true);
  expect(await runAsSystem(() => roles.roleAllowsMemberScope(canonicalId, 'other-tenant'))).toBe(
    false,
  );
});

test('mapped member cannot remove the last ADMIN in the member scope', async () => {
  await runAsSystem(() =>
    models.User.updateOne({ _id: legacyUserId }, { $set: { role: 'ADMIN' } }),
  );
  await expect(
    runAsSystem(() =>
      roles.updateUsersRoleByIds([legacyUserId.toString()], 'USER', {
        expectedCurrentRole: 'ADMIN',
        expectedTenantId: null,
        minimumRemainingInRole: 1,
      }),
    ),
  ).rejects.toThrow();
  expect((await runAsSystem(() => models.User.findById(legacyUserId).lean().exec()))?.role).toBe(
    'ADMIN',
  );
});

test('system merge uses the shared role locks and rejects missing distributed coordination', async () => {
  const scope = { roleName: 'USER' as const, tenantId };
  await expect(
    runAsSystem(() => roles.withSystemRoleWritersFenced(scope, async () => undefined)),
  ).rejects.toThrow('ROLE_FENCE_CROSS_PROCESS_CACHE_REQUIRED');
  const held = new Map<string, string>();
  const observed: string[] = [];
  const values = new Map<string, unknown>();
  const cache = {
    crossProcess: true,
    lockWaitMs: 0,
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => values.set(key, value),
    delete: async (key: string) => values.delete(key),
    acquireLock: async (key: string) => {
      if (held.has(key)) return null;
      observed.push(key);
      held.set(key, key);
      return key;
    },
    renewLock: async (key: string, token: string) => held.get(key) === token,
    releaseLock: async (key: string, token: string) => {
      if (held.get(key) === token) held.delete(key);
    },
  };
  const lockedRoles = createRoleMethods(mongoose, { getUserRoleDirectory, getCache: () => cache });
  const operator = createUserRoleMergeMethods(mongoose, {
    getUserRoleDirectory,
    getCache: () => cache,
    withRoleWritersFenced: lockedRoles.withSystemRoleWritersFenced,
    persistBackup: async () => 'test-verified-backup',
  });
  const plan = await runAsSystem(() =>
    operator.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  await runAsSystem(() => operator.apply(plan));
  expect(observed).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/USER$/),
      expect.stringMatching(/USER:canonical-role-test$/),
    ]),
  );
  expect(held.size).toBe(0);
  expect(await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId }))).toBeNull();
});

test('losing a shared role lock aborts the merge before the legacy role is deleted', async () => {
  const held = new Map<string, string>();
  let renewals = 0;
  const cache = {
    crossProcess: true,
    get: async () => undefined,
    set: async () => undefined,
    delete: async () => true,
    acquireLock: async (key: string) => {
      held.set(key, key);
      return key;
    },
    renewLock: async (key: string, token: string) => {
      renewals += 1;
      return renewals <= 2 && held.get(key) === token;
    },
    releaseLock: async (key: string) => held.delete(key),
  };
  const lockedRoles = createRoleMethods(mongoose, { getUserRoleDirectory, getCache: () => cache });
  const operator = createUserRoleMergeMethods(mongoose, {
    getUserRoleDirectory,
    getCache: () => cache,
    withRoleWritersFenced: lockedRoles.withSystemRoleWritersFenced,
    persistBackup: async () => 'test-verified-backup',
  });
  const plan = await runAsSystem(() =>
    operator.prepare({
      legacyId: legacyId.toString(),
      canonicalId: canonicalId.toString(),
      tenantId,
    }),
  );
  await expect(runAsSystem(() => operator.apply(plan))).rejects.toThrow('ownership was lost');
  expect(await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId }))).not.toBeNull();
  expect(held.size).toBe(0);
});

test('merge preserves grant and ACL results, including existing unscoped ACL behavior', async () => {
  const priorStrict = process.env.TENANT_ISOLATION_STRICT;
  delete process.env.TENANT_ISOLATION_STRICT;
  resetTenantStrictCache();
  try {
    const grants = createSystemGrantMethods(mongoose);
    const acl = createAclEntryMethods(mongoose);
    const principal = [{ principalType: PrincipalType.ROLE, principalId: 'USER' }];
    const resource = new Types.ObjectId();
    const otherTenant = 'other-tenant';
    await runAsSystem(async () => {
      await Promise.all([models.SystemGrant.deleteMany({}), models.AclEntry.deleteMany({})]);
      await grants.grantCapability({
        principalType: PrincipalType.ROLE,
        principalId: 'USER',
        capability: SystemCapabilities.READ_USERS,
      });
      await grants.grantCapability({
        principalType: PrincipalType.ROLE,
        principalId: 'USER',
        capability: SystemCapabilities.READ_CONFIGS,
        tenantId,
      });
    });
    await tenantStorage.run({ tenantId }, () =>
      acl.grantPermission(
        PrincipalType.ROLE,
        'USER',
        ResourceType.AGENT,
        resource,
        PermissionBits.VIEW,
      ),
    );
    const snapshot = async () => {
      const checkGrant = (
        scope: string | undefined,
        capability: typeof SystemCapabilities.READ_USERS | typeof SystemCapabilities.READ_CONFIGS,
      ) =>
        runAsSystem(() =>
          grants.hasCapabilityForPrincipals({ principals: principal, capability, tenantId: scope }),
        );
      const checkAcl = (scope: string | undefined) =>
        tenantStorage.run({ tenantId: scope }, () =>
          acl.hasPermission(principal, ResourceType.AGENT, resource, PermissionBits.VIEW),
        );
      return Promise.all([
        checkGrant(undefined, SystemCapabilities.READ_USERS),
        checkGrant(tenantId, SystemCapabilities.READ_USERS),
        checkGrant(otherTenant, SystemCapabilities.READ_USERS),
        checkGrant(undefined, SystemCapabilities.READ_CONFIGS),
        checkGrant(tenantId, SystemCapabilities.READ_CONFIGS),
        checkGrant(otherTenant, SystemCapabilities.READ_CONFIGS),
        checkAcl(undefined),
        checkAcl(tenantId),
        checkAcl(otherTenant),
      ]);
    };
    const before = await snapshot();
    expect(before).toEqual([true, true, true, false, true, false, true, true, false]);
    const operator = merge();
    const plan = await runAsSystem(() =>
      operator.prepare({
        legacyId: legacyId.toString(),
        canonicalId: canonicalId.toString(),
        tenantId,
      }),
    );
    await runAsSystem(() => operator.apply(plan));
    expect(await snapshot()).toEqual(before);
  } finally {
    if (priorStrict === undefined) delete process.env.TENANT_ISOLATION_STRICT;
    else process.env.TENANT_ISOLATION_STRICT = priorStrict;
    resetTenantStrictCache();
  }
});

test('fresh startup after USER and ADMIN merges does not recreate either base role', async () => {
  const baseAdmin = await runAsSystem(() =>
    models.Role.create({ name: 'ADMIN', permissions: { LEAF_VOICE: { READ: false } } }),
  );
  const retainedAdmin = await tenantStorage.run({ tenantId }, () =>
    models.Role.findOne({ name: 'ADMIN' }).lean().exec(),
  );
  if (!retainedAdmin) throw new Error('Retained ADMIN fixture missing');
  const thirdTenant = 'startup-other-tenant';
  const otherRoles = await tenantStorage.run({ tenantId: thirdTenant }, () =>
    Promise.all([
      models.Role.create({ name: 'USER', permissions: { LEAF_WHATSAPP: { READ: false } } }),
      models.Role.create({ name: 'ADMIN', permissions: { LEAF_VOICE: { READ: false } } }),
    ]),
  );
  const operator = merge();
  for (const input of [
    { roleName: 'USER' as const, legacyId, retainedId: canonicalId },
    { roleName: 'ADMIN' as const, legacyId: baseAdmin._id, retainedId: retainedAdmin._id },
  ]) {
    const plan = await runAsSystem(() =>
      operator.prepare({
        roleName: input.roleName,
        legacyId: input.legacyId.toString(),
        canonicalId: input.retainedId.toString(),
        tenantId,
      }),
    );
    await runAsSystem(() => operator.apply(plan));
  }
  // A new methods instance models a new process with no retained in-process role locks or cache.
  const freshRoles = createRoleMethods(mongoose, { getUserRoleDirectory });
  await runAsSystem(() => freshRoles.initializeRoles());
  await runAsSystem(() => freshRoles.initializeRoles());
  const records = await runAsSystem(() =>
    models.Role.collection
      .find({
        name: { $in: ['USER', 'ADMIN'] },
      })
      .toArray(),
  );
  expect(records).toHaveLength(4);
  expect(records.filter((role) => role.tenantId == null)).toHaveLength(0);
  expect(records.map((role) => role._id.toString()).sort()).toEqual(
    [canonicalId, retainedAdmin._id, ...otherRoles.map((role) => role._id)]
      .map((id) => id.toString())
      .sort(),
  );
  expect((await freshRoles.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(true);
  expect((await freshRoles.getRoleByName('ADMIN')).permissions.LEAF_VOICE?.READ).toBe(true);
  const otherAdmin = records.find((role) => role._id.equals(otherRoles[1]._id));
  expect(otherAdmin?.permissions.LEAF_VOICE?.READ).toBe(false);
});

test('operator CLI backs up, applies and rolls back through the shared lock adapter', async () => {
  const recordDirectory = await mkdtemp(join(tmpdir(), 'role-cli-'));
  const held = new Map<string, string>();
  const cache = {
    crossProcess: true,
    get: async () => undefined,
    set: async () => undefined,
    delete: async () => true,
    acquireLock: async (key: string) => {
      if (held.has(key)) return null;
      held.set(key, key);
      return key;
    },
    renewLock: async (key: string, token: string) => held.get(key) === token,
    releaseLock: async (key: string) => held.delete(key),
  };
  const roleMethods = createRoleMethods(mongoose, { getUserRoleDirectory, getCache: () => cache });
  const messages: string[] = [];
  const errors: string[] = [];
  const deps = {
    connect: async () => undefined,
    disconnect: async () => undefined,
    runAsSystem,
    createOperator: (dir: string) =>
      createUserRoleMergeFileOperator(mongoose, {
        recordDirectory: dir,
        recordStorage: { verifyDirectory: async () => {}, verifyFile: async () => {} },
        getUserRoleDirectory,
        getCache: () => cache,
        withRoleWritersFenced: roleMethods.withSystemRoleWritersFenced,
      }),
    write: (message: string) => messages.push(message),
    writeError: (message: string) => errors.push(message),
  };
  try {
    expect(
      await runUserRoleMergeCli(
        ['dry-run', 'USER', legacyId.toString(), canonicalId.toString(), tenantId, recordDirectory],
        deps,
      ),
    ).toBe(0);
    const planName = (await readdir(recordDirectory)).find((name) =>
      name.startsWith('user-role-plan-'),
    );
    if (!planName) throw new Error('Missing test plan');
    const planPath = join(recordDirectory, planName);
    expect(await runUserRoleMergeCli(['apply', planPath, dirname(recordDirectory)], deps)).toBe(1);
    expect(errors).toContain('Role operation failed: USER_ROLE_MERGE_RECORD_PATH_INVALID');
    expect(
      await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId })),
    ).not.toBeNull();
    const withoutSharedLock = {
      ...deps,
      createOperator: (dir: string) =>
        createUserRoleMergeFileOperator(mongoose, {
          recordDirectory: dir,
          recordStorage: { verifyDirectory: async () => {}, verifyFile: async () => {} },
          getUserRoleDirectory,
          withRoleWritersFenced: roles.withSystemRoleWritersFenced,
        }),
    };
    expect(await runUserRoleMergeCli(['apply', planPath, recordDirectory], withoutSharedLock)).toBe(
      1,
    );
    expect(errors).toContain('Role operation failed: ROLE_FENCE_CROSS_PROCESS_CACHE_REQUIRED');
    expect(
      await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId })),
    ).not.toBeNull();
    expect(await runUserRoleMergeCli(['apply', planPath, recordDirectory], deps)).toBe(0);
    const receiptName = (await readdir(recordDirectory)).find((name) =>
      name.startsWith('user-role-applied-'),
    );
    if (!receiptName) throw new Error('Missing test receipt');
    expect(await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId }))).toBeNull();
    expect(
      await runUserRoleMergeCli(
        ['rollback', join(recordDirectory, receiptName), recordDirectory],
        deps,
      ),
    ).toBe(0);
    expect(
      await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId })),
    ).not.toBeNull();
    expect(held.size).toBe(0);
  } finally {
    for (const name of await readdir(recordDirectory)) await unlink(join(recordDirectory, name));
    await rmdir(recordDirectory);
  }
});

test('receipt write failure reports committed status and preserves the backup for inspection', async () => {
  const recordDirectory = await mkdtemp(join(tmpdir(), 'role-receipt-failure-'));
  try {
    const operator = createUserRoleMergeFileOperator(mongoose, {
      recordDirectory,
      recordStorage: { verifyDirectory: async () => {}, verifyFile: async () => {} },
      getUserRoleDirectory,
      withRoleWritersFenced: async (_scope, operation) => operation(async () => {}),
    });
    const { plan } = await runAsSystem(() =>
      operator.dryRun({
        legacyId: legacyId.toString(),
        canonicalId: canonicalId.toString(),
        tenantId,
      }),
    );
    const receiptPath = join(recordDirectory, `user-role-applied-${plan.sha256}.json`);
    await writeFile(receiptPath, 'existing incompatible receipt');
    await expect(runAsSystem(() => operator.apply(plan))).rejects.toMatchObject({
      code: 'USER_ROLE_MERGE_COMMITTED_RECEIPT_WRITE_FAILED',
    });
    expect(await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId }))).toBeNull();
    expect(
      await readFile(join(recordDirectory, `user-role-before-${plan.sha256}.ejson`), 'utf8'),
    ).toBe(plan.before);
    expect(await readFile(receiptPath, 'utf8')).toBe('existing incompatible receipt');
    await expect(runAsSystem(() => operator.apply(plan))).rejects.toMatchObject({
      code: 'USER_ROLE_MERGE_CANONICAL_CHANGED',
    });
  } finally {
    for (const name of await readdir(recordDirectory)) await unlink(join(recordDirectory, name));
    await rmdir(recordDirectory);
  }
});

test('the real operator refuses Windows record storage without an ACL verifier', async () => {
  if (process.platform !== 'win32') return;
  const recordDirectory = await mkdtemp(join(tmpdir(), 'role-acl-test-'));
  try {
    const operator = createUserRoleMergeFileOperator(mongoose, {
      recordDirectory,
      getUserRoleDirectory,
      withRoleWritersFenced: async (_scope, operation) => operation(async () => {}),
    });
    await expect(
      runAsSystem(() =>
        operator.dryRun({
          legacyId: legacyId.toString(),
          canonicalId: canonicalId.toString(),
          tenantId,
        }),
      ),
    ).rejects.toMatchObject({ code: 'USER_ROLE_MERGE_STORAGE_ACL_UNVERIFIED' });
    expect(await readdir(recordDirectory)).toEqual([]);
  } finally {
    await rmdir(recordDirectory);
  }
});

test('local and LEAF name reads, base startup reads and permission writes share one system role', async () => {
  for (const name of ['USER', 'ADMIN'] as const) {
    const local = await roles.getRoleByName(name);
    const leaf = await tenantStorage.run({ tenantId }, () => roles.getRoleByName(name));
    const system = await runAsSystem(() => roles.getBaseRoleByName(name));
    expect(local._id.toString()).toBe(leaf._id.toString());
    expect(system._id.toString()).toBe(leaf._id.toString());
  }
  await runAsSystem(() =>
    roles.updateBaseAccessPermissions('USER', { LEAF_WHATSAPP: { READ: false } }),
  );
  expect((await roles.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(false);
  expect(
    (await tenantStorage.run({ tenantId }, () => roles.getRoleByName('USER'))).permissions
      .LEAF_WHATSAPP?.READ,
  ).toBe(false);
  await tenantStorage.run({ tenantId }, () =>
    roles.updateAccessPermissions('USER', { LEAF_WHATSAPP: { READ: true } }),
  );
  expect((await roles.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(true);
});

test('obsolete base system role ID cannot be read or edited after canonical mapping is enabled', async () => {
  expect(await runAsSystem(() => roles.getRoleById(legacyId))).toBeNull();
  expect(
    await runAsSystem(() => roles.updateRoleById(legacyId, { description: 'must not change' })),
  ).toBeNull();
  const old = await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId }));
  expect(old?.description).toBe('Legacy definition');
  const retained = await runAsSystem(() => roles.getRoleById(canonicalId));
  expect(retained?._id.toString()).toBe(canonicalId.toString());
});

test('fresh installation seeds exactly one canonical ADMIN and USER before serving', async () => {
  await runAsSystem(() => models.Role.deleteMany({}));
  await runAsSystem(() => roles.ensureSystemRoleAuthorityReady());
  const records = await runAsSystem(() =>
    models.Role.collection.find({ name: { $in: ['ADMIN', 'USER'] } }).toArray(),
  );
  expect(records).toHaveLength(2);
  expect(records.every((role) => role.tenantId === tenantId)).toBe(true);
  expect((await roles.getRoleByName('USER'))._id.toString()).toBe(
    records.find((role) => role.name === 'USER')?._id.toString(),
  );
});

test('missing canonical role with no base definition is seeded without changing existing permissions', async () => {
  await runAsSystem(() => models.Role.deleteMany({ name: 'ADMIN' }));
  await runAsSystem(() => roles.ensureSystemRoleAuthorityReady());
  const records = await runAsSystem(() => models.Role.collection.find({ name: 'ADMIN' }).toArray());
  expect(records).toHaveLength(1);
  expect(records[0].tenantId).toBe(tenantId);
  expect((await roles.getRoleByName('USER')).permissions.LEAF_WHATSAPP?.READ).toBe(true);
  const base = await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId }));
  expect(base?.permissions.LEAF_WHATSAPP.READ).toBe(false);
});

test('legacy-only permissions stop startup instead of creating unapproved canonical defaults', async () => {
  await runAsSystem(() => models.Role.deleteOne({ _id: canonicalId }));
  await runAsSystem(() => models.Role.deleteMany({ name: 'ADMIN' }));
  await expect(runAsSystem(() => roles.ensureSystemRoleAuthorityReady())).rejects.toThrow(
    'USER_ROLE_DIRECTORY_CANONICAL_MISSING',
  );
  expect(
    await runAsSystem(() => models.Role.collection.findOne({ name: 'USER', tenantId })),
  ).toBeNull();
  expect(
    await runAsSystem(() => models.Role.collection.findOne({ name: 'ADMIN', tenantId })),
  ).toBeNull();
  expect(
    (await runAsSystem(() => models.Role.collection.findOne({ _id: legacyId })))?.permissions
      .LEAF_WHATSAPP.READ,
  ).toBe(false);
});

test('failed fresh role initialization is retryable without overwriting the already seeded role', async () => {
  await runAsSystem(() => models.Role.deleteMany({}));
  const original = models.Role.findOneAndUpdate.bind(models.Role);
  const seed = jest.spyOn(models.Role, 'findOneAndUpdate').mockImplementation(((
    filter: { name?: string },
    ...rest: unknown[]
  ) => {
    if (filter.name === 'USER') throw new Error('INJECTED_SEED_FAILURE');
    return Reflect.apply(original, models.Role, [filter, ...rest]);
  }) as typeof models.Role.findOneAndUpdate);
  try {
    await expect(runAsSystem(() => roles.ensureSystemRoleAuthorityReady())).rejects.toThrow(
      'INJECTED_SEED_FAILURE',
    );
  } finally {
    seed.mockRestore();
  }
  const firstAdmin = await runAsSystem(() =>
    models.Role.collection.findOne({ name: 'ADMIN', tenantId }),
  );
  expect(firstAdmin).not.toBeNull();
  expect(
    await runAsSystem(() => models.Role.collection.findOne({ name: 'USER', tenantId })),
  ).toBeNull();
  await runAsSystem(() =>
    models.Role.collection.updateOne(
      { _id: firstAdmin?._id },
      { $set: { 'permissions.LEAF_VOICE.READ': false } },
    ),
  );
  await runAsSystem(() => roles.ensureSystemRoleAuthorityReady());
  const records = await runAsSystem(() =>
    models.Role.collection.find({ name: { $in: ['ADMIN', 'USER'] } }).toArray(),
  );
  expect(records).toHaveLength(2);
  expect(records.every((role) => role.tenantId === tenantId)).toBe(true);
  expect(records.find((role) => role.name === 'ADMIN')?.permissions.LEAF_VOICE.READ).toBe(false);
});
