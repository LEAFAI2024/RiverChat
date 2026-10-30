import { Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CacheKeys, SystemRoles } from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type { UserRoleDirectoryReader } from './roleDirectory';
import type { CacheStore, IRole } from '~/types';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

interface RoleRecord {
  _id: Types.ObjectId;
  name: string;
  tenantId?: string;
  permissions: IRole['permissions'];
  __v?: number;
}

export interface UserRoleMergePlan {
  roleName?: 'USER' | 'ADMIN';
  canonicalId: string;
  legacyId: string;
  tenantId: string;
  /** Canonical EJSON preserves every stored field, including off-schema values. */
  before: string;
  sha256: string;
}

export interface UserRoleMergeInput {
  roleName?: 'USER' | 'ADMIN';
  legacyId: string;
  canonicalId: string;
  tenantId: string;
}

export interface UserRoleMergeReceipt {
  plan: UserRoleMergePlan;
  backupRef: string;
  canonicalVersion: number;
}

export interface UserRoleMergeDeps {
  getUserRoleDirectory: UserRoleDirectoryReader;
  getCache?: (key: string) => CacheStore | undefined;
  /** Must durably save AND verify this exact backup before returning a reference. */
  persistBackup: (plan: UserRoleMergePlan) => Promise<string>;
  /** Server-owned fence covering both USER scopes, their writers and cache publications.
   * A different-process local mutex or a caller-provided boolean is insufficient. */
  withRoleWritersFenced: <T>(
    scope: { roleName: 'USER' | 'ADMIN'; tenantId: string },
    operation: (assertLockOwnership: () => Promise<void>) => Promise<T>,
  ) => Promise<T>;
}

export class UserRoleMergeError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'UserRoleMergeError';
  }
}

