import { randomUUID } from 'node:crypto';
import {
  AUTH_USER_DOC_BY_ID_PREFIX,
  AUTH_USER_DOC_CACHE_GENERATION_KEY,
  CacheKeys,
  Permissions,
  PermissionTypes,
  SystemRoles,
  roleDefaults,
  permissionsSchema,
  removeNullishValues,
} from 'librechat-data-provider';
import type { ClientSession, Model, Types } from 'mongoose';
import type { UserRoleDirectoryReader } from './roleDirectory';
import { createRoleDirectory } from './roleDirectory';
import type { CacheStore, IRole, IUser } from '~/types';
import { scopedCacheKey, getTenantId, runAsSystem, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { isValidObjectIdString } from '~/utils/objectId';
import { createAdministrationModels } from '~/models/administration';
import { escapeRegExp } from '~/utils/string';
import logger from '~/config/winston';

const systemRoleValues = new Set<string>(Object.values(SystemRoles));

type RoleDeletionOptions = {
  id?: Types.ObjectId | string;
  prepare?: () => Promise<void>;
  cascade?: (session: ClientSession) => Promise<void>;
};

type RoleDeletionArgument = Types.ObjectId | string | RoleDeletionOptions;

function isRoleDeletionOptions(
  value: RoleDeletionArgument | undefined,
): value is RoleDeletionOptions {
  return value != null && typeof value === 'object' && !('toHexString' in value);
}

function attachErrorCause(error: Error, cause: unknown): void {
  Object.defineProperty(error, 'cause', { configurable: true, value: cause });
}

/** Existing USER roles retain implemented operations only when the stored feature block is absent.
 * Task CREATE/DELETE manage local captures/conversation links, never upstream Task mutations. */
const legacyUserFeatureActions = {
  [PermissionTypes.LEAF_TASKS]: [
    Permissions.USE,
    Permissions.READ,
    Permissions.CREATE,
    Permissions.DELETE,
  ],
  [PermissionTypes.LEAF_WORK_ORDERS]: [
    Permissions.USE,
    Permissions.READ,
    Permissions.CREATE,
    Permissions.UPDATE,
  ],
  [PermissionTypes.LEAF_TODOS]: [
    Permissions.USE,
    Permissions.READ,
    Permissions.CREATE,
    Permissions.UPDATE,
  ],
  [PermissionTypes.LEAF_NOTEBOOK]: [
    Permissions.USE,
    Permissions.READ,
    Permissions.CREATE,
    Permissions.UPDATE,
    Permissions.DELETE,
  ],
  [PermissionTypes.LEAF_WHATSAPP]: [
    Permissions.USE,
    Permissions.READ,
    Permissions.CREATE,
    Permissions.UPDATE,
    Permissions.DELETE,
  ],
  [PermissionTypes.LEAF_CONTACTS]: [
    Permissions.USE,
    Permissions.READ,
    Permissions.CREATE,
    Permissions.UPDATE,
  ],
  [PermissionTypes.LEAF_VOICE]: [Permissions.USE, Permissions.READ, Permissions.CREATE],
} satisfies Partial<Record<PermissionTypes, Permissions[]>>;

interface RoleAuthUserDocCacheInvalidationFailure {
  userId: string;
  cause: unknown;
}

class RoleAuthUserDocCacheInvalidationError extends Error {
  readonly code = 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED';
  readonly userDocumentMutationCommitted = true;
  readonly userIds: string[];
  readonly failedUserIds: string[];
  readonly invalidationCauses: unknown[];

  constructor(userIds: string[], failures: RoleAuthUserDocCacheInvalidationFailure[]) {
    const failedUserIds = [...new Set(failures.map(({ userId }) => userId))];
    super(
      `Auth user document cache invalidation failed for ${failedUserIds.length} user(s); ` +
        'the database role mutation was committed.',
    );
    this.name = 'RoleAuthUserDocCacheInvalidationError';
    this.userIds = userIds;
    this.failedUserIds = failedUserIds;
    this.invalidationCauses = failures.map(({ cause }) => cause);
  }
}

class RoleCacheCoordinationError extends Error {
  readonly code: string;
  readonly mutationMayHaveCommitted: boolean;

  constructor(message: string, cause?: unknown, mutationMayHaveCommitted = false) {
    super(message);
    attachErrorCause(this, cause);
    this.name = 'RoleCacheCoordinationError';
    this.code = mutationMayHaveCommitted
      ? 'ROLE_CACHE_MUTATION_STATE_UNCERTAIN'
      : 'ROLE_CACHE_COORDINATION_FAILED';
    this.mutationMayHaveCommitted = mutationMayHaveCommitted;
  }
}

class RoleSafetyUnavailableError extends Error {
  readonly code = 'ROLE_SAFETY_UNAVAILABLE';
  readonly mutationMayHaveCommitted = false;

  constructor(message: string, cause?: unknown) {
    super(message);
    attachErrorCause(this, cause);
    this.name = 'RoleSafetyUnavailableError';
  }
}

class RoleSafetyStateUncertainError extends Error {
  readonly code = 'ROLE_SAFETY_STATE_UNCERTAIN';
  readonly mutationMayHaveCommitted = true;

  constructor(message: string, cause?: unknown) {
    super(message);
    attachErrorCause(this, cause);
    this.name = 'RoleSafetyStateUncertainError';
  }
}

class RoleDeletionTransactionAbortedError extends Error {
  readonly code = 'ROLE_DELETION_TRANSACTION_ABORTED';
  readonly mutationMayHaveCommitted = false;

  constructor(roleName: string, cause: unknown) {
    super(
      `Role deletion transaction for "${roleName}" was aborted; the role and related records were not deleted.`,
    );
    attachErrorCause(this, cause);
    this.name = 'RoleDeletionTransactionAbortedError';
  }
}

class RoleSchemaMigrationError extends Error {
  readonly code = 'ROLE_SCHEMA_MIGRATION_FAILED';
  readonly migratedCount: number;
  readonly failedRoleNames: string[];
  readonly failures: unknown[];

  constructor(migratedCount: number, failures: Array<{ roleName: string; cause: unknown }>) {
    const failedRoleNames = [...new Set(failures.map(({ roleName }) => roleName))];
    super(
      `Role schema migration failed for ${failedRoleNames.length} role(s); ` +
        `${migratedCount} role(s) were migrated before failure.`,
    );
    this.name = 'RoleSchemaMigrationError';
    this.migratedCount = migratedCount;
    this.failedRoleNames = failedRoleNames;
    this.failures = failures.map(({ cause }) => cause);
  }
}

const ROLE_CACHE_LOCK_POLL_MS = 25;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string');
}

/** Case-insensitive check — the legacy roles route uppercases params. */
function isSystemRoleName(name: string): boolean {
  return systemRoleValues.has(name.toUpperCase());
}

function isAuthUserDocCacheEnabled(): boolean {
  return process.env.AUTH_USER_CACHE_MODE === 'on';
}

function unscopedBaseRoleFilter(): { tenantId: null } | Record<string, never> {
  return getTenantId() ? {} : { tenantId: null };
}

function requireRoleCacheErrors(cache: CacheStore | undefined): void {
  const cacheWithErrorPolicy = cache as (CacheStore & { throwOnErrors?: boolean }) | undefined;
  if (typeof cacheWithErrorPolicy?.throwOnErrors === 'boolean') {
    cacheWithErrorPolicy.throwOnErrors = true;
  }
}

async function invalidateRoleCacheKeys(
  cache: CacheStore | undefined,
  roleNames: string[],
): Promise<void> {
  if (!cache) {
    return;
  }
  requireRoleCacheErrors(cache);
  if (typeof cache.delete !== 'function') {
    throw new Error('Role cache does not support key invalidation');
  }

  for (const key of new Set(roleNames)) {
    const deleted = await cache.delete(key);
    if (deleted !== true) {
      const remaining = await cache.get(key);
      if (remaining != null) {
        throw new Error(`Role cache key "${key}" remained after invalidation`);
      }
    }
  }
}

function roleVersionFilter(version: unknown): Record<string, unknown> {
  return typeof version === 'number' ? { __v: version } : { __v: { $exists: false } };
}

const roleMutationTransactionOptions = {
  readPreference: 'primary' as const,
  readConcern: { level: 'snapshot' as const },
  writeConcern: { w: 'majority' as const },
};

async function fenceRoleDocumentsForMembershipChange(
  mongoose: typeof import('mongoose'),
  session: ClientSession,
  roleNames: string[],
  requiredTargetName: string,
  tenantId: string | null,
  directory: ReturnType<typeof createRoleDirectory>,
): Promise<void> {
  const Role = mongoose.models.Role as Model<IRole>;
  let targetFound = false;
  for (const name of [...new Set(roleNames)].sort()) {
    await directory.run(
      name,
      async () => {
        const scope = (await directory.resolve(name, { tenantId: tenantId ?? undefined })) ?? null;
        const role = await Role.findOne({ name, tenantId: scope })
          .select('_id name __v')
          .session(session)
          .lean()
          .exec();
        if (!role) return;
        if (name === requiredTargetName) targetFound = true;
        const result = await Role.updateOne(
          { _id: role._id, ...roleVersionFilter(role.__v) },
          { $inc: { __v: 1 } },
          { session },
        ).exec();
        if (result.matchedCount !== 1)
          throw new RoleConflictError(
            `Role "${role.name}" changed concurrently; reload and retry.`,
          );
      },
      { tenantId: tenantId ?? undefined },
    );
  }
  if (!targetFound)
    throw new RoleConflictError(`Cannot assign users to missing role "${requiredTargetName}"`);
}

export class RoleConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleConflictError';
  }
}

export interface RoleDeps {
  /** Returns a cache store for the given key. Injected from getLogStores. */
  getCache?: (key: string) => CacheStore | undefined;
  getUserRoleDirectory?: UserRoleDirectoryReader;
}