/** Operator-only migration, never called during startup or normal role reads. */
export function createUserRoleMergeMethods(
  mongoose: typeof import('mongoose'),
  deps: UserRoleMergeDeps,
): {
  prepare: (input: UserRoleMergeInput) => Promise<UserRoleMergePlan>;
  apply: (plan: UserRoleMergePlan) => Promise<UserRoleMergeReceipt>;
  rollback: (receipt: UserRoleMergeReceipt) => Promise<void>;
} {
  const Role = mongoose.models.Role as Model<IRole>;
  const EJSON = mongoose.mongo.BSON.EJSON;
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');

  function requireOperator() {
    if (getTenantId() !== SYSTEM_TENANT_ID) {
      throw new UserRoleMergeError('USER_ROLE_MERGE_OPERATOR_REQUIRED');
    }
  }

  function version(record: RoleRecord) {
    return record.__v === undefined ? { __v: { $exists: false } } : { __v: record.__v };
  }

  function validateAdminPermissions(
    roleName: string,
    legacy: RoleRecord,
    canonical: RoleRecord,
  ): void {
    if (roleName === SystemRoles.ADMIN) {
      const withoutVoiceRead = (permissions: IRole['permissions']) => {
        const { LEAF_VOICE, ...rest } = permissions;
        const { READ, ...voice } = LEAF_VOICE ?? {};
        void READ;
        return { ...rest, LEAF_VOICE: voice };
      };
      if (
        canonical.permissions.LEAF_VOICE?.READ !== true ||
        !isDeepStrictEqual(
          withoutVoiceRead(legacy.permissions),
          withoutVoiceRead(canonical.permissions),
        )
      ) {
        throw new UserRoleMergeError('ADMIN_ROLE_MERGE_PERMISSIONS_CHANGED');
      }
    }
  }

  function unpack(plan: UserRoleMergePlan): { legacy: RoleRecord; canonical: RoleRecord } {
    if (digest(plan.before) !== plan.sha256) {
      throw new UserRoleMergeError('USER_ROLE_MERGE_BACKUP_INVALID');
    }
    // EJSON is stored by prepare, not evaluated or accepted as an arbitrary query.
    const decoded: { legacy: RoleRecord; canonical: RoleRecord } = EJSON.parse(plan.before);
    if (
      ![SystemRoles.USER, SystemRoles.ADMIN].includes(
        (plan.roleName ?? SystemRoles.USER) as SystemRoles,
      ) ||
      decoded.legacy?._id?.toString() !== plan.legacyId ||
      decoded.canonical?._id?.toString() !== plan.canonicalId ||
      decoded.legacy.name !== (plan.roleName ?? SystemRoles.USER) ||
      decoded.canonical.name !== (plan.roleName ?? SystemRoles.USER) ||
      (Object.prototype.hasOwnProperty.call(decoded.legacy, 'tenantId') &&
        decoded.legacy.tenantId !== null) ||
      decoded.canonical.tenantId !== plan.tenantId ||
      plan.legacyId === plan.canonicalId
    ) {
      throw new UserRoleMergeError('USER_ROLE_MERGE_BACKUP_INVALID');
    }
    validateAdminPermissions(plan.roleName ?? SystemRoles.USER, decoded.legacy, decoded.canonical);
    return decoded;
  }

  async function requireDirectory(tenantId: string) {
    const policy = await deps.getUserRoleDirectory();
    if (
      !tenantId.trim() ||
      tenantId === SYSTEM_TENANT_ID ||
      !policy?.includeLegacyUnscoped ||
      policy.tenantId !== tenantId
    ) {
      throw new UserRoleMergeError('USER_ROLE_MERGE_DIRECTORY_MISMATCH');
    }
  }

  async function evict(tenantId: string, roleName: string) {
    const cache = deps.getCache?.(CacheKeys.ROLES);
    if (!cache) return;
    if (!cache.delete)
      throw new UserRoleMergeError('USER_ROLE_MERGE_CACHE_INVALIDATION_UNAVAILABLE');
    for (const key of [roleName, `${roleName}:${tenantId}`]) {
      const removed = await cache.delete(key);
      if (removed !== true && (await cache.get(key)) != null) {
        throw new UserRoleMergeError('USER_ROLE_MERGE_CACHE_INVALIDATION_FAILED');
      }
    }
  }

  async function prepare(input: UserRoleMergeInput): Promise<UserRoleMergePlan> {
    requireOperator();
    if (
      !Types.ObjectId.isValid(input.legacyId) ||
      !Types.ObjectId.isValid(input.canonicalId) ||
      input.legacyId === input.canonicalId
    )
      throw new UserRoleMergeError('USER_ROLE_MERGE_INPUT_INVALID');
    await requireDirectory(input.tenantId);
    const roleName = input.roleName ?? SystemRoles.USER;
    if (![SystemRoles.USER, SystemRoles.ADMIN].includes(roleName as SystemRoles))
      throw new UserRoleMergeError('USER_ROLE_MERGE_INPUT_INVALID');
    // eslint-disable-next-line no-restricted-syntax -- Operator-supplied exact IDs and exact source scopes; full raw documents are required for a reversible backup.
    const legacy = await Role.collection.findOne<RoleRecord>({
      _id: new Types.ObjectId(input.legacyId),
      name: roleName,
      tenantId: null,
    });
    // eslint-disable-next-line no-restricted-syntax -- Exact ID and canonical definition tenant; no users or content are migrated.
    const canonical = await Role.collection.findOne<RoleRecord>({
      _id: new Types.ObjectId(input.canonicalId),
      name: roleName,
      tenantId: input.tenantId,
    });
    if (!legacy || !canonical) throw new UserRoleMergeError('USER_ROLE_MERGE_RECORD_MISSING');
    if (
      !legacy.permissions ||
      typeof legacy.permissions !== 'object' ||
      Array.isArray(legacy.permissions) ||
      !canonical.permissions ||
      typeof canonical.permissions !== 'object' ||
      Array.isArray(canonical.permissions)
    )
      throw new UserRoleMergeError('USER_ROLE_MERGE_PERMISSIONS_MISSING');
    validateAdminPermissions(roleName, legacy, canonical);
    const before = EJSON.stringify({ legacy, canonical }, { relaxed: false });
    return { ...input, before, sha256: digest(before) };
  }

  async function apply(plan: UserRoleMergePlan): Promise<UserRoleMergeReceipt> {
    requireOperator();
    return deps.withRoleWritersFenced(
      { roleName: plan.roleName ?? SystemRoles.USER, tenantId: plan.tenantId },
      async (assertOwnership) => applyFenced(plan, assertOwnership),
    );
  }

  async function applyFenced(
    plan: UserRoleMergePlan,
    assertOwnership: () => Promise<void>,
  ): Promise<UserRoleMergeReceipt> {
    await requireDirectory(plan.tenantId);
    const { legacy, canonical } = unpack(plan);
    const backupRef = await deps.persistBackup(plan);
    if (!backupRef.trim()) throw new UserRoleMergeError('USER_ROLE_MERGE_BACKUP_NOT_SAVED');
    await evict(plan.tenantId, plan.roleName ?? SystemRoles.USER);
    const session = await mongoose.startSession();
    let committed = false;
    try {
      await session.withTransaction(
        async () => {
          await assertOwnership();
          // eslint-disable-next-line no-restricted-syntax -- Exact snapshot CAS, in an operator-owned transaction; touching canonical fences concurrent permission edits.
          const fence = await Role.collection.updateOne(
            {
              _id: canonical._id,
              name: plan.roleName ?? SystemRoles.USER,
              tenantId: plan.tenantId,
              permissions: canonical.permissions,
              ...version(canonical),
            },
            { $inc: { __v: 1 } },
            { session },
          );
          if (fence.matchedCount !== 1)
            throw new UserRoleMergeError('USER_ROLE_MERGE_CANONICAL_CHANGED');
          // eslint-disable-next-line no-restricted-syntax -- Only the exact legacy USER snapshot is retired; no users, tenant IDs, or other roles are changed.
          const retired = await Role.collection.deleteOne(
            {
              _id: legacy._id,
              name: plan.roleName ?? SystemRoles.USER,
              tenantId: Object.prototype.hasOwnProperty.call(legacy, 'tenantId')
                ? { $type: 10 }
                : { $exists: false },
              permissions: legacy.permissions,
              ...version(legacy),
            },
            { session },
          );
          if (retired.deletedCount !== 1)
            throw new UserRoleMergeError('USER_ROLE_MERGE_LEGACY_CHANGED');
          await assertOwnership();
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        },
      );
      committed = true;
      try {
        await assertOwnership();
      } catch {
        throw new UserRoleMergeError('USER_ROLE_MERGE_COMMIT_STATUS_UNKNOWN');
      }
    } finally {
      await session.endSession();
      // A cache failure remains an error even if the transaction committed.
      await evict(plan.tenantId, plan.roleName ?? SystemRoles.USER);
    }
    if (!committed) throw new UserRoleMergeError('USER_ROLE_MERGE_NOT_COMMITTED');
    return { plan, backupRef, canonicalVersion: (canonical.__v ?? 0) + 1 };
  }

  async function rollback(receipt: UserRoleMergeReceipt): Promise<void> {
    requireOperator();
    return deps.withRoleWritersFenced(
      { roleName: receipt.plan.roleName ?? SystemRoles.USER, tenantId: receipt.plan.tenantId },
      async (assertOwnership) => rollbackFenced(receipt, assertOwnership),
    );
  }

  async function rollbackFenced(
    receipt: UserRoleMergeReceipt,
    assertOwnership: () => Promise<void>,
  ): Promise<void> {
    const { plan } = receipt;
    await requireDirectory(plan.tenantId);
    const { canonical, legacy } = unpack(plan);
    await evict(plan.tenantId, plan.roleName ?? SystemRoles.USER);
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          await assertOwnership();
          // eslint-disable-next-line no-restricted-syntax -- Restore only if nobody edited the retained USER since this merge.
          const fenced = await Role.collection.updateOne(
            {
              _id: canonical._id,
              name: plan.roleName ?? SystemRoles.USER,
              tenantId: plan.tenantId,
              __v: receipt.canonicalVersion,
              permissions: canonical.permissions,
            },
            canonical.__v === undefined
              ? { $unset: { __v: '' } }
              : { $set: { __v: canonical.__v } },
            { session },
          );
          if (fenced.matchedCount !== 1)
            throw new UserRoleMergeError('USER_ROLE_MERGE_ROLLBACK_CONFLICT');
          // eslint-disable-next-line no-restricted-syntax -- Restore the full BSON legacy snapshot, atomically with the canonical version fence.
          await Role.collection.insertOne(legacy, { session });
          await assertOwnership();
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        },
      );
      try {
        await assertOwnership();
      } catch {
        throw new UserRoleMergeError('USER_ROLE_MERGE_ROLLBACK_STATUS_UNKNOWN');
      }
    } finally {
      await session.endSession();
      await evict(plan.tenantId, plan.roleName ?? SystemRoles.USER);
    }
  }

  return { prepare, apply, rollback };
}