export function createRoleMethods(
  mongoose: typeof import('mongoose'),
  deps: RoleDeps = {},
): {
  withSystemRoleWritersFenced: <T>(
    scope: { roleName: 'USER' | 'ADMIN'; tenantId: string },
    operation: (assertLockOwnership: () => Promise<void>) => Promise<T>,
  ) => Promise<T>;
  listRoles: (options?: {
    limit?: number;
    offset?: number;
  }) => Promise<Pick<IRole, '_id' | 'name' | 'description' | 'tenantId'>[]>;
  countRoles: () => Promise<number>;
  initializeRoles: () => Promise<void>;
  ensureSystemRoleAuthorityReady: () => Promise<void>;
  getRoleByName: (roleName: string, fieldsToSelect?: string | string[] | null) => Promise<IRole>;
  getBaseRoleByName: (
    roleName: string,
    fieldsToSelect?: string | string[] | null,
  ) => Promise<IRole>;
  getRoleById: (roleId: Types.ObjectId | string) => Promise<IRole | null>;
  findRolesByNames: (
    roleNames: string[],
    fieldsToSelect?: string | string[] | null,
  ) => Promise<IRole[]>;
  updateRoleByName: (roleName: string, updates: Partial<IRole>) => Promise<IRole | null>;
  updateRoleById: (
    roleId: Types.ObjectId | string,
    updates: Partial<IRole>,
  ) => Promise<IRole | null>;
  renameRoleById: (
    roleId: Types.ObjectId | string,
    newName: string,
    updates?: Partial<IRole>,
  ) => Promise<IRole | null>;
  renameRoleByName: (
    currentName: string,
    newName: string,
    updates?: Partial<IRole>,
  ) => Promise<IRole | null>;
  updateAccessPermissions: (
    roleName: string,
    permissionsUpdate: Record<string, Record<string, boolean>>,
    roleData?: IRole,
  ) => Promise<void>;
  updateBaseAccessPermissions: (
    roleName: string,
    permissionsUpdate: Record<string, Record<string, boolean>>,
    roleData?: IRole,
  ) => Promise<void>;
  migrateRoleSchema: (roleName?: string) => Promise<number>;
  createRoleByName: (roleData: Partial<IRole>) => Promise<IRole>;
  deleteRoleByName: (
    roleName: string,
    expectedRoleIdOrOptions?: RoleDeletionArgument,
    options?: Omit<RoleDeletionOptions, 'id'>,
  ) => Promise<IRole | null>;
  updateUsersByRole: (oldRole: string, newRole: string) => Promise<void>;
  findUserIdsByRole: (roleName: string, options?: { session?: ClientSession }) => Promise<string[]>;
  updateUsersRoleByIds: (
    userIds: string[],
    newRole: string,
    options?: {
      expectedCurrentRole?: string | null;
      expectedTenantId?: string | null;
      minimumRemainingInRole?: number;
    },
  ) => Promise<void>;
  listUsersByRole: (
    roleName: string,
    options?: { limit?: number; offset?: number },
  ) => Promise<IUser[]>;
  listUsersByRoleId: (
    roleId: Types.ObjectId | string,
    options?: { limit?: number; offset?: number },
  ) => Promise<IUser[]>;
  countUsersByRoleId: (roleId: Types.ObjectId | string) => Promise<number>;
  roleAllowsMemberScope: (
    roleId: Types.ObjectId | string,
    tenantId: string | null,
  ) => Promise<boolean>;
  countRolesByNameInScope: (roleName: string, tenantId: string | null) => Promise<number>;
  countUsersByRole: (roleName: string) => Promise<number>;
  countUsersByRoleInScope: (roleName: string, tenantId: string | null) => Promise<number>;
} {
  const directory = createRoleDirectory(deps.getUserRoleDirectory);
  const localRoleCacheLocks = new Map<string, Promise<void>>();

  async function protectAdministrationOwner(
    userIds: string[],
    newRole: string,
    session: ClientSession,
  ): Promise<void> {
    if (newRole === SystemRoles.ADMIN) return;
    const { SystemAdministration } = createAdministrationModels(mongoose);
    // Sharing the policy write fence with Owner transfer serializes transfer vs. demotion.
    const policy = await SystemAdministration.findOneAndUpdate(
      { _id: 'system' },
      { $inc: { revision: 1 } },
      { new: true, session },
    ).lean();
    if (policy && userIds.some((id) => id.toLowerCase() === policy.ownerUserId.toString())) {
      throw new RoleConflictError('Transfer system ownership before changing the Owner role.');
    }
  }

  async function roleCacheKeys(roleNames: string[]): Promise<string[]> {
    const keys = roleNames.map(scopedCacheKey);
    for (const name of roleNames) {
      keys.push(await directory.key(name));
      if (await directory.mapped(name)) keys.push(name);
    }
    return [...new Set(keys)].sort();
  }

  async function invalidateRoleCache(
    cache: CacheStore | undefined,
    roleNames: string[],
  ): Promise<void> {
    return invalidateRoleCacheKeys(cache, await roleCacheKeys(roleNames));
  }

  async function withLocalRoleCacheLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = localRoleCacheLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    localRoleCacheLocks.set(key, tail);
    await previous;

    try {
      return await operation();
    } finally {
      release();
      if (localRoleCacheLocks.get(key) === tail) {
        localRoleCacheLocks.delete(key);
      }
    }
  }

  async function withRoleCacheLocks<T>(
    cache: CacheStore | undefined,
    roleNames: string[],
    operation: (assertLockOwnership?: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    const keys = await roleCacheKeys(roleNames);
    const runWithDistributedLocks = async (): Promise<T> => {
      if (cache?.crossProcess && (!cache.acquireLock || !cache.releaseLock || !cache.renewLock)) {
        throw new RoleCacheCoordinationError(
          'Cross-process role cache is missing distributed lock operations or lease renewal',
        );
      }

      const heldLocks: Array<{ key: string; token: string }> = [];
      let renewalFailure: unknown;
      let renewalTask: Promise<void> | undefined;
      let renewalTimer: ReturnType<typeof setInterval> | undefined;

      const renewHeldLocks = async () => {
        if (!cache?.renewLock) {
          return;
        }
        for (const { key, token } of heldLocks) {
          let renewed: boolean;
          try {
            renewed = await cache.renewLock(key, token);
          } catch (error) {
            throw new RoleCacheCoordinationError(
              `Failed to renew the role cache lock "${key}"`,
              error,
            );
          }
          if (!renewed) {
            throw new RoleCacheCoordinationError(`Role cache lock ownership was lost for "${key}"`);
          }
        }
      };

      const renewLocks = () => {
        if (!cache?.renewLock) {
          return Promise.resolve();
        }
        if (!renewalTask) {
          renewalTask = renewHeldLocks()
            .catch((error) => {
              renewalFailure = error;
              throw error;
            })
            .finally(() => {
              renewalTask = undefined;
            });
        }
        return renewalTask;
      };

      const assertLockOwnership = async () => {
        if (renewalFailure) {
          throw renewalFailure;
        }
        await renewLocks();
      };

      const startLockRenewal = () => {
        if (renewalTimer || !cache?.renewLock || heldLocks.length === 0) {
          return;
        }
        const ttlMs = Math.max(cache.lockTtlMs ?? 30000, 1);
        renewalTimer = setInterval(
          () => {
            if (renewalFailure) {
              return;
            }
            void renewLocks().catch((error) => {
              logger.error(
                'Role cache lock renewal failed; subsequent writes will be rejected',
                error,
              );
            });
          },
          Math.max(Math.floor(ttlMs / 3), 10),
        );
        renewalTimer.unref?.();
      };

      try {
        if (cache?.acquireLock) {
          for (const key of keys) {
            const lockKey = `${CacheKeys.ROLES}_LOCK:${key}`;
            const deadline = Date.now() + Math.max(cache.lockWaitMs ?? 0, 0);
            let token: string | null;
            try {
              token = await cache.acquireLock(lockKey);
              while (!token && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, ROLE_CACHE_LOCK_POLL_MS));
                token = await cache.acquireLock(lockKey);
              }
            } catch (error) {
              throw new RoleCacheCoordinationError(
                `Failed to acquire the role cache lock for "${key}"`,
                error,
              );
            }
            if (!token) {
              throw new RoleCacheCoordinationError(
                `Timed out waiting for the role cache lock for "${key}"`,
              );
            }
            heldLocks.push({ key: lockKey, token });
            startLockRenewal();
          }
        }
        return await operation(assertLockOwnership);
      } finally {
        if (renewalTimer) {
          clearInterval(renewalTimer);
        }
        await renewalTask?.catch(() => undefined);
        for (const { key, token } of heldLocks.reverse()) {
          try {
            await cache?.releaseLock?.(key, token);
          } catch (error) {
            logger.error(`Failed to release role cache lock "${key}"; it will expire`, error);
          }
        }
      }
    };

    const runWithLocalLocks = async (index: number): Promise<T> => {
      if (index === keys.length) {
        return runWithDistributedLocks();
      }
      return withLocalRoleCacheLock(keys[index], () => runWithLocalLocks(index + 1));
    };

    return runWithLocalLocks(0);
  }

  function scheduleRoleCacheInvalidation(cache: CacheStore | undefined, roleNames: string[]): void {
    if (!cache?.crossProcess || typeof cache.delete !== 'function') {
      return;
    }
    const delayMs = Math.max(cache.staleEvictionDelayMs ?? 3000, 0);
    const timer = setTimeout(() => {
      invalidateRoleCache(cache, roleNames).catch((error) => {
        logger.error('Delayed role cache invalidation failed after a role mutation', error);
      });
    }, delayMs);
    timer.unref?.();
  }

  async function runRoleCacheMutationLocked<T>(
    cache: CacheStore | undefined,
    roleNames: string[],
    operation: () => Promise<T>,
    cacheEntries?: (result: T) => Array<{ roleName: string; value: unknown }>,
    assertLockOwnership?: () => Promise<void>,
  ): Promise<T> {
    await invalidateRoleCache(cache, roleNames);
    await assertLockOwnership?.();
    try {
      const result = await operation();
      try {
        await assertLockOwnership?.();
      } catch (error) {
        try {
          await invalidateRoleCache(cache, roleNames);
        } catch (invalidationError) {
          throw new RoleCacheCoordinationError(
            'Role mutation may have committed after lock ownership was lost, and role cache invalidation failed; inspect the role before retrying',
            invalidationError,
            true,
          );
        }
        throw new RoleCacheCoordinationError(
          'Role mutation may have committed after lock ownership was lost; inspect the role before retrying',
          error,
          true,
        );
      }
      if (cache && cacheEntries) {
        for (const { roleName, value } of cacheEntries(result)) {
          try {
            await assertLockOwnership?.();
          } catch (error) {
            try {
              await invalidateRoleCache(cache, roleNames);
            } catch (invalidationError) {
              throw new RoleCacheCoordinationError(
                `Role mutation may have committed, lock ownership was lost before cache refill for "${roleName}", and role cache invalidation failed; inspect the role before retrying`,
                invalidationError,
                true,
              );
            }
            throw new RoleCacheCoordinationError(
              `Role mutation may have committed, but lock ownership was lost before cache refill for "${roleName}"; inspect the role before retrying`,
              error,
              true,
            );
          }
          try {
            await cache.set(scopedCacheKey(roleName), value);
          } catch (error) {
            logger.error(
              `Role database mutation committed, but cache refill failed for "${roleName}"`,
              error,
            );
          }
          try {
            await assertLockOwnership?.();
          } catch (error) {
            try {
              await invalidateRoleCache(cache, roleNames);
            } catch (invalidationError) {
              throw new RoleCacheCoordinationError(
                `Role mutation may have committed and cache refill for "${roleName}" lost lock ownership; cache invalidation also failed, so inspect the role before retrying`,
                invalidationError,
                true,
              );
            }
            throw new RoleCacheCoordinationError(
              `Role mutation may have committed, but lock ownership was lost during cache refill for "${roleName}"; inspect the role before retrying`,
              error,
              true,
            );
          }
        }
      }
      return result;
    } finally {
      scheduleRoleCacheInvalidation(cache, roleNames);
    }
  }

  async function runRoleCacheMutation<T>(
    cache: CacheStore | undefined,
    roleNames: string[],
    operation: (assertLockOwnership?: () => Promise<void>) => Promise<T>,
    cacheEntries?: (result: T) => Array<{ roleName: string; value: unknown }>,
  ): Promise<T> {
    return withRoleCacheLocks(cache, roleNames, (assertLockOwnership) =>
      runRoleCacheMutationLocked(
        cache,
        roleNames,
        () => operation(assertLockOwnership),
        cacheEntries,
        assertLockOwnership,
      ),
    );
  }

  /**
   * Initialize default roles in the system.
   * Creates the default roles (ADMIN, USER) if they don't exist in the database.
   * Updates existing roles with new permission types if they're missing.
   */
  async function initializeRoles(): Promise<void> {
    const Role = mongoose.models.Role as Model<IRole>;

    // Preserve existing FileX grants while removing the retired permission name.
    // The raw collection is required because NEXTCLOUD_FILES is no longer in the schema.
    // eslint-disable-next-line no-restricted-syntax -- migration reads an off-schema legacy permission before removing it.
    const legacyFilexRoles = await Role.collection
      .find({ 'permissions.NEXTCLOUD_FILES': { $exists: true } })
      .project({
        _id: 1,
        name: 1,
        __v: 1,
        'permissions.NEXTCLOUD_FILES': 1,
        'permissions.FILEX_FILES': 1,
      })
      .toArray();
    for (const legacyRole of legacyFilexRoles) {
      const cache = deps.getCache?.(CacheKeys.ROLES);
      await runRoleCacheMutation(cache, [legacyRole.name], async (assertLockOwnership) => {
        // Re-read under the role lock so concurrent role edits are never overwritten.
        // eslint-disable-next-line no-restricted-syntax -- exact role ID; legacy field is omitted from the current schema.
        const current = await Role.collection.findOne({ _id: legacyRole._id });
        if (!current) return;
        const oldGrant = current.permissions?.NEXTCLOUD_FILES;
        if (oldGrant == null) return;
        const update: Record<string, unknown> = {
          $unset: { 'permissions.NEXTCLOUD_FILES': '' },
          $inc: { __v: 1 },
        };
        if (current.permissions?.FILEX_FILES == null) {
          update.$set = { 'permissions.FILEX_FILES': oldGrant };
        }
        await assertLockOwnership?.();
        // eslint-disable-next-line no-restricted-syntax -- remove an off-schema permission using its exact role ID and version.
        const result = await Role.collection.updateOne(
          { _id: current._id, ...roleVersionFilter(current.__v) },
          update,
        );
        if (result.matchedCount !== 1) {
          throw new RoleCacheCoordinationError(
            `Role "${current.name}" changed during FileX permission migration; retry initialization`,
          );
        }
      });
    }

    for (const roleName of [SystemRoles.ADMIN, SystemRoles.USER]) {
      await directory.run(roleName, async () => {
        const tenantId = getTenantId();
        const roleTenantId = tenantId && tenantId !== SYSTEM_TENANT_ID ? tenantId : null;
        const roleFilter = { name: roleName, tenantId: roleTenantId };
        const cache = deps.getCache?.(CacheKeys.ROLES);
        await runRoleCacheMutation(
          cache,
          [roleName],
          async (assertLockOwnership) => {
            // Strict mode hides off-schema SHARED_GLOBAL and won't $unset it on save; migrate it via the raw driver.
            // eslint-disable-next-line no-restricted-syntax -- Role is a global (non-tenant) collection; raw read is required to see the off-schema field.
            const legacyDoc = await Role.collection.findOne(roleFilter);
            if (legacyDoc?.permissions) {
              const set: Record<string, unknown> = {};
              const unset: Record<string, ''> = {};
              for (const permType of ['PROMPTS', 'AGENTS']) {
                const block = legacyDoc.permissions[permType];
                if (block && 'SHARED_GLOBAL' in block) {
                  if (!('SHARE' in block)) {
                    set[`permissions.${permType}.SHARE`] = block.SHARED_GLOBAL;
                  }
                  unset[`permissions.${permType}.SHARED_GLOBAL`] = '';
                }
              }
              if (Object.keys(unset).length) {
                const update: Record<string, unknown> = {
                  $unset: unset,
                  $inc: { __v: 1 },
                };
                if (Object.keys(set).length) {
                  update.$set = set;
                }
                await assertLockOwnership?.();
                // eslint-disable-next-line no-restricted-syntax -- Role is a global (non-tenant) collection; raw $unset is required to drop the off-schema field.
                const migrationResult = await Role.collection.updateOne(
                  { _id: legacyDoc._id, ...roleVersionFilter(legacyDoc.__v) },
                  update,
                );
                if (migrationResult.matchedCount !== 1) {
                  throw new RoleCacheCoordinationError(
                    `Role "${roleName}" changed during legacy permission migration; retry initialization`,
                  );
                }
              }
            }
            let role = await Role.findOne(roleFilter);
            let userLegacyDoc;
            if (roleName === SystemRoles.USER && role) {
              if (legacyDoc?._id.equals(role._id)) {
                userLegacyDoc = legacyDoc;
              } else {
                // eslint-disable-next-line no-restricted-syntax -- The model query above scoped this exact system-role _id; the raw read is only to see the legacy off-schema permissions.
                userLegacyDoc = await Role.collection.findOne({ _id: role._id });
              }
            }
            const rawUserPermissions = userLegacyDoc?.permissions;
            const defaultPerms = roleDefaults[roleName].permissions;

            if (!role && (await directory.mapped(roleName))) {
              // Never replace an existing base definition with inferred default permissions.
              // eslint-disable-next-line no-restricted-syntax -- The raw lookup deliberately checks both missing and null base tenant IDs.
              const legacy = await Role.collection.findOne({ name: roleName, tenantId: null });
              if (legacy) throw new Error('USER_ROLE_DIRECTORY_CANONICAL_MISSING');
            }
            if (!role) {
              try {
                await assertLockOwnership?.();
                role = await Role.findOneAndUpdate(
                  roleFilter,
                  { $setOnInsert: { ...roleDefaults[roleName], description: '' } },
                  { new: true, upsert: true, setDefaultsOnInsert: true },
                );
              } catch (error) {
                if (
                  !(error && typeof error === 'object' && 'code' in error && error.code === 11000)
                ) {
                  throw error;
                }
                role = await Role.findOne(roleFilter);
                if (!role) {
                  throw error;
                }
              }
            } else {
              if (role.description == null) {
                role.description = '';
              }
              const permissions = role.toObject()?.permissions ?? {};
              role.permissions = role.permissions || {};
              const mutablePermissions = role.permissions as unknown as Record<
                string,
                Record<string, boolean>
              >;
              for (const permType of Object.keys(defaultPerms) as Array<
                keyof typeof defaultPerms
              >) {
                const defaultBlock = defaultPerms[permType] as Record<string, boolean>;
                const retainedActions = userLegacyDoc
                  ? legacyUserFeatureActions[permType as keyof typeof legacyUserFeatureActions]
                  : undefined;
                if (
                  retainedActions &&
                  !Object.prototype.hasOwnProperty.call(rawUserPermissions ?? {}, permType)
                ) {
                  const retainedBlock = { ...defaultBlock };
                  for (const action of retainedActions) retainedBlock[action] = true;
                  mutablePermissions[permType] = retainedBlock as Record<string, boolean>;
                  continue;
                }
                const existingBlock = (
                  retainedActions ? rawUserPermissions?.[permType] : permissions[permType]
                ) as Record<string, boolean> | null | undefined;
                if (existingBlock == null) {
                  mutablePermissions[permType] = defaultBlock;
                  continue;
                }
                const mergedBlock: Record<string, boolean> = { ...existingBlock };
                for (const field of Object.keys(defaultBlock)) {
                  if (mergedBlock[field] == null) {
                    mergedBlock[field] = defaultBlock[field];
                  }
                }
                mutablePermissions[permType] = mergedBlock;
              }
            }
            if (role == null) {
              throw new Error(`Role "${roleName}" could not be loaded or created`);
            }
            await assertLockOwnership?.();
            await role.save();
            return role.toObject() as IRole;
          },
          (role) => [{ roleName, value: role }],
        );
      });
    }
  }

  /**
   * List all roles in the system. Returns only name and description (projected).
   */
  async function listRoles(options?: {
    limit?: number;
    offset?: number;
  }): Promise<Pick<IRole, '_id' | 'name' | 'description' | 'tenantId'>[]> {
    const Role = mongoose.models.Role as Model<IRole>;
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;
    return await Role.find(await directory.listFilter())
      .select('name description tenantId')
      .sort({ name: 1, tenantId: 1, _id: 1 })
      .skip(offset)
      .limit(limit)
      .lean();
  }

  /** Fetches one role using its stable document id, respecting the active tenant scope. */
  async function getRoleById(roleId: Types.ObjectId | string): Promise<IRole | null> {
    const normalizedId = typeof roleId === 'string' ? roleId.trim() : roleId.toString();
    if (!isValidObjectIdString(normalizedId)) {
      return null;
    }
    const Role = mongoose.models.Role as Model<IRole>;
    const role = await Role.findById(new mongoose.Types.ObjectId(normalizedId)).exec();
    // An obsolete base system-role ID must not provide a second editing path.
    if (role && role.tenantId == null && (await directory.mapped(role.name))) return null;
    return role;
  }

  async function countRoles(): Promise<number> {
    const Role = mongoose.models.Role;
    return await Role.countDocuments(await directory.listFilter());
  }

  /**
   * Retrieve a role by name and convert the found role document to a plain object.
   * If the role with the given name doesn't exist and the name is a system defined role,
   * create it and return the lean version.
   */
  async function getRoleByName(
    roleName: string,
    fieldsToSelect: string | string[] | null = null,
    baseOnly = false,
  ): Promise<IRole> {
    let cache: CacheStore | undefined;
    try {
      cache = deps.getCache?.(CacheKeys.ROLES);
    } catch (error) {
      logger.error(`Failed to access role cache for "${roleName}"; reading from MongoDB`, error);
    }

    const unscopedBase = !getTenantId();
    const cacheKey = scopedCacheKey(roleName);
    const hasDistributedCoordination = Boolean(
      cache?.acquireLock && cache.releaseLock && cache.renewLock,
    );
    const canUseSharedCache = Boolean(
      cache && !(cache.crossProcess && !hasDistributedCoordination),
    );
    if (cache?.crossProcess && !hasDistributedCoordination) {
      logger.error(
        `Role cache coordination is unavailable for "${roleName}"; reading authoritative MongoDB data without cache`,
      );
    }
    if (!baseOnly && !unscopedBase && cache && canUseSharedCache && cache.crossProcess) {
      try {
        const cachedRole = await cache.get(cacheKey);
        if (cachedRole) {
          return cachedRole as IRole;
        }
      } catch (error) {
        logger.error(`Failed to read role cache for "${roleName}"; reading from MongoDB`, error);
      }
    }

    const readRoleFromMongo = async (): Promise<IRole | null> => {
      const Role = mongoose.models.Role;
      const filter = {
        name: roleName,
        ...(baseOnly || unscopedBase ? { tenantId: null } : {}),
      };
      let query = Role.findOne(filter);
      if (fieldsToSelect) {
        query = query.select(fieldsToSelect);
      }
      let role = (await query.lean().exec()) as IRole | null;

      if (!role && (await directory.mapped(roleName)))
        throw new Error('USER_ROLE_DIRECTORY_CANONICAL_MISSING');
      if (!role && systemRoleValues.has(roleName)) {
        try {
          let createQuery = Role.findOneAndUpdate(
            filter,
            { $setOnInsert: roleDefaults[roleName as keyof typeof roleDefaults] },
            { new: true, upsert: true, setDefaultsOnInsert: true },
          );
          if (fieldsToSelect) {
            createQuery = createQuery.select(fieldsToSelect);
          }
          role = (await createQuery.lean().exec()) as IRole | null;
        } catch (error) {
          if (!(error && typeof error === 'object' && 'code' in error && error.code === 11000)) {
            throw error;
          }
          let retryQuery = Role.findOne(filter);
          if (fieldsToSelect) {
            retryQuery = retryQuery.select(fieldsToSelect);
          }
          role = (await retryQuery.lean().exec()) as IRole | null;
          if (!role) {
            throw error;
          }
        }
      }

      return role;
    };

    const readFromMongo = async (
      allowCacheFill: boolean,
      assertLockOwnership?: () => Promise<void>,
    ): Promise<IRole> => {
      let role: IRole | null;
      try {
        role = await readRoleFromMongo();
      } catch (error) {
        const retrievalError = new Error(
          `Failed to retrieve or create role: ${(error as Error).message}`,
        ) as Error & { cause?: unknown };
        retrievalError.cause = error;
        throw retrievalError;
      }

      if (cache && allowCacheFill && !fieldsToSelect) {
        await assertLockOwnership?.();
        try {
          await cache.set(cacheKey, role);
        } catch (error) {
          logger.error(`Failed to fill role cache for "${roleName}"; using MongoDB data`, error);
        }
        try {
          await assertLockOwnership?.();
        } catch (error) {
          try {
            await invalidateRoleCache(cache, [roleName]);
          } catch (invalidationError) {
            const cacheCoherenceError = new Error(
              `Role cache ownership was lost and the stale cache entry for "${roleName}" could not be evicted`,
            );
            attachErrorCause(cacheCoherenceError, invalidationError);
            logger.error(cacheCoherenceError.message, invalidationError);
            throw cacheCoherenceError;
          }
          throw error;
        }
      }
      return role as unknown as IRole;
    };

    // Local caches cannot observe role changes made by other processes or maintenance tools.
    // Read the authoritative tenant-scoped document to avoid retaining stale permissions.
    if (baseOnly || unscopedBase || !cache || !canUseSharedCache || !cache.crossProcess) {
      return readFromMongo(false);
    }

    try {
      return await withRoleCacheLocks(cache, [roleName], async (assertLockOwnership) => {
        try {
          const cachedRole = await cache.get(cacheKey);
          if (cachedRole) {
            return cachedRole as IRole;
          }
        } catch (error) {
          logger.error(`Failed to read role cache for "${roleName}"; reading from MongoDB`, error);
          return readFromMongo(false);
        }
        return readFromMongo(true, assertLockOwnership);
      });
    } catch (error) {
      if (!(error instanceof RoleCacheCoordinationError)) {
        throw error;
      }
      const retrievalError = new Error(
        `Role cache coordination failed for "${roleName}"; reading authoritative MongoDB data without cache`,
      );
      logger.error(retrievalError.message, error);
      return readFromMongo(false);
    }
  }

  /**
   * Find roles by name without using or populating the shared role-name cache.
   * Use this for tenant-scoped authorization lookups where the active ALS tenant context must control the query.
   *
   * When a non-system tenant context is active, the tenant-isolation plugin scopes the
   * query to that tenant. When no tenant context is active (base/global users), the lookup
   * runs under an explicit system context — so strict-mode isolation does not reject the
   * context-less query — while an explicit base-role filter (`tenantId` unset) ensures a
   * base user cannot match, and be assigned, a role that only exists within some tenant.
   */
  async function findRolesByNames(
    roleNames: string[],
    fieldsToSelect: string | string[] | null = null,
  ): Promise<IRole[]> {
    try {
      const uniqueRoleNames = [
        ...new Set(roleNames.map((roleName) => roleName.trim()).filter(Boolean)),
      ];
      if (uniqueRoleNames.length === 0) {
        return [] as IRole[];
      }

      const Role = mongoose.models.Role;
      const nameFilter = {
        $or: uniqueRoleNames.map((roleName) => ({
          name: new RegExp(`^${escapeRegExp(roleName)}$`, 'i'),
        })),
      };

      const runQuery = (filter: Record<string, unknown>) => {
        let query = Role.find(filter);
        if (fieldsToSelect) {
          query = query.select(fieldsToSelect);
        }
        return query.lean<IRole[]>().exec();
      };

      const tenantId = getTenantId();
      if (tenantId && tenantId !== SYSTEM_TENANT_ID) {
        return await runQuery(nameFilter);
      }

      return await runAsSystem(() =>
        runQuery({ ...nameFilter, tenantId: { $in: [null, undefined] } }),
      );
    } catch (error) {
      throw new Error(`Failed to retrieve roles: ${(error as Error).message}`);
    }
  }

  /**
   * Update role values by name.
   */
  async function updateRoleByName(
    roleName: string,
    updates: Partial<IRole>,
  ): Promise<IRole | null> {
    if (updates.name !== undefined && updates.name !== roleName) {
      throw new RoleConflictError('Role names must be changed with renameRoleByName.');
    }
    const cache = deps.getCache?.(CacheKeys.ROLES);
    const cacheNames = [roleName];

    try {
      return await runRoleCacheMutation(
        cache,
        cacheNames,
        async (assertLockOwnership) => {
          const Role = mongoose.models.Role;
          const role = await Role.findOne({ name: roleName, ...unscopedBaseRoleFilter() }).exec();
          if (!role) {
            return null;
          }
          Object.assign(role, updates);
          await assertLockOwnership?.();
          await role.save();
          return role.toObject({ versionKey: false }) as IRole;
        },
        (role) => (role ? [{ roleName, value: role }] : []),
      );
    } catch (error) {
      if (error instanceof RoleConflictError || error instanceof RoleCacheCoordinationError) {
        throw error;
      }
      if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
        throw new RoleConflictError(`Role "${roleName}" already exists`);
      }
      const updateError = new Error(
        `Failed to update role: ${(error as Error).message}`,
      ) as Error & {
        cause?: unknown;
      };
      updateError.cause = error;
      throw updateError;
    }
  }

  /** Updates one role by stable id; a stale name/scope snapshot is rejected without fallback. */
  async function updateRoleById(
    roleId: Types.ObjectId | string,
    updates: Partial<IRole>,
  ): Promise<IRole | null> {
    if (updates.name !== undefined) {
      throw new RoleConflictError('Role names must be changed with renameRoleByName.');
    }
    const current = await getRoleById(roleId);
    if (!current) {
      return null;
    }
    const id = new mongoose.Types.ObjectId(current._id);
    const roleName = current.name;
    const cache = deps.getCache?.(CacheKeys.ROLES);
    return await runRoleCacheMutation(
      cache,
      [roleName],
      async (assertLockOwnership) => {
        const Role = mongoose.models.Role as Model<IRole>;
        const role = await Role.findOne({ _id: id, name: roleName }).exec();
        if (!role) {
          return null;
        }
        Object.assign(role, updates);
        await assertLockOwnership?.();
        await role.save();
        return role.toObject({ versionKey: false }) as IRole;
      },
      (role) => (role ? [{ roleName, value: role }] : []),
    );
  }

  /** Renames the selected role document and only its in-scope members. */
  async function renameRoleById(
    roleId: Types.ObjectId | string,
    newName: string,
    updates: Partial<IRole> = {},
  ): Promise<IRole | null> {
    const current = await getRoleById(roleId);
    if (!current) return null;
    if (current.name === newName) return await updateRoleById(roleId, updates);
    if (isSystemRoleName(current.name) || isSystemRoleName(newName)) {
      throw new RoleConflictError('System role names cannot be changed.');
    }
    if (updates.name !== undefined && updates.name !== newName) {
      throw new RoleConflictError('Rename updates cannot specify a different role name.');
    }

    const id = new mongoose.Types.ObjectId(current._id);
    const oldName = current.name;
    const tenantId = current.tenantId ?? null;
    const scopeFilter = tenantId === null ? { tenantId: null } : { tenantId };
    const userScopeFilter = tenantId === null ? { tenantId: null } : { tenantId };
    const cache = deps.getCache?.(CacheKeys.ROLES);
    return await runRoleCacheMutation(
      cache,
      [oldName, newName],
      async (assertLockOwnership) => {
        const session = await mongoose.startSession();
        let changedUserIds: string[] = [];
        let writeAttempted = false;
        let renamedRole: IRole | null = null;
        try {
          await session.withTransaction(async () => {
            await assertLockOwnership?.();
            const Role = mongoose.models.Role as Model<IRole>;
            const User = mongoose.models.User as Model<IUser>;
            const selected = await Role.findOne({ _id: id, name: oldName, ...scopeFilter })
              .select('_id name tenantId __v')
              .session(session)
              .exec();
            if (!selected) {
              renamedRole = null;
              return;
            }
            const ambiguousSource = await Role.exists({
              _id: { $ne: id },
              name: oldName,
              ...scopeFilter,
            })
              .session(session)
              .exec();
            if (ambiguousSource) {
              throw new RoleConflictError(
                `Role "${oldName}" is duplicated in this scope; reconcile duplicate roles before renaming by ID.`,
              );
            }
            const conflict = await Role.exists({ name: newName, ...scopeFilter })
              .session(session)
              .exec();
            if (conflict)
              throw new RoleConflictError(`Role "${newName}" already exists in this scope`);

            const members = await User.find({ role: oldName, ...userScopeFilter })
              .select('_id')
              .session(session)
              .lean()
              .exec();
            changedUserIds = members.map(({ _id }) => _id.toString());
            const roleUpdates = { ...updates };
            delete roleUpdates.name;
            delete roleUpdates._id;
            const roleResult = await Role.updateOne(
              { _id: id, name: oldName, ...scopeFilter, ...roleVersionFilter(selected.__v) },
              { $set: { ...roleUpdates, name: newName }, $inc: { __v: 1 } },
              { session },
            ).exec();
            if (roleResult.matchedCount !== 1)
              throw new RoleConflictError('Role changed concurrently; reload and retry.');
            writeAttempted = true;
            if (changedUserIds.length > 0) {
              const assignment = await User.updateMany(
                {
                  _id: { $in: changedUserIds },
                  role: oldName,
                  ...userScopeFilter,
                  agentTriggerDeletionStartedAt: { $exists: false },
                },
                { $set: { role: newName } },
                { session },
              ).exec();
              if (assignment.matchedCount !== changedUserIds.length) {
                throw new RoleConflictError('Role members changed concurrently; reload and retry.');
              }
            }
            await assertLockOwnership?.();
            const updated = await Role.findById(id).session(session).exec();
            if (!updated) throw new RoleConflictError('Renamed role could not be reloaded.');
            renamedRole = updated.toObject({ versionKey: false }) as IRole;
          }, roleMutationTransactionOptions);
        } catch (error) {
          if (error instanceof RoleConflictError || error instanceof RoleCacheCoordinationError)
            throw error;
          if (!writeAttempted)
            throw new RoleSafetyUnavailableError(
              'Role rename requires MongoDB transaction support.',
              error,
            );
          throw new RoleSafetyStateUncertainError(
            'Role rename outcome is uncertain; verify the role and members before retrying.',
            error,
          );
        } finally {
          await session
            .endSession()
            .catch((error) =>
              logger.error('Failed to end MongoDB session after role rename', error),
            );
        }
        if (changedUserIds.length > 0) await invalidateAuthUserDocCache(changedUserIds);
        return renamedRole;
      },
      (role) => (role ? [{ roleName: newName, value: role }] : []),
    );
  }

  /** Renames a role and its members atomically; MongoDB role-document writes fence reassignment. */
  async function renameRoleByName(
    currentName: string,
    newName: string,
    updates: Partial<IRole> = {},
  ): Promise<IRole | null> {
    if (currentName === newName) {
      return await updateRoleByName(currentName, updates);
    }
    if (isSystemRoleName(currentName) || isSystemRoleName(newName)) {
      throw new RoleConflictError('System role names cannot be changed.');
    }
    if (updates.name !== undefined && updates.name !== newName) {
      throw new RoleConflictError('Rename updates cannot specify a different role name.');
    }

    const cache = deps.getCache?.(CacheKeys.ROLES);
    const Role = mongoose.models.Role as Model<IRole>;
    const User = mongoose.models.User as Model<IUser>;
    return await runRoleCacheMutation(
      cache,
      [currentName, newName],
      async (assertLockOwnership) => {
        const session = await mongoose.startSession();
        let databaseWriteAttempted = false;
        let affectedUserIds: string[] = [];
        let renamedRole: IRole | null = null;
        try {
          await session.withTransaction(async () => {
            await assertLockOwnership?.();
            const role = await Role.findOne({ name: currentName, ...unscopedBaseRoleFilter() })
              .select('_id name __v')
              .session(session)
              .exec();
            if (!role) {
              renamedRole = null;
              return;
            }
            const conflictingRole = await Role.exists({
              name: newName,
              ...unscopedBaseRoleFilter(),
            })
              .session(session)
              .exec();
            if (conflictingRole) {
              throw new RoleConflictError(`Role "${newName}" already exists`);
            }

            const members = await User.find({ role: currentName, ...unscopedBaseRoleFilter() })
              .select('_id')
              .session(session)
              .lean()
              .exec();
            affectedUserIds = members.map((member) => member._id.toString());

            const roleUpdates = { ...updates };
            delete roleUpdates.name;
            delete roleUpdates._id;
            const roleResult = await Role.updateOne(
              { _id: role._id, name: currentName, ...roleVersionFilter(role.__v) },
              { $set: { ...roleUpdates, name: newName }, $inc: { __v: 1 } },
              { session },
            ).exec();
            if (roleResult.matchedCount !== 1) {
              throw new RoleConflictError(`Role "${currentName}" changed concurrently; retry.`);
            }
            databaseWriteAttempted = true;

            if (affectedUserIds.length > 0) {
              const assignment = await User.updateMany(
                {
                  _id: { $in: affectedUserIds },
                  role: currentName,
                  agentTriggerDeletionStartedAt: { $exists: false },
                },
                { $set: { role: newName } },
                { session },
              ).exec();
              if (assignment.matchedCount !== affectedUserIds.length) {
                throw new RoleConflictError(
                  `Role "${currentName}" has a member being deleted or changed; retry the rename.`,
                );
              }
            }

            await assertLockOwnership?.();
            const updated = await Role.findById(role._id).session(session).exec();
            if (!updated) {
              throw new RoleConflictError(`Role "${newName}" disappeared during its rename.`);
            }
            renamedRole = updated.toObject({ versionKey: false }) as IRole;
          }, roleMutationTransactionOptions);
        } catch (error) {
          if (error instanceof RoleConflictError || error instanceof RoleCacheCoordinationError) {
            throw error;
          }
          if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
            throw new RoleConflictError(`Role "${newName}" already exists`);
          }
          if (!databaseWriteAttempted) {
            throw new RoleSafetyUnavailableError(
              'Role rename requires MongoDB transaction support; no rename was committed.',
              error,
            );
          }
          let cacheFailure: unknown;
          if (affectedUserIds.length > 0) {
            try {
              await invalidateAuthUserDocCache(affectedUserIds);
            } catch (invalidationError) {
              cacheFailure = invalidationError;
            }
          }
          throw new RoleSafetyStateUncertainError(
            `Role rename to "${newName}" did not return a confirmed transaction result; verify the role and its members before retrying.`,
            cacheFailure ? { transactionError: error, cacheFailure } : error,
          );
        } finally {
          await session.endSession().catch((error) => {
            logger.error('Failed to end MongoDB session after role rename', error);
          });
        }

        if (affectedUserIds.length > 0) {
          try {
            await invalidateAuthUserDocCache(affectedUserIds);
          } catch (error) {
            if (error instanceof RoleAuthUserDocCacheInvalidationError) {
              throw error;
            }
            throw new RoleSafetyStateUncertainError(
              `Role "${newName}" was renamed, but its members' auth cache could not be invalidated; verify the members before retrying.`,
              error,
            );
          }
        }
        return renamedRole;
      },
      (role) => (role ? [{ roleName: newName, value: role }] : []),
    );
  }

  /**
   * Updates access permissions for a specific role and multiple permission types.
   */
  async function updateAccessPermissions(
    roleName: string,
    permissionsUpdate: Record<string, Record<string, boolean>>,
    roleData?: IRole,
    baseOnly = false,
  ): Promise<void> {
    // Callers may supply a role snapshot, but permission writes must start from a fresh
    // database read while holding the same role lock as other role mutations.
    const updates: Record<string, Record<string, boolean>> = {};
    for (const [permissionType, permissions] of Object.entries(permissionsUpdate)) {
      if (
        permissionsSchema.shape &&
        permissionsSchema.shape[permissionType as keyof typeof permissionsSchema.shape]
      ) {
        updates[permissionType] = removeNullishValues(permissions) as Record<string, boolean>;
      }
    }
    if (!Object.keys(updates).length) {
      return;
    }

    try {
      const cache = deps.getCache?.(CacheKeys.ROLES);
      await withRoleCacheLocks(cache, [roleName], async (assertLockOwnership) => {
        const Role = mongoose.models.Role;
        const role = (await Role.findOne({
          name: roleName,
          ...(baseOnly ? { tenantId: null } : unscopedBaseRoleFilter()),
          ...(roleData?._id != null && { _id: roleData._id }),
        })
          .lean()
          .exec()) as IRole | null;
        if (!role) {
          return;
        }

        const currentPermissions =
          ((role as unknown as Record<string, unknown>).permissions as Record<
            string,
            Record<string, boolean>
          >) || {};
        const updatedPermissions: Record<string, Record<string, boolean>> = {
          ...currentPermissions,
        };
        let hasChanges = false;

        const unsetFields: Record<string, number> = {};
        const permissionTypes = Object.keys(permissionsSchema.shape || {});
        for (const permType of permissionTypes) {
          if (
            (role as unknown as Record<string, unknown>)[permType] &&
            typeof (role as unknown as Record<string, unknown>)[permType] === 'object'
          ) {
            logger.info(
              `Migrating '${roleName}' role from old schema: found '${permType}' at top level`,
            );

            updatedPermissions[permType] = {
              ...updatedPermissions[permType],
              ...((role as unknown as Record<string, unknown>)[permType] as Record<
                string,
                boolean
              >),
            };

            unsetFields[permType] = 1;
            hasChanges = true;
          }
        }

        // Migrate legacy SHARED_GLOBAL → SHARE for PROMPTS and AGENTS.
        // SHARED_GLOBAL was removed in favour of SHARE in PR #11283. If the DB still has
        // SHARED_GLOBAL but not SHARE, inherit the value so sharing intent is preserved.
        const legacySharedGlobalTypes = ['PROMPTS', 'AGENTS'];
        for (const legacyPermType of legacySharedGlobalTypes) {
          const existingTypePerms = currentPermissions[legacyPermType];
          if (
            existingTypePerms &&
            'SHARED_GLOBAL' in existingTypePerms &&
            !('SHARE' in existingTypePerms) &&
            updates[legacyPermType] &&
            // Don't override an explicit SHARE value the caller already provided
            !('SHARE' in updates[legacyPermType])
          ) {
            const inheritedValue = existingTypePerms['SHARED_GLOBAL'];
            updates[legacyPermType]['SHARE'] = inheritedValue;
            logger.info(
              `Migrating '${roleName}' role ${legacyPermType}.SHARED_GLOBAL=${inheritedValue} → SHARE`,
            );
          }
        }

        for (const [permissionType, permissions] of Object.entries(updates)) {
          const currentTypePermissions = currentPermissions[permissionType] || {};
          updatedPermissions[permissionType] = { ...currentTypePermissions };

          for (const [permission, value] of Object.entries(permissions)) {
            if (currentTypePermissions[permission] !== value) {
              updatedPermissions[permissionType][permission] = value;
              hasChanges = true;
              logger.info(
                `Updating '${roleName}' role permission '${permissionType}' '${permission}' from ${currentTypePermissions[permission]} to: ${value}`,
              );
            }
          }
        }

        // Clean up orphaned SHARED_GLOBAL fields left in DB after the schema rename.
        // Since we $set the full permissions object, deleting from updatedPermissions
        // is sufficient to remove the field from MongoDB.
        for (const legacyPermType of legacySharedGlobalTypes) {
          const existingTypePerms = currentPermissions[legacyPermType];
          if (existingTypePerms && 'SHARED_GLOBAL' in existingTypePerms) {
            if (!updates[legacyPermType]) {
              // permType wasn't in the update payload so the migration block above didn't run.
              // Create a writable copy and handle the SHARED_GLOBAL → SHARE inheritance here
              // to avoid removing SHARED_GLOBAL without writing SHARE (data loss).
              updatedPermissions[legacyPermType] = { ...existingTypePerms };
              if (!('SHARE' in existingTypePerms)) {
                updatedPermissions[legacyPermType]['SHARE'] = existingTypePerms['SHARED_GLOBAL'];
                logger.info(
                  `Migrating '${roleName}' role ${legacyPermType}.SHARED_GLOBAL=${existingTypePerms['SHARED_GLOBAL']} → SHARE`,
                );
              }
            }
            delete updatedPermissions[legacyPermType]['SHARED_GLOBAL'];
            hasChanges = true;
            logger.info(
              `Removed legacy SHARED_GLOBAL field from '${roleName}' role ${legacyPermType} permissions`,
            );
          }
        }

        if (hasChanges) {
          if (Object.keys(unsetFields).length > 0) {
            logger.info(
              `Unsetting old schema fields for '${roleName}' role: ${Object.keys(unsetFields).join(', ')}`,
            );
          }

          try {
            await runRoleCacheMutationLocked(
              cache,
              [roleName],
              async () => {
                const updatedRole = await Role.findOneAndUpdate(
                  {
                    _id: role._id,
                    ...roleVersionFilter((role as unknown as { __v?: unknown }).__v),
                  },
                  {
                    $set: { permissions: updatedPermissions },
                    ...(Object.keys(unsetFields).length > 0 ? { $unset: unsetFields } : {}),
                    $inc: { __v: 1 },
                  },
                  { new: true },
                )
                  .select('-__v')
                  .lean()
                  .exec();
                if (!updatedRole) {
                  throw new RoleCacheCoordinationError(
                    `Role "${roleName}" changed while updating permissions; retry the update`,
                  );
                }
                return updatedRole;
              },
              (updatedRole) => (updatedRole ? [{ roleName, value: updatedRole }] : []),
              assertLockOwnership,
            );
          } catch (updateError) {
            logger.error(`Error during role migration update: ${(updateError as Error).message}`);
            throw updateError;
          }

          if (Object.keys(unsetFields).length > 0) {
            logger.info(`Updated role '${roleName}' and removed old schema fields`);
          }
          logger.info(`Updated '${roleName}' role permissions`);
        } else {
          logger.info(`No changes needed for '${roleName}' role permissions`);
        }
      });
    } catch (error) {
      logger.error(`Failed to update ${roleName} role permissions:`, error);
      throw error;
    }
  }

  /**
   * Migrates roles from old schema to new schema structure.
   */
  async function migrateRoleSchema(roleName?: string): Promise<number> {
    try {
      const Role = mongoose.models.Role;
      let roleReferences: Array<Pick<IRole, '_id' | 'name'>>;
      if (roleName) {
        const role = (await Role.findOne({ name: roleName, ...unscopedBaseRoleFilter() })
          .select('_id name')
          .lean()
          .exec()) as Pick<IRole, '_id' | 'name'> | null;
        roleReferences = role ? [role] : [];
      } else {
        roleReferences = (await Role.find(unscopedBaseRoleFilter())
          .select('_id name')
          .lean()
          .exec()) as unknown as Array<Pick<IRole, '_id' | 'name'>>;
      }

      logger.info(`Migrating ${roleReferences.length} roles to new schema structure`);
      let migratedCount = 0;
      const migrationFailures: Array<{ roleName: string; cause: unknown }> = [];

      for (const roleReference of roleReferences) {
        const cache = deps.getCache?.(CacheKeys.ROLES);
        try {
          const didMigrate = await withRoleCacheLocks(
            cache,
            [roleReference.name],
            async (assertLockOwnership) => {
              // Read the legacy document after taking the role lock. The declared schema omits
              // legacy top-level permission fields, so use the raw read only after the Mongoose
              // query above supplied this exact, tenant-scoped document id.
              // eslint-disable-next-line no-restricted-syntax -- Exact _id was obtained from the tenant-scoped model query; raw access is needed for fields removed from the schema.
              const role = await Role.collection.findOne({ _id: roleReference._id });
              if (!role) {
                return false;
              }

              const permissionTypes = Object.keys(permissionsSchema.shape || {});
              const updatedPermissions: Record<string, unknown> = { ...role.permissions };
              const unsetFields: Record<string, number> = {};
              for (const permType of permissionTypes) {
                const legacyBlock = role[permType];
                if (legacyBlock && typeof legacyBlock === 'object') {
                  updatedPermissions[permType] = {
                    ...(updatedPermissions[permType] as Record<string, unknown> | undefined),
                    ...(legacyBlock as Record<string, unknown>),
                  };
                  unsetFields[permType] = 1;
                }
              }

              if (Object.keys(unsetFields).length === 0) {
                return false;
              }

              logger.info(`Migrating role '${role.name}' from old schema structure`);
              await runRoleCacheMutationLocked(
                cache,
                [role.name],
                async () => {
                  // eslint-disable-next-line no-restricted-syntax -- A raw update is required to unset fields that are deliberately absent from the current Mongoose schema.
                  const migrationResult = await Role.collection.updateOne(
                    { _id: role._id, ...roleVersionFilter(role.__v) },
                    {
                      $set: { permissions: updatedPermissions },
                      $unset: unsetFields,
                      $inc: { __v: 1 },
                    },
                  );
                  if (migrationResult.matchedCount !== 1) {
                    throw new RoleCacheCoordinationError(
                      `Role "${role.name}" changed during schema migration; retry the migration`,
                    );
                  }
                  return Role.findById(role._id).lean().exec();
                },
                (updatedRole) => (updatedRole ? [{ roleName: role.name, value: updatedRole }] : []),
                assertLockOwnership,
              );
              return true;
            },
          );

          if (didMigrate) {
            migratedCount++;
            logger.info(`Migrated role '${roleReference.name}'`);
          }
        } catch (error) {
          logger.error(
            `Failed to migrate role '${roleReference.name}': ${(error as Error).message}`,
          );
          migrationFailures.push({ roleName: roleReference.name, cause: error });
        }
      }

      if (migrationFailures.length > 0) {
        throw new RoleSchemaMigrationError(migratedCount, migrationFailures);
      }

      logger.info(`Migration complete: ${migratedCount} roles migrated`);
      return migratedCount;
    } catch (error) {
      logger.error(`Role schema migration failed: ${(error as Error).message}`);
      throw error;
    }
  }

  /** Rejects names that match system roles. */
  async function createRoleByName(roleData: Partial<IRole>): Promise<IRole> {
    const { name } = roleData;
    if (!name || typeof name !== 'string' || !name.trim()) {
      throw new Error('Role name is required');
    }
    const trimmed = name.trim();
    if (isSystemRoleName(trimmed)) {
      throw new RoleConflictError(`Cannot create role with reserved system name: ${name}`);
    }
    const Role = mongoose.models.Role;
    const cache = deps.getCache?.(CacheKeys.ROLES);
    try {
      const role = await runRoleCacheMutation(
        cache,
        [trimmed],
        async (assertLockOwnership) => {
          const existing = await Role.findOne({
            name: trimmed,
            ...unscopedBaseRoleFilter(),
          }).lean();
          if (existing) {
            throw new RoleConflictError(`Role "${trimmed}" already exists`);
          }
          try {
            await assertLockOwnership?.();
            return await new Role({ ...roleData, name: trimmed }).save();
          } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
              throw new RoleConflictError(`Role "${trimmed}" already exists`);
            }
            throw error;
          }
        },
        (createdRole) => [{ roleName: trimmed, value: createdRole.toObject() }],
      );
      return role.toObject() as IRole;
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 11000) {
        throw new RoleConflictError(`Role "${trimmed}" already exists`);
      }
      throw err;
    }
  }

  /** Deletes a custom role and reassigns its members in one MongoDB transaction. */
  async function deleteRoleByName(
    roleName: string,
    expectedRoleIdOrOptions?: RoleDeletionArgument,
    explicitOptions?: Omit<RoleDeletionOptions, 'id'>,
  ): Promise<IRole | null> {
    if (isSystemRoleName(roleName)) {
      throw new Error(`Cannot delete system role: ${roleName}`);
    }
    const options = isRoleDeletionOptions(expectedRoleIdOrOptions)
      ? expectedRoleIdOrOptions
      : explicitOptions;
    const expectedRoleId = isRoleDeletionOptions(expectedRoleIdOrOptions)
      ? expectedRoleIdOrOptions.id
      : expectedRoleIdOrOptions;
    const Role = mongoose.models.Role as Model<IRole>;
    const User = mongoose.models.User as Model<IUser>;
    const cache = deps.getCache?.(CacheKeys.ROLES);
    return await runRoleCacheMutation(cache, [roleName], async (assertLockOwnership) => {
      await options?.prepare?.();
      const session = await mongoose.startSession();
      let databaseWriteAttempted = false;
      let affectedUserIds: string[] = [];
      let deletedRole: IRole | null = null;
      let cascadeFailure: unknown;
      try {
        await session.withTransaction(async () => {
          await assertLockOwnership?.();
          const role = await Role.findOne({
            name: roleName,
            ...unscopedBaseRoleFilter(),
            ...(expectedRoleId != null && { _id: expectedRoleId }),
          })
            .session(session)
            .exec();
          if (!role) {
            deletedRole = null;
            return;
          }

          const roleFence = await Role.updateOne(
            { _id: role._id, name: roleName, ...roleVersionFilter(role.__v) },
            { $inc: { __v: 1 } },
            { session },
          ).exec();
          if (roleFence.matchedCount !== 1) {
            throw new RoleConflictError(`Role "${roleName}" changed concurrently; retry deletion.`);
          }
          databaseWriteAttempted = true;

          if (options?.cascade) {
            try {
              await options.cascade(session);
            } catch (error) {
              cascadeFailure = error;
              throw error;
            }
          }

          const members = await User.find({ role: roleName, ...unscopedBaseRoleFilter() })
            .select('_id')
            .session(session)
            .lean()
            .exec();
          affectedUserIds = members.map((member) => member._id.toString());
          if (affectedUserIds.length > 0) {
            const assignment = await User.updateMany(
              {
                _id: { $in: affectedUserIds },
                role: roleName,
                agentTriggerDeletionStartedAt: { $exists: false },
              },
              { $set: { role: SystemRoles.USER } },
              { session },
            ).exec();
            if (assignment.matchedCount !== affectedUserIds.length) {
              throw new RoleConflictError(
                `Role "${roleName}" has a member being deleted or changed; retry deletion.`,
              );
            }
          }

          const nextVersion = (typeof role.__v === 'number' ? role.__v : 0) + 1;
          const deletion = await Role.deleteOne(
            { _id: role._id, name: roleName, __v: nextVersion },
            { session },
          ).exec();
          if (deletion.deletedCount !== 1) {
            throw new RoleConflictError(`Role "${roleName}" changed during deletion; retry.`);
          }
          await assertLockOwnership?.();
          deletedRole = role.toObject({ versionKey: false }) as IRole;
        }, roleMutationTransactionOptions);
      } catch (error) {
        if (error instanceof RoleConflictError || error instanceof RoleCacheCoordinationError) {
          throw error;
        }
        if (cascadeFailure !== undefined) {
          throw new RoleDeletionTransactionAbortedError(roleName, cascadeFailure);
        }
        if (!databaseWriteAttempted) {
          throw new RoleSafetyUnavailableError(
            'Role deletion requires MongoDB transaction support; no deletion was committed.',
            error,
          );
        }
        let cacheFailure: unknown;
        if (affectedUserIds.length > 0) {
          try {
            await invalidateAuthUserDocCache(affectedUserIds);
          } catch (invalidationError) {
            cacheFailure = invalidationError;
          }
        }
        throw new RoleSafetyStateUncertainError(
          `Role deletion for "${roleName}" did not return a confirmed transaction result; verify the role and its members before retrying.`,
          cacheFailure ? { transactionError: error, cacheFailure } : error,
        );
      } finally {
        await session.endSession().catch((error) => {
          logger.error('Failed to end MongoDB session after role deletion', error);
        });
      }

      let roleCacheFailure: unknown;
      let roleCacheInvalidationFailed = false;
      if (deletedRole && cache) {
        try {
          await assertLockOwnership?.();
          // A concurrent reader may refill the cache after the pre-mutation eviction.
          await invalidateRoleCache(cache, [roleName]);
        } catch (cacheError) {
          roleCacheInvalidationFailed = true;
          roleCacheFailure = cacheError;
        }
      }

      let authUserDocCacheFailure: unknown;
      let authUserDocCacheInvalidationFailed = false;
      if (affectedUserIds.length > 0) {
        try {
          await invalidateAuthUserDocCache(affectedUserIds);
        } catch (error) {
          authUserDocCacheInvalidationFailed = true;
          authUserDocCacheFailure = error;
        }
      }

      if (roleCacheInvalidationFailed) {
        throw new RoleCacheCoordinationError(
          !authUserDocCacheInvalidationFailed
            ? `Role "${roleName}" was deleted, but its role cache could not be invalidated; retry deletion to repair the cache before relying on role reads.`
            : `Role "${roleName}" was deleted, but role-cache eviction and member auth-cache invalidation both failed; retry deletion to repair the caches before relying on role or member reads.`,
          !authUserDocCacheInvalidationFailed
            ? roleCacheFailure
            : { roleCacheFailure, authUserDocCacheFailure },
          true,
        );
      }

      if (authUserDocCacheInvalidationFailed) {
        if (authUserDocCacheFailure instanceof RoleAuthUserDocCacheInvalidationError) {
          throw authUserDocCacheFailure;
        }
        throw new RoleSafetyStateUncertainError(
          `Role "${roleName}" was deleted, but its members' auth cache could not be invalidated; verify the members before retrying.`,
          authUserDocCacheFailure,
        );
      }
      return deletedRole;
    });
  }

  async function updateUsersByRole(oldRole: string, newRole: string): Promise<void> {
    const affectedUserIds = await findUserIdsByRole(oldRole);
    if (oldRole === SystemRoles.ADMIN && newRole !== SystemRoles.ADMIN) {
      await updateUsersRoleByIds(affectedUserIds, newRole, {
        expectedCurrentRole: SystemRoles.ADMIN,
        minimumRemainingInRole: 1,
      });
      return;
    }
    await updateUsersRoleByIds(affectedUserIds, newRole, { expectedCurrentRole: oldRole });
  }

  async function findUserIdsByRole(
    roleName: string,
    options: { session?: ClientSession } = {},
  ): Promise<string[]> {
    const User = mongoose.models.User as Model<IUser>;
    const query = User.find({ role: roleName, ...unscopedBaseRoleFilter() }).select('_id');
    if (options.session) {
      query.session(options.session);
    }
    const users = await query.lean().exec();
    return users.map((u) => u._id.toString());
  }

  async function reassignUsersWithRoleFence(
    userIds: string[],
    newRole: string,
    expectedCurrentRole: string | null | undefined,
    assertLockOwnership?: () => Promise<void>,
    expectedTenantId?: string | null,
  ): Promise<void> {
    const uniqueUserIds = [...new Set(userIds)];
    if (uniqueUserIds.length === 0) {
      return;
    }

    const User = mongoose.models.User as Model<IUser>;
    const scopeFilter = expectedTenantId === undefined ? {} : { tenantId: expectedTenantId };
    const session = await mongoose.startSession();
    let userWriteAttempted = false;
    try {
      await session.withTransaction(async () => {
        await assertLockOwnership?.();
        await protectAdministrationOwner(uniqueUserIds, newRole, session);
        const users = await User.find({ _id: { $in: uniqueUserIds }, ...scopeFilter })
          .select('_id role tenantId')
          .session(session)
          .lean<IUser[]>()
          .exec();
        if (users.length !== uniqueUserIds.length) {
          throw new RoleConflictError(
            'One or more users disappeared before their role could be changed; reload and retry.',
          );
        }

        if (
          expectedCurrentRole !== undefined &&
          users.some((user) =>
            expectedCurrentRole === null ? user.role != null : user.role !== expectedCurrentRole,
          )
        ) {
          throw new RoleConflictError(
            `User assignment changed before moving to "${newRole}"; reload the role members and retry.`,
          );
        }

        if (
          expectedCurrentRole === undefined &&
          users.some(({ role }) => typeof role !== 'string' || role.length === 0)
        ) {
          throw new RoleConflictError(
            'One or more users have no current role; reload and repair the role assignment first.',
          );
        }
        const currentRoles = [
          ...new Set(users.map(({ role }) => role).filter((role): role is string => !!role)),
        ];
        const userTenantIds = [...new Set(users.map((user) => user.tenantId ?? null))];
        if (expectedTenantId === undefined && userTenantIds.length !== 1) {
          throw new RoleConflictError(
            'Users from multiple tenant scopes cannot be reassigned in one operation; retry separately by scope.',
          );
        }
        const roleTenantId = expectedTenantId === undefined ? userTenantIds[0]! : expectedTenantId;
        await fenceRoleDocumentsForMembershipChange(
          mongoose,
          session,
          [...currentRoles, newRole],
          newRole,
          roleTenantId,
          directory,
        );

        const assignmentFilter: Record<string, unknown> = {
          _id: { $in: uniqueUserIds },
          tenantId: roleTenantId,
          agentTriggerDeletionStartedAt: { $exists: false },
        };
        assignmentFilter.role =
          expectedCurrentRole === undefined ? { $in: currentRoles } : (expectedCurrentRole ?? null);
        userWriteAttempted = true;
        const assignment = await User.updateMany(
          assignmentFilter,
          { $set: { role: newRole } },
          { session },
        ).exec();
        if (assignment.matchedCount !== uniqueUserIds.length) {
          throw new RoleConflictError(
            'A user role assignment or account-deletion fence changed concurrently; reload and retry.',
          );
        }
        await assertLockOwnership?.();
      }, roleMutationTransactionOptions);
    } catch (error) {
      if (error instanceof RoleConflictError || error instanceof RoleCacheCoordinationError) {
        throw error;
      }
      if (!userWriteAttempted) {
        throw new RoleSafetyUnavailableError(
          'The role assignment transaction did not reach a user write; no role assignment was committed.',
          error,
        );
      }
      let cacheFailure: unknown;
      try {
        await invalidateAuthUserDocCache(uniqueUserIds);
      } catch (invalidationError) {
        cacheFailure = invalidationError;
      }
      throw new RoleSafetyStateUncertainError(
        'The role assignment transaction did not return a confirmed result; verify the affected users before retrying.',
        cacheFailure ? { transactionError: error, cacheFailure } : error,
      );
    } finally {
      await session.endSession().catch((error) => {
        logger.error('Failed to end MongoDB session after user role reassignment', error);
      });
    }

    try {
      await invalidateAuthUserDocCache(uniqueUserIds);
    } catch (error) {
      if (error instanceof RoleAuthUserDocCacheInvalidationError) {
        throw error;
      }
      throw new RoleSafetyStateUncertainError(
        'The role assignment committed, but auth-cache invalidation failed; verify the affected users before retrying.',
        error,
      );
    }
  }

  async function updateUsersRoleByIds(
    userIds: string[],
    newRole: string,
    options: {
      expectedCurrentRole?: string | null;
      expectedTenantId?: string | null;
      minimumRemainingInRole?: number;
    } = {},
  ): Promise<void> {
    const uniqueUserIds = [...new Set(userIds)];
    if (uniqueUserIds.length === 0) {
      return;
    }
    if (
      options.minimumRemainingInRole !== undefined &&
      typeof options.expectedCurrentRole !== 'string'
    ) {
      throw new Error('minimumRemainingInRole requires expectedCurrentRole');
    }
    const cache = deps.getCache?.(CacheKeys.ROLES);
    const User = mongoose.models.User as Model<IUser>;
    const scopeFilter =
      options.expectedTenantId === undefined ? {} : { tenantId: options.expectedTenantId };
    const reducesAdmin =
      options.expectedCurrentRole === SystemRoles.ADMIN && newRole !== SystemRoles.ADMIN;

    if (reducesAdmin) {
      await withRoleCacheLocks(cache, [SystemRoles.ADMIN, newRole], async (assertLockOwnership) => {
        await reassignUsersWhilePreservingAdmin(
          userIds,
          newRole,
          assertLockOwnership,
          options.expectedTenantId,
        );
      });
      return;
    }

    const lockedRoleNames =
      typeof options.expectedCurrentRole === 'string'
        ? [newRole, options.expectedCurrentRole]
        : [newRole];
    await withRoleCacheLocks(cache, lockedRoleNames, async (assertLockOwnership) => {
      await assertLockOwnership?.();
      if (options.expectedCurrentRole !== undefined) {
        const eligibleUserCount = await User.countDocuments({
          _id: { $in: uniqueUserIds },
          role: options.expectedCurrentRole,
          ...scopeFilter,
          agentTriggerDeletionStartedAt: { $exists: false },
        });
        if (eligibleUserCount !== uniqueUserIds.length) {
          throw new RoleConflictError(
            `User assignment or account-deletion state changed before moving to "${newRole}"; reload and retry.`,
          );
        }
        if (typeof options.expectedCurrentRole === 'string') {
          const currentRoleCount = await User.countDocuments({
            role: options.expectedCurrentRole,
            ...scopeFilter,
          });
          const remainingCount = currentRoleCount - eligibleUserCount;
          if (
            options.minimumRemainingInRole !== undefined &&
            remainingCount < options.minimumRemainingInRole
          ) {
            throw new RoleConflictError(
              `Cannot move users from "${options.expectedCurrentRole}"; at least ${options.minimumRemainingInRole} member must remain`,
            );
          }
        }
      }
      await reassignUsersWithRoleFence(
        uniqueUserIds,
        newRole,
        options.expectedCurrentRole,
        assertLockOwnership,
        options.expectedTenantId,
      );
    });
  }

  async function reassignUsersWhilePreservingAdmin(
    userIds: string[],
    newRole: string,
    assertLockOwnership?: () => Promise<void>,
    expectedTenantId?: string | null,
  ): Promise<void> {
    const uniqueUserIds = [...new Set(userIds)];
    if (uniqueUserIds.length === 0) {
      return;
    }

    const Role = mongoose.models.Role as Model<IRole>;
    const User = mongoose.models.User as Model<IUser>;
    const scopeFilter = expectedTenantId === undefined ? {} : { tenantId: expectedTenantId };
    const session = await mongoose.startSession();
    let userWriteAttempted = false;
    let transactionError: unknown;

    try {
      await session.withTransaction(async () => {
        await assertLockOwnership?.();
        await protectAdministrationOwner(uniqueUserIds, newRole, session);
        const users = await User.find({ _id: { $in: uniqueUserIds }, ...scopeFilter })
          .select('_id role tenantId')
          .session(session)
          .lean<IUser[]>()
          .exec();
        if (
          users.length !== uniqueUserIds.length ||
          users.some(({ role }) => role !== SystemRoles.ADMIN)
        ) {
          throw new RoleConflictError(
            'User assignment changed before moving from ADMIN; reload the role members and retry.',
          );
        }
        const userTenantIds = [...new Set(users.map((user) => user.tenantId ?? null))];
        if (expectedTenantId === undefined && userTenantIds.length !== 1) {
          throw new RoleConflictError(
            'Users from multiple tenant scopes cannot be reassigned in one operation; retry separately by scope.',
          );
        }
        const roleTenantId = expectedTenantId === undefined ? userTenantIds[0]! : expectedTenantId;
        const scopedFilter = { tenantId: roleTenantId };

        const fenceDefinition = async (name: string) =>
          directory.run(
            name,
            async () => {
              const definitionTenant =
                (await directory.resolve(name, { tenantId: roleTenantId ?? undefined })) ?? null;
              const role = await Role.findOne({ name, tenantId: definitionTenant })
                .select('_id __v')
                .session(session)
                .lean()
                .exec();
              if (!role) return null;
              const result = await Role.updateOne(
                { _id: role._id, ...roleVersionFilter(role.__v) },
                { $inc: { __v: 1 } },
                { session },
              ).exec();
              if (result.matchedCount !== 1)
                throw new RoleConflictError(
                  `Role "${name}" changed concurrently; reload and retry.`,
                );
              return role;
            },
            { tenantId: roleTenantId ?? undefined },
          );
        const adminRole = await fenceDefinition(SystemRoles.ADMIN);
        if (!adminRole)
          throw new RoleSafetyUnavailableError(
            'The ADMIN role record is unavailable; the protected reassignment was not performed.',
          );
        const targetRole = await fenceDefinition(newRole);
        if (!targetRole)
          throw new RoleConflictError(`Cannot assign users to missing role "${newRole}"`);

        const eligibleUserCount = await User.countDocuments({
          _id: { $in: uniqueUserIds },
          role: SystemRoles.ADMIN,
          ...scopedFilter,
          agentTriggerDeletionStartedAt: { $exists: false },
        })
          .session(session)
          .exec();
        if (eligibleUserCount !== uniqueUserIds.length) {
          throw new RoleConflictError(
            'User assignment changed before moving from ADMIN; reload the role members and retry.',
          );
        }

        const currentAdminCount = await User.countDocuments({
          role: SystemRoles.ADMIN,
          ...scopedFilter,
        })
          .session(session)
          .exec();
        if (currentAdminCount - eligibleUserCount < 1) {
          throw new RoleConflictError('Cannot remove the last admin user.');
        }

        userWriteAttempted = true;
        const assignment = await User.updateMany(
          {
            _id: { $in: uniqueUserIds },
            role: SystemRoles.ADMIN,
            ...scopedFilter,
            agentTriggerDeletionStartedAt: { $exists: false },
          },
          { $set: { role: newRole } },
          { session },
        ).exec();
        if (assignment.matchedCount !== uniqueUserIds.length) {
          throw new RoleConflictError(
            'User assignment changed during the protected reassignment; reload and retry.',
          );
        }
        await assertLockOwnership?.();
      }, roleMutationTransactionOptions);
    } catch (error) {
      transactionError = error;
    }

    if (transactionError) {
      if (userWriteAttempted) {
        try {
          await invalidateAuthUserDocCache(uniqueUserIds);
        } catch (cacheError) {
          await session.endSession().catch((endError) => {
            logger.error(
              'Failed to end MongoDB session after protected role reassignment',
              endError,
            );
          });
          throw new RoleSafetyStateUncertainError(
            'The protected ADMIN reassignment may have committed and auth-cache invalidation failed; verify the affected users before retrying.',
            cacheError,
          );
        }
      }

      await session.endSession().catch((endError) => {
        logger.error('Failed to end MongoDB session after protected role reassignment', endError);
      });

      if (transactionError instanceof RoleConflictError) {
        throw transactionError;
      }
      if (transactionError instanceof RoleSafetyUnavailableError) {
        throw transactionError;
      }
      if (userWriteAttempted) {
        throw new RoleSafetyStateUncertainError(
          'The protected ADMIN reassignment did not return a confirmed transaction result; verify the affected users before retrying.',
          transactionError,
        );
      }
      throw new RoleSafetyUnavailableError(
        'This ADMIN reassignment requires MongoDB transaction support; no user role change was committed.',
        transactionError,
      );
    }

    try {
      await invalidateAuthUserDocCache(uniqueUserIds);
    } catch (cacheError) {
      throw new RoleSafetyStateUncertainError(
        'The protected ADMIN reassignment committed, but auth-cache invalidation failed; verify the affected users before retrying.',
        cacheError,
      );
    } finally {
      await session.endSession().catch((endError) => {
        logger.error('Failed to end MongoDB session after protected role reassignment', endError);
      });
    }
  }

  async function invalidateAuthUserDocCache(userIds: string[]): Promise<void> {
    if (!isAuthUserDocCacheEnabled() || userIds.length === 0) {
      return;
    }
    const uniqueUserIds = [...new Set(userIds.map((userId) => userId.toString()))];
    let cache: CacheStore | undefined;
    try {
      cache = deps.getCache?.(CacheKeys.AUTH_USER_DOC);
      if (
        typeof cache?.get !== 'function' ||
        typeof cache.delete !== 'function' ||
        typeof cache.set !== 'function'
      ) {
        throw new Error(
          'Auth user document cache or its get/delete/set operations are unavailable.',
        );
      }

      const cacheWithErrorPolicy = cache as CacheStore & { throwOnErrors?: boolean };
      if (typeof cacheWithErrorPolicy.throwOnErrors === 'boolean') {
        cacheWithErrorPolicy.throwOnErrors = true;
      }
    } catch (cause) {
      process.env.AUTH_USER_CACHE_MODE = 'off';
      let invalidationCause: unknown = cause;
      try {
        const failedCache = cache;
        if (!failedCache || typeof failedCache.delete !== 'function') {
          throw new Error('Auth user document cache has no delete operation.');
        }
        const generationDeleted = await failedCache.delete(AUTH_USER_DOC_CACHE_GENERATION_KEY);
        if (
          generationDeleted !== true &&
          (typeof failedCache.get !== 'function' ||
            (await failedCache.get(AUTH_USER_DOC_CACHE_GENERATION_KEY)) !== undefined)
        ) {
          throw new Error('Auth user document cache generation could not be disabled.');
        }
      } catch (disableError) {
        invalidationCause = Object.assign(
          new Error('Auth cache validation and shared cache disable both failed.'),
          { cause, disableError },
        );
      }
      throw new RoleAuthUserDocCacheInvalidationError(
        uniqueUserIds,
        uniqueUserIds.map((userId) => ({ userId, cause: invalidationCause })),
      );
    }

    const authCache = cache as CacheStore;
    try {
      const generationUpdated = await authCache.set!(
        AUTH_USER_DOC_CACHE_GENERATION_KEY,
        randomUUID(),
      );
      if (generationUpdated !== true) {
        throw new Error('Auth user document cache generation could not be advanced.');
      }
    } catch (cause) {
      process.env.AUTH_USER_CACHE_MODE = 'off';
      let invalidationCause: unknown = cause;
      try {
        await deleteAuthUserDocCacheKey(authCache, AUTH_USER_DOC_CACHE_GENERATION_KEY);
      } catch (disableError) {
        invalidationCause = Object.assign(
          new Error('Auth cache invalidation and shared cache disable both failed.'),
          { cause, disableError },
        );
      }
      throw new RoleAuthUserDocCacheInvalidationError(
        uniqueUserIds,
        uniqueUserIds.map((userId) => ({ userId, cause: invalidationCause })),
      );
    }

    const invalidations = await Promise.allSettled(
      uniqueUserIds.map(async (userId) => {
        const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${userId}`;
        const cachedKeys = await authCache.get!(indexKey);
        if (cachedKeys !== undefined && !isStringArray(cachedKeys)) {
          throw new Error('Auth user document cache reverse index has an invalid value.');
        }
        if (isStringArray(cachedKeys)) {
          await Promise.all(cachedKeys.map((key) => deleteAuthUserDocCacheKey(authCache, key)));
        }
        await deleteAuthUserDocCacheKey(authCache, indexKey);
      }),
    );
    const failures = invalidations.flatMap((result, index) =>
      result.status === 'rejected' ? [{ userId: uniqueUserIds[index]!, cause: result.reason }] : [],
    );
    if (failures.length > 0) {
      throw new RoleAuthUserDocCacheInvalidationError(uniqueUserIds, failures);
    }
  }

  async function deleteAuthUserDocCacheKey(cache: CacheStore, key: string): Promise<void> {
    const deleted = await cache.delete!(key);
    if (deleted === true) {
      return;
    }
    if ((await cache.get!(key)) !== undefined) {
      throw new Error(`Auth user document cache entry could not be removed: ${key}`);
    }
  }

  async function listUsersByRole(
    roleName: string,
    options?: { limit?: number; offset?: number },
  ): Promise<IUser[]> {
    const User = mongoose.models.User as Model<IUser>;
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;
    return await User.find({ role: roleName, ...unscopedBaseRoleFilter() })
      .select('_id name email avatar')
      .sort({ _id: 1 })
      .skip(offset)
      .limit(limit)
      .lean<IUser[]>();
  }

  function assertBaseRoleContext(): void {
    const tenantId = getTenantId();
    if (tenantId && tenantId !== SYSTEM_TENANT_ID) {
      throw new Error('Base role operations require system or base context');
    }
  }

  async function getBaseRoleByName(
    roleName: string,
    fieldsToSelect?: string | string[] | null,
  ): Promise<IRole> {
    assertBaseRoleContext();
    if (await directory.mapped(roleName))
      return directory.run(roleName, () => getRoleByName(roleName, fieldsToSelect));
    return getRoleByName(roleName, fieldsToSelect, true);
  }

  async function updateBaseAccessPermissions(
    roleName: string,
    permissionsUpdate: Record<string, Record<string, boolean>>,
    roleData?: IRole,
  ): Promise<void> {
    assertBaseRoleContext();
    if (await directory.mapped(roleName))
      return directory.run(roleName, () =>
        updateAccessPermissions(roleName, permissionsUpdate, roleData),
      );
    return updateAccessPermissions(roleName, permissionsUpdate, roleData, true);
  }

  async function roleAllowsMemberScope(
    roleId: Types.ObjectId | string,
    tenantId: string | null,
  ): Promise<boolean> {
    const role = await getRoleById(roleId);
    if (!role) return false;
    const definitionScope = await directory.resolve(role.name, { tenantId: tenantId ?? undefined });
    return (role.tenantId ?? null) === (definitionScope ?? null);
  }

  async function memberFilter(roleId: Types.ObjectId | string) {
    const role = await getRoleById(roleId);
    if (!role) return null;
    const roleTenant = role.tenantId ?? null;
    const activeTenant = getTenantId();
    const includeBase =
      roleTenant !== null &&
      (!activeTenant || activeTenant === SYSTEM_TENANT_ID) &&
      (await directory.resolve(role.name, { tenantId: undefined })) === roleTenant;
    return { role: role.name, tenantId: includeBase ? { $in: [null, roleTenant] } : roleTenant };
  }

  async function listUsersByRoleId(
    roleId: Types.ObjectId | string,
    options?: { limit?: number; offset?: number },
  ): Promise<IUser[]> {
    const filter = await memberFilter(roleId);
    if (!filter) return [];
    const User = mongoose.models.User as Model<IUser>;
    return User.find(filter)
      .select('_id name email avatar')
      .sort({ _id: 1 })
      .skip(options?.offset ?? 0)
      .limit(options?.limit ?? 50)
      .lean<IUser[]>();
  }

  async function countUsersByRoleId(roleId: Types.ObjectId | string): Promise<number> {
    const filter = await memberFilter(roleId);
    if (!filter) return 0;
    return mongoose.models.User.countDocuments(filter);
  }

  async function countUsersByRole(roleName: string): Promise<number> {
    const User = mongoose.models.User as Model<IUser>;
    return await User.countDocuments({ role: roleName, ...unscopedBaseRoleFilter() });
  }

  async function countRolesByNameInScope(
    roleName: string,
    tenantId: string | null,
  ): Promise<number> {
    const Role = mongoose.models.Role as Model<IRole>;
    return await Role.countDocuments({ name: roleName, tenantId });
  }

  async function countUsersByRoleInScope(
    roleName: string,
    tenantId: string | null,
  ): Promise<number> {
    const User = mongoose.models.User as Model<IUser>;
    return await User.countDocuments({ role: roleName, tenantId });
  }

  async function ensureSystemRoleAuthorityReady(): Promise<void> {
    if (getTenantId() !== SYSTEM_TENANT_ID) throw new Error('ROLE_AUTHORITY_SYSTEM_REQUIRED');
    if (!(await directory.mapped(SystemRoles.USER))) return;
    const tenantId = await directory.resolve(SystemRoles.USER);
    if (!tenantId) throw new Error('USER_ROLE_DIRECTORY_INVALID');
    const Role = mongoose.models.Role as Model<IRole>;
    // eslint-disable-next-line no-restricted-syntax -- This preflight compares exact base and canonical scopes before any role is seeded.
    const records = await Role.collection
      .find({
        name: { $in: [SystemRoles.ADMIN, SystemRoles.USER] },
        tenantId: { $in: [null, tenantId] },
      })
      .toArray();
    for (const name of [SystemRoles.ADMIN, SystemRoles.USER]) {
      if (
        records.some((role) => role.name === name && role.tenantId == null) &&
        !records.some((role) => role.name === name && role.tenantId === tenantId)
      ) {
        throw new Error('USER_ROLE_DIRECTORY_CANONICAL_MISSING');
      }
    }
    await initializeRoles();
  }

  async function withSystemRoleWritersFenced<T>(
    scope: { roleName: 'USER' | 'ADMIN'; tenantId: string },
    operation: (assertLockOwnership: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    if (getTenantId() !== SYSTEM_TENANT_ID) throw new Error('ROLE_FENCE_OPERATOR_REQUIRED');
    const policy = await deps.getUserRoleDirectory?.();
    if (!policy?.includeLegacyUnscoped || policy.tenantId !== scope.tenantId) {
      throw new Error('ROLE_FENCE_DIRECTORY_MISMATCH');
    }
    if (![SystemRoles.USER, SystemRoles.ADMIN].includes(scope.roleName as SystemRoles)) {
      throw new Error('ROLE_FENCE_INVALID_ROLE');
    }
    const cache = deps.getCache?.(CacheKeys.ROLES);
    if (!cache?.crossProcess || !cache.acquireLock || !cache.renewLock || !cache.releaseLock) {
      throw new Error('ROLE_FENCE_CROSS_PROCESS_CACHE_REQUIRED');
    }
    return directory.run(scope.roleName, () =>
      withRoleCacheLocks(cache, [scope.roleName], async (assertOwnership) => {
        if (!assertOwnership) throw new Error('ROLE_FENCE_LOCK_REQUIRED');
        await assertOwnership();
        return operation(assertOwnership);
      }),
    );
  }

  return {
    withSystemRoleWritersFenced,
    listRoles,
    countRoles,
    initializeRoles,
    ensureSystemRoleAuthorityReady,
    getRoleByName: (name, fields) => directory.run(name, () => getRoleByName(name, fields)),
    getBaseRoleByName,
    getRoleById,
    findRolesByNames: async (names, fields) => {
      const systemNames = names.filter((name) => systemRoleValues.has(name.toUpperCase()));
      const ordinaryNames = names.filter((name) => !systemRoleValues.has(name.toUpperCase()));
      const batches = await Promise.all([
        ordinaryNames.length ? findRolesByNames(ordinaryNames, fields) : Promise.resolve([]),
        ...systemNames.map((name) =>
          directory.run(name.toUpperCase(), () => findRolesByNames([name], fields)),
        ),
      ]);
      return batches.flat();
    },
    updateRoleByName: (name, updates) => directory.run(name, () => updateRoleByName(name, updates)),
    updateRoleById,
    renameRoleById,
    renameRoleByName,
    updateAccessPermissions: (name, permissions, data) =>
      directory.run(name, () => updateAccessPermissions(name, permissions, data)),
    updateBaseAccessPermissions,
    migrateRoleSchema,
    createRoleByName,
    deleteRoleByName,
    updateUsersByRole,
    findUserIdsByRole,
    updateUsersRoleByIds,
    listUsersByRole,
    listUsersByRoleId,
    countUsersByRoleId,
    roleAllowsMemberScope,
    countRolesByNameInScope,
    countUsersByRole,
    countUsersByRoleInScope,
  };
}

export type RoleMethods = ReturnType<typeof createRoleMethods>;
