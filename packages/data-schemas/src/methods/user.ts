import { randomUUID } from 'node:crypto';
import mongoose, { FilterQuery } from 'mongoose';
import {
  AUTH_USER_DOC_CACHE_TTL_MS,
  AUTH_USER_DOC_BY_ID_PREFIX,
  AUTH_USER_DOC_CACHE_GENERATION_KEY,
  CacheKeys,
  SystemRoles,
  BalanceRefillMode,
} from 'librechat-data-provider';
import type { RefillIntervalUnit, StatefulCodeEnvironment } from 'librechat-data-provider';
import type {
  IUser,
  BalanceConfig,
  CreateUserRequest,
  UserRecord,
  NewUserData,
  UserDeleteResult,
  CreateUserIfAbsentResult,
} from '~/types';
import type { TwoFactorEnrollmentGuard, TwoFactorEnrollmentUpdate } from '~/types';
import type { CacheStore } from '~/types';
import { scoreSearchMatch, buildUserSearchFilter } from '~/utils/search';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';
import { signPayload } from '~/crypto';
import logger from '~/config/winston';
import { createAdministrationModels } from '~/models/administration';

/** Default JWT session expiry: 15 minutes in milliseconds */
export const DEFAULT_SESSION_EXPIRY: number = 1000 * 60 * 15;
/** Minimum age before an explicitly offline operator may recover an abandoned deletion fence. */
export const USER_DELETION_FENCE_STALE_MS: number = 15 * 60_000;
/** Bounds concurrent bulk deletions held for one owner at any moment. */
const MAX_SUBAGENT_ADMISSION_FENCES = 32;

/** Providers whose credentials LibreChat owns, and therefore the only ones it can enroll in 2FA. */
const TWO_FACTOR_ENROLLMENT_PROVIDERS = [null, 'local', 'ldap'];
const TWO_FACTOR_ENROLLMENT_PROJECTION =
  '+totpSecret +backupCodes +pendingTotpSecret +pendingBackupCodes +twoFactorAcknowledgementNonceHash +twoFactorFinalizationNonceHash';

interface UserMethodDeps {
  getCache?: (key: string) => CacheStore | undefined;
  /** Resolves after the given milliseconds; tests pass one that need not wait out the cache TTL. */
  delay?: (ms: number) => Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Timers can fire a millisecond early, so the wait outlasts the cache TTL by this much. */
const AUTH_USER_DOC_EXPIRY_MARGIN_MS = 100;

/** Cached auth documents evicted at once when a reset touches every user. */
const TERMS_RESET_EVICTION_BATCH = 100;

function isAuthUserDocCacheEnabled(): boolean {
  return process.env.AUTH_USER_CACHE_MODE === 'on';
}

/**
 * A user-document write has already completed when this error is raised. Callers
 * must not interpret it as a database rollback or blindly retry a non-idempotent
 * operation; the auth cache may be only partially invalidated.
 */
export class AuthUserDocCacheInvalidationError extends Error {
  readonly code = 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED';
  readonly userId: string | undefined;
  readonly userDocumentMutationCommitted: boolean;
  readonly userDocumentMutationMayHaveCommitted: boolean;
  readonly invalidationCause: unknown;

  constructor(
    userId: string | undefined,
    userDocumentMutationCommitted: boolean,
    cause: unknown,
    userDocumentMutationMayHaveCommitted: boolean = userDocumentMutationCommitted,
  ) {
    super(
      `Auth user document cache invalidation failed for ${userId ? `user ${userId}` : 'a bulk user mutation'}; ` +
        `database mutation ${userDocumentMutationCommitted ? 'was committed' : 'was not confirmed'}.`,
    );
    this.name = 'AuthUserDocCacheInvalidationError';
    this.userId = userId;
    this.userDocumentMutationCommitted = userDocumentMutationCommitted;
    this.userDocumentMutationMayHaveCommitted = userDocumentMutationMayHaveCommitted;
    this.invalidationCause = cause;
  }
}

/** ADMIN account deletion is disabled unless it can be safely coordinated. */
export class AdminUserDeletionBlockedError extends Error {
  readonly code = 'ADMIN_USER_DELETE_BLOCKED';
  readonly mutationMayHaveCommitted = false;
  readonly userId: string;

  constructor(userId: string) {
    super('ADMIN user deletion is disabled because this deployment cannot guarantee role safety.');
    this.name = 'AdminUserDeletionBlockedError';
    this.userId = userId;
  }
}

/** The delete command failed after dispatch, so its commit outcome cannot be inferred. */
export class UserDeletionStateUncertainError extends Error {
  readonly code = 'USER_DELETE_STATE_UNCERTAIN';
  readonly mutationMayHaveCommitted = true;
  readonly userId: string;
  readonly cause: unknown;

  constructor(userId: string, cause: unknown) {
    super(`The deletion outcome for user ${userId} is uncertain.`);
    this.name = 'UserDeletionStateUncertainError';
    this.userId = userId;
    this.cause = cause;
  }
}

export class UserMutationStateUncertainError extends Error {
  readonly code = 'USER_MUTATION_STATE_UNCERTAIN';
  readonly mutationMayHaveCommitted = true;
  readonly userId: string | undefined;
  readonly cause: unknown;
  readonly cacheInvalidationCause: unknown;

  constructor(userId: string | undefined, cause: unknown, cacheInvalidationCause?: unknown) {
    super('The user document mutation outcome is uncertain.');
    this.name = 'UserMutationStateUncertainError';
    this.userId = userId;
    this.cause = cause;
    this.cacheInvalidationCause = cacheInvalidationCause;
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string');
}

export interface VerifiedLeafTenantUserRecord {
  readonly platformUserId: string;
  readonly displayName: string;
  readonly role: string | null;
}

export interface TenantLeafDirectoryAccount {
  readonly riverUserId: string;
  readonly leafUserId: string;
  readonly tenantId: string;
  readonly displayName?: string;
  readonly email?: string;
  readonly ambiguousSource: boolean;
}

export interface TenantLeafDirectoryPage {
  readonly items: TenantLeafDirectoryAccount[];
  readonly coverage: 'complete' | 'partial';
  readonly hasMore: boolean;
  readonly nextRiverUserId: string | null;
}

/** Factory function that takes mongoose instance and returns the methods */
export function createUserMethods(
  mongoose: typeof import('mongoose'),
  deps: UserMethodDeps = {},
): {
  findUser: (
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
  ) => Promise<IUser | null>;
  findUsers: (
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
    options?: { limit?: number; offset?: number; sort?: Record<string, 1 | -1> },
  ) => Promise<IUser[]>;
  listVerifiedLeafTenantUsers: (input: {
    tenantId: string;
    identities: readonly {
      riverUserId: string;
      leafUserId: string;
      displayName: string;
    }[];
    search: string | null;
    offset: number;
    limit: number;
  }) => Promise<VerifiedLeafTenantUserRecord[]>;
  listTenantLeafDirectoryAccounts: (input: {
    tenantId: string;
    afterRiverUserId: string | null;
    limit: number;
    search: string;
  }) => Promise<TenantLeafDirectoryPage>;
  findLeafNativeUserForTenant: (input: {
    tenantId: string;
    riverUserId: string;
  }) => Promise<IUser | null>;
  findVerifiedLeafNativeUser: (input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
  }) => Promise<IUser | null>;
  findOwnerContactUsers: (
    ownerIds: string[],
  ) => Promise<Array<Pick<IUser, '_id' | 'name' | 'username'>>>;
  countUsers: (filter?: FilterQuery<IUser>) => Promise<number>;
  createUser: (
    data: CreateUserRequest,
    balanceConfig?: BalanceConfig,
    disableTTL?: boolean,
    returnUser?: boolean,
  ) => Promise<mongoose.Types.ObjectId | Partial<IUser>>;
  createUserIfAbsent: (
    data: NewUserData,
    balanceConfig?: BalanceConfig,
  ) => Promise<CreateUserIfAbsentResult>;
  updateUser: (
    userId: string,
    updateData: Partial<IUser>,
    expectedState?: FilterQuery<IUser>,
    options?: { preserveExpiresAt?: boolean },
  ) => Promise<IUser | null>;
  awaitAuthUserDocEviction: (userId: string) => Promise<void>;
  consumeBackupCode: (userId: string, codeHash: string) => Promise<boolean>;
  claimSamlIdentity: (
    userId: string,
    samlId: string,
    profileData: Pick<Partial<IUser>, 'username' | 'name'>,
  ) => Promise<IUser | null>;
  updateTwoFactorEnrollment: (
    userId: string,
    guard: TwoFactorEnrollmentGuard,
    updateData: TwoFactorEnrollmentUpdate,
  ) => Promise<IUser | null>;
  acceptTerms: (userId: string) => Promise<IUser | null>;
  resetTermsAcceptance: () => Promise<{ modifiedCount: number }>;
  searchUsers: ({
    searchPattern,
    limit,
    fieldsToSelect,
  }: {
    searchPattern: string;
    limit?: number;
    fieldsToSelect?: string | string[] | null;
  }) => Promise<
    {
      _id: mongoose.Types.ObjectId;
      id: string;
      name?: string;
      username?: string;
      email: string;
      emailVerified: boolean;
      password?: string;
      avatar?: string;
      provider: string;
      role?: string;
      googleId?: string;
      facebookId?: string;
      openidId?: string;
      samlId?: string;
      ldapId?: string;
      githubId?: string;
      discordId?: string;
      appleId?: string;
      plugins?: string[];
      openidIssuer?: string;
      twoFactorEnabled?: boolean;
      totpSecret?: string;
      backupCodes?: Array<{
        codeHash: string;
        used: boolean;
        usedAt?: Date | null;
      }>;
      pendingTotpSecret?: string;
      pendingBackupCodes?: Array<{
        codeHash: string;
        used: boolean;
        usedAt?: Date | null;
      }>;
      twoFactorAcknowledgementNonceHash?: string | null;
      twoFactorFinalizationNonceHash?: string | null;
      refreshToken?: Array<{
        refreshToken: string;
      }>;
      expiresAt?: Date;
      termsAccepted?: boolean;
      personalization?: {
        memories?: boolean;
        statefulCodeEnvironment?: import('librechat-data-provider').StatefulCodeEnvironment;
        matterObservationMinimumScore?: number;
        matterDefaultAgentId?: string;
      };
      favorites?: import('librechat-data-provider').TUserFavorite[];
      skillStates?: Record<string, boolean>;
      createdAt?: Date;
      updatedAt?: Date;
      idOnTheSource?: string;
      tenantId?: string;
      federatedTokens?: import('~/types').OIDCTokens;
      openidTokens?: import('~/types').OIDCTokens;
      $locals: Record<string, unknown>;
      $op: 'save' | 'validate' | 'remove' | null;
      $where: Record<string, unknown>;
      baseModelName?: string;
      collection: mongoose.Collection;
      db: mongoose.Connection;
      errors?: mongoose.Error.ValidationError;
      isNew: boolean;
      schema: mongoose.Schema;
    }[]
  >;
  getUserById: (userId: string, fieldsToSelect?: string | string[] | null) => Promise<IUser | null>;
  generateToken: (user: IUser, expiresIn?: number) => Promise<string>;
  assertAccountErasureAllowed: () => Promise<void>;
  beginAgentTriggerUserDeletion: (
    userId: string,
    startedAt: Date,
  ) => Promise<'acquired' | 'in_progress' | 'missing'>;
  recoverStaleAgentTriggerUserDeletion: (
    userId: string,
    recoveredAt: Date,
  ) => Promise<'acquired' | 'in_progress' | 'missing'>;
  cancelAgentTriggerUserDeletion: (userId: string, startedAt: Date) => Promise<boolean>;
  isAgentTriggerPrincipalActive: (userId: string) => Promise<boolean>;
  fenceSubagentAdmission: (userId: string, token: string, fencedUntil: Date) => Promise<void>;
  renewSubagentAdmission: (userId: string, token: string, fencedUntil: Date) => Promise<boolean>;
  releaseSubagentAdmission: (userId: string, token: string) => Promise<void>;
  isSubagentOwnerAdmissible: (userId: string) => Promise<boolean>;
  deleteUserById: (userId: string) => Promise<UserDeleteResult>;
  updateUserPlugins: (
    userId: string,
    plugins: string[] | undefined,
    pluginKey: string,
    action: 'install' | 'uninstall',
  ) => Promise<IUser | null>;
  toggleUserMemories: (userId: string, memoriesEnabled: boolean) => Promise<IUser | null>;
  updateUserStatefulCodeEnvironment: (
    userId: string,
    environment: StatefulCodeEnvironment,
  ) => Promise<IUser | null>;
  updateUserMatterPreferences: (
    userId: string,
    preferences: { matterObservationMinimumScore?: number; matterDefaultAgentId?: string },
  ) => Promise<IUser | null>;
  updateUserAgentAppearance: (
    userId: string,
    agentId: string,
    appearance: string,
  ) => Promise<IUser | null>;
} {
  /**
   * Normalizes email fields in search criteria to lowercase and trimmed.
   * Handles both direct email fields and $or arrays containing email conditions.
   */
  function normalizeEmailInCriteria<T extends FilterQuery<IUser>>(criteria: T): T {
    const normalized = { ...criteria };
    if (typeof normalized.email === 'string') {
      normalized.email = normalized.email.trim().toLowerCase();
    }
    if (Array.isArray(normalized.$or)) {
      normalized.$or = normalized.$or.map((condition) => {
        if (typeof condition.email === 'string') {
          return { ...condition, email: condition.email.trim().toLowerCase() };
        }
        return condition;
      });
    }
    return normalized;
  }

  /**
   * Search for a single user based on partial data and return matching user document as plain object.
   * Email fields in searchCriteria are automatically normalized to lowercase for case-insensitive matching.
   */
  async function findUser(
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
  ): Promise<IUser | null> {
    const User = mongoose.models.User as mongoose.Model<IUser>;
    const normalizedCriteria = normalizeEmailInCriteria(searchCriteria);
    const query = User.findOne(normalizedCriteria);
    if (fieldsToSelect) {
      query.select(fieldsToSelect);
    }
    return await query.lean<IUser>();
  }

  async function findUsers(
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
    options?: { limit?: number; offset?: number; sort?: Record<string, 1 | -1> },
  ): Promise<IUser[]> {
    const User = mongoose.models.User as mongoose.Model<IUser>;
    const normalizedCriteria = normalizeEmailInCriteria(searchCriteria);
    const query = User.find(normalizedCriteria);
    if (fieldsToSelect) {
      query.select(fieldsToSelect);
    }
    if (options?.sort != null) {
      query.sort(options.sort);
    }
    if (options?.offset != null) {
      query.skip(options.offset);
    }
    if (options?.limit != null && options.limit > 0) {
      query.limit(options.limit);
    }
    return await query.lean<IUser[]>();
  }

  /**
   * Finds only User documents represented by the caller's verified, tenant-scoped identity list.
   * A system-scoped Mongoose query is intentional here: legacy LEAF accounts may not yet have
   * tenantId on their Mongo document. The exact identity allowlist and tenant-or-unclaimed
   * predicate keep this lookup scoped without exposing other tenants' legacy documents.
   */
  async function listVerifiedLeafTenantUsers(input: {
    tenantId: string;
    identities: readonly {
      riverUserId: string;
      leafUserId: string;
      displayName: string;
    }[];
    search: string | null;
    offset: number;
    limit: number;
  }): Promise<VerifiedLeafTenantUserRecord[]> {
    const { tenantId, identities, search, offset, limit } = input;
    if (
      typeof tenantId !== 'string' ||
      tenantId.length === 0 ||
      tenantId.trim() !== tenantId ||
      tenantId === SYSTEM_TENANT_ID ||
      !Array.isArray(identities) ||
      (search !== null && (typeof search !== 'string' || search.length > 256)) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 501
    ) {
      throw new Error('WHATSAPP_PLATFORM_USER_DIRECTORY_INVALID');
    }
    if (identities.length === 0) return [];

    const identityByRiverId = new Map<string, (typeof identities)[number]>();
    const objectIds = identities.map((identity) => {
      if (
        !identity ||
        !mongoose.Types.ObjectId.isValid(identity.riverUserId) ||
        typeof identity.leafUserId !== 'string' ||
        identity.leafUserId.length === 0 ||
        identity.leafUserId.trim() !== identity.leafUserId ||
        typeof identity.displayName !== 'string' ||
        identity.displayName.length === 0 ||
        identity.displayName.length > 2000 ||
        identity.displayName.trim() !== identity.displayName ||
        identityByRiverId.has(identity.riverUserId)
      ) {
        throw new Error('WHATSAPP_PLATFORM_USER_IDENTITY_INVALID');
      }
      identityByRiverId.set(identity.riverUserId, identity);
      return new mongoose.Types.ObjectId(identity.riverUserId);
    });

    const User = mongoose.models.User as mongoose.Model<IUser>;
    const records = await tenantStorage.run(
      { tenantId: SYSTEM_TENANT_ID },
      async () =>
        await User.find({
          _id: { $in: objectIds },
          provider: 'leaf',
          idOnTheSource: { $in: identities.map((identity) => identity.leafUserId) },
          tenantId: { $in: [tenantId, null, ''] },
        })
          .select('_id name role idOnTheSource')
          .lean<IUser[]>(),
    );

    const searchValue = search?.toLowerCase() ?? null;
    const eligible = records.flatMap((record) => {
      const platformUserId = record._id.toString();
      const identity = identityByRiverId.get(platformUserId);
      if (!identity || identity.leafUserId !== record.idOnTheSource) return [];
      const name: string =
        typeof record.name === 'string' && record.name.trim().length > 0
          ? record.name
          : identity.displayName;
      if (record.role != null && typeof record.role !== 'string') {
        throw new Error('WHATSAPP_PLATFORM_USER_RECORD_INVALID');
      }
      if (searchValue !== null && !name.toLowerCase().includes(searchValue)) return [];
      return [
        {
          _id: record._id,
          name,
          ...(typeof record.role === 'string' ? { role: record.role } : {}),
        },
      ];
    });

    eligible.sort((left, right) => {
      const byName = left.name.localeCompare(right.name);
      return byName === 0 ? left._id.toString().localeCompare(right._id.toString()) : byName;
    });
    return eligible.slice(offset, offset + limit).map((record) => ({
      platformUserId: record._id.toString(),
      displayName: record.name,
      role: typeof record.role === 'string' ? record.role : null,
    }));
  }

  async function listTenantLeafDirectoryAccounts(input: {
    tenantId: string;
    afterRiverUserId: string | null;
    limit: number;
    search: string;
  }): Promise<TenantLeafDirectoryPage> {
    const { tenantId, afterRiverUserId, limit, search } = input;
    if (
      typeof tenantId !== 'string' ||
      tenantId.length === 0 ||
      tenantId.trim() !== tenantId ||
      tenantId === SYSTEM_TENANT_ID ||
      (afterRiverUserId !== null && !/^[a-f\d]{24}$/i.test(afterRiverUserId)) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 200 ||
      typeof search !== 'string' ||
      search.length > 100 ||
      search.trim() !== search ||
      search !== search.toLowerCase()
    ) {
      throw new Error('LEAF_CONTACT_DIRECTORY_QUERY_INVALID');
    }

    const User = mongoose.models.User as mongoose.Model<IUser>;
    const searchPattern = search
      ? new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      : undefined;
    const filter: FilterQuery<IUser> = {
      provider: 'leaf',
      tenantId,
      ...(afterRiverUserId ? { _id: { $gt: new mongoose.Types.ObjectId(afterRiverUserId) } } : {}),
      ...(searchPattern ? { $or: [{ name: searchPattern }, { email: searchPattern }] } : {}),
    };
    const rows = await tenantStorage.run({ tenantId }, async () =>
      User.find(filter)
        .select('_id provider idOnTheSource tenantId name email')
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<
          Array<{
            _id: mongoose.Types.ObjectId;
            provider: string;
            idOnTheSource?: string;
            tenantId?: string;
            name?: string;
            email?: string;
          }>
        >(),
    );
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const leafUserIds = [
      ...new Set(
        pageRows
          .map((record) => record.idOnTheSource)
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
      ),
    ];
    const otherAccounts =
      leafUserIds.length === 0
        ? []
        : await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
            User.find({ provider: 'leaf', idOnTheSource: { $in: leafUserIds } })
              .select('_id idOnTheSource')
              .lean<Array<{ _id: mongoose.Types.ObjectId; idOnTheSource?: string }>>(),
          );
    const accountsByLeafId = new Map<string, Set<string>>();
    for (const account of otherAccounts) {
      if (typeof account.idOnTheSource !== 'string') continue;
      const riverUserId = account._id.toString();
      const accounts = accountsByLeafId.get(account.idOnTheSource) ?? new Set<string>();
      accounts.add(riverUserId);
      accountsByLeafId.set(account.idOnTheSource, accounts);
    }
    let incomplete = false;
    const items = pageRows.flatMap((record) => {
      const riverUserId = record._id.toString();
      const leafUserId = record.idOnTheSource;
      if (
        record.provider !== 'leaf' ||
        record.tenantId !== tenantId ||
        typeof leafUserId !== 'string' ||
        leafUserId.trim().length === 0
      ) {
        incomplete = true;
        return [];
      }
      const otherRiverUserIds = accountsByLeafId.get(leafUserId);
      const ambiguousSource = (otherRiverUserIds?.size ?? 0) > 1;
      if (ambiguousSource) incomplete = true;
      return [
        {
          riverUserId,
          leafUserId,
          tenantId,
          ...(typeof record.name === 'string' && record.name.trim()
            ? { displayName: record.name.trim() }
            : {}),
          ...(typeof record.email === 'string' && record.email.trim()
            ? { email: record.email.trim() }
            : {}),
          ambiguousSource,
        },
      ];
    });
    return {
      items,
      coverage: incomplete ? 'partial' : 'complete',
      hasMore,
      nextRiverUserId: hasMore ? pageRows[pageRows.length - 1]._id.toString() : null,
    };
  }

  /** Resolves one tenant-bound LEAF account, including a legacy record without tenantId. */
  async function findLeafNativeUserForTenant(input: {
    tenantId: string;
    riverUserId: string;
  }): Promise<IUser | null> {
    const { tenantId, riverUserId } = input;
    if (
      typeof tenantId !== 'string' ||
      !tenantId.trim() ||
      tenantId.trim() !== tenantId ||
      tenantId === SYSTEM_TENANT_ID ||
      typeof riverUserId !== 'string' ||
      !/^[a-f\d]{24}$/i.test(riverUserId)
    ) {
      throw new Error('LEAF_SCOPED_NATIVE_USER_QUERY_INVALID');
    }

    const User = mongoose.models.User as mongoose.Model<IUser>;
    return await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
      User.findOne({
        _id: new mongoose.Types.ObjectId(riverUserId),
        provider: 'leaf',
        $or: [{ tenantId }, { tenantId: { $exists: false } }],
      })
        .select('_id provider idOnTheSource tenantId role name email avatar')
        .lean<IUser | null>(),
    );
  }

  async function findVerifiedLeafNativeUser(input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
  }): Promise<IUser | null> {
    const { tenantId, riverUserId, leafUserId } = input;
    if (typeof leafUserId !== 'string' || !leafUserId.trim() || leafUserId.trim() !== leafUserId) {
      throw new Error('LEAF_VERIFIED_NATIVE_USER_QUERY_INVALID');
    }
    const user = await findLeafNativeUserForTenant({ tenantId, riverUserId });
    return user?.idOnTheSource === leafUserId ? user : null;
  }

  async function findOwnerContactUsers(
    ownerIds: string[],
  ): Promise<Array<Pick<IUser, '_id' | 'name' | 'username'>>> {
    if (ownerIds.length === 0) {
      return [];
    }

    const User = mongoose.models.User as mongoose.Model<IUser>;
    const objectIds = ownerIds.map((ownerId) => new mongoose.Types.ObjectId(ownerId));
    return await User.find({ _id: { $in: objectIds } })
      .select('_id name username')
      .lean<Array<Pick<IUser, '_id' | 'name' | 'username'>>>();
  }

  /**
   * Count the number of user documents in the collection based on the provided filter.
   */
  async function countUsers(filter: FilterQuery<IUser> = {}): Promise<number> {
    const User = mongoose.models.User;
    return await User.countDocuments(filter);
  }

  /**
   * Initializes a new user's start balance, with auto-refill settings when complete. The write is
   * insert-only, so it never replaces a balance that already exists or the activity recorded on it.
   */
  async function creditStartBalance(
    userId: mongoose.Types.ObjectId,
    balanceConfig?: BalanceConfig,
  ): Promise<void> {
    if (!balanceConfig?.enabled || !balanceConfig?.startBalance) {
      return;
    }

    const Balance = mongoose.models.Balance;
    const initial: {
      tokenCredits: number;
      autoRefillEnabled?: boolean;
      refillIntervalValue?: number;
      refillIntervalUnit?: RefillIntervalUnit;
      refillAmount?: number;
      refillMode?: BalanceRefillMode;
    } = { tokenCredits: balanceConfig.startBalance };

    if (
      balanceConfig.autoRefillEnabled &&
      balanceConfig.refillIntervalValue != null &&
      balanceConfig.refillIntervalUnit != null &&
      balanceConfig.refillAmount != null
    ) {
      initial.autoRefillEnabled = true;
      initial.refillIntervalValue = balanceConfig.refillIntervalValue;
      initial.refillIntervalUnit = balanceConfig.refillIntervalUnit;
      initial.refillAmount = balanceConfig.refillAmount;
      initial.refillMode = balanceConfig.refillMode ?? 'add';
    }

    await Balance.findOneAndUpdate(
      { _id: userId },
      { $setOnInsert: { ...initial, user: userId } },
      { upsert: true, new: true },
    ).lean();
  }

  /**
   * Creates a new user, optionally with a TTL of 1 week.
   */
  async function createUser(
    data: CreateUserRequest,
    balanceConfig?: BalanceConfig,
    disableTTL: boolean = true,
    returnUser: boolean = false,
  ): Promise<mongoose.Types.ObjectId | Partial<IUser>> {
    const User = mongoose.models.User;

    const userData: Partial<IUser> = {
      ...data,
      expiresAt: disableTTL ? undefined : new Date(Date.now() + 604800 * 1000), // 1 week in milliseconds
    };

    if (disableTTL) {
      delete userData.expiresAt;
    }

    const user = await User.create(userData);
    await creditStartBalance(user._id, balanceConfig);

    if (returnUser) {
      return user.toObject() as Partial<IUser>;
    }
    return user._id as mongoose.Types.ObjectId;
  }

  /**
   * Creates a user without a TTL, or reports `user_exists` when a unique email or provider
   * identity index already holds the account, as when concurrent first logins race to insert it.
   * The start balance is initialized under the new user's id before the user is inserted, so
   * the account is never visible without it and login balance sync never initializes it first.
   * Auth strategies may pass full, stale user snapshots; role mutations belong to protected role methods.
   * A balance write that fails, or an insert a unique index rejects, removes the balance under
   * the id that never became a user; any other insert failure keeps it, since an unacknowledged
   * insert may still have committed.
   */
  async function createUserIfAbsent(
    data: NewUserData,
    balanceConfig?: BalanceConfig,
  ): Promise<CreateUserIfAbsentResult> {
    const User = mongoose.models.User as mongoose.Model<IUser>;
    const userData: Partial<IUser> = { ...data };
    delete userData.expiresAt;

    const user = new User(userData);
    await user.validate();
    try {
      await creditStartBalance(user._id, balanceConfig);
    } catch (error) {
      await discardStartBalance(user._id, balanceConfig);
      throw error;
    }

    try {
      await user.save({ validateBeforeSave: false });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) {
        throw error;
      }
      await discardStartBalance(user._id, balanceConfig);
      return { ok: false, error: { code: 'user_exists' } };
    }

    return { ok: true, value: user.toObject() as UserRecord };
  }

  /** Removes, best effort, the start balance initialized for an id that never became a user. */
  async function discardStartBalance(
    userId: mongoose.Types.ObjectId,
    balanceConfig?: BalanceConfig,
  ): Promise<void> {
    if (!balanceConfig?.enabled || !balanceConfig?.startBalance) {
      return;
    }
    try {
      await mongoose.models.Balance.deleteOne({ _id: userId });
    } catch {
      logger.warn(
        '[createUserIfAbsent] Could not remove the start balance of a user never created',
        {
          userId: userId.toString(),
        },
      );
    }
  }

  /**
   * Update a user with new data without overwriting existing properties.
   * Removes pending-account expiry unless preserveExpiresAt is requested.
   */
  async function updateUser(
    userId: string,
    updateData: Partial<IUser>,
    expectedState: FilterQuery<IUser> = {},
    options: { preserveExpiresAt?: boolean } = {},
  ): Promise<IUser | null> {
    const User = mongoose.models.User;
    const safeUpdateData = { ...updateData };
    delete safeUpdateData.role;
    const updateOperation = {
      $set: safeUpdateData,
      ...(options.preserveExpiresAt ? {} : { $unset: { expiresAt: '' } }),
    };
    const updated = await attemptUserMutation(userId, () =>
      User.findOneAndUpdate({ ...expectedState, _id: userId }, updateOperation, {
        new: true,
        runValidators: true,
      }).lean<IUser>(),
    );
    await invalidateAuthUserDocCache(userId, updated !== null);
    return updated;
  }

  /**
   * Waits until old auth snapshots cannot be served if strict cache invalidation fails.
   * Callers revoke credentials and sessions before using this recovery barrier.
   */
  async function awaitAuthUserDocEviction(userId: string): Promise<void> {
    try {
      if (await invalidateAuthUserDocCache(userId, true)) {
        return;
      }
    } catch {
      logger.warn('[awaitAuthUserDocEviction] Auth cache generation could not be advanced', {
        userId,
      });
    }
    logger.warn(
      '[awaitAuthUserDocEviction] Auth cache entries remain; waiting for the configured cache TTL',
      {
        userId,
        waitMs: AUTH_USER_DOC_CACHE_TTL_MS + AUTH_USER_DOC_EXPIRY_MARGIN_MS,
      },
    );
    await (deps.delay ?? wait)(AUTH_USER_DOC_CACHE_TTL_MS + AUTH_USER_DOC_EXPIRY_MARGIN_MS);
  }

  /** Only the request that atomically consumes an unused recovery code may authenticate. */
  async function consumeBackupCode(userId: string, codeHash: string): Promise<boolean> {
    const result = await attemptUserMutation(userId, () =>
      mongoose.models.User.updateOne(
        { _id: userId, backupCodes: { $elemMatch: { codeHash, used: false } } },
        { $set: { 'backupCodes.$.used': true, 'backupCodes.$.usedAt': new Date() } },
      ),
    );
    if (result.modifiedCount !== 1) {
      return false;
    }
    await invalidateAuthUserDocCache(userId, true);
    return true;
  }

  /** Atomically updates a SAML user only when the incoming identity can claim the document. */
  async function claimSamlIdentity(
    userId: string,
    samlId: string,
    profileData: Pick<Partial<IUser>, 'username' | 'name'>,
  ): Promise<IUser | null> {
    const User = mongoose.models.User;
    const updated = await attemptUserMutation(userId, () =>
      User.findOneAndUpdate(
        {
          _id: userId,
          provider: 'saml',
          $or: [{ samlId }, { samlId: { $exists: false } }, { samlId: null }, { samlId: '' }],
        },
        { $set: { ...profileData, samlId }, $unset: { expiresAt: '' } },
        { new: true, runValidators: true },
      ).lean<IUser>(),
    );
    if (updated) {
      await invalidateAuthUserDocCache(userId, true);
    }
    return updated;
  }

  /**
   * Compare-and-swap for every step of required two-factor enrollment.
   * A moved predicate returns null rather than writing.
   */
  async function updateTwoFactorEnrollment(
    userId: string,
    guard: TwoFactorEnrollmentGuard,
    updateData: TwoFactorEnrollmentUpdate,
  ): Promise<IUser | null> {
    const User = mongoose.models.User;
    const updated = await attemptUserMutation(userId, () =>
      User.findOneAndUpdate(
        {
          _id: userId,
          twoFactorEnabled: { $ne: true },
          provider: { $in: TWO_FACTOR_ENROLLMENT_PROVIDERS },
          ...guard,
        },
        { $set: updateData, $unset: { expiresAt: '' } },
        { new: true, runValidators: true },
      )
        .select(TWO_FACTOR_ENROLLMENT_PROJECTION)
        .lean<IUser>(),
    );
    if (updated) {
      await invalidateAuthUserDocCache(userId, true);
    }
    return updated;
  }

  async function invalidateAuthUserDocCache(
    userId: string | undefined,
    userDocumentMutationCommitted = true,
    userDocumentMutationMayHaveCommitted = userDocumentMutationCommitted,
    throwOnCleanupFailure = false,
  ): Promise<boolean> {
    if (!isAuthUserDocCacheEnabled()) {
      return true;
    }
    let cache: CacheStore | undefined;
    let generationAdvanced = false;
    try {
      cache = deps.getCache?.(CacheKeys.AUTH_USER_DOC);
      if (typeof cache?.get !== 'function' || typeof cache?.delete !== 'function') {
        throw new Error('Auth user document cache or its get/delete operations are unavailable.');
      }

      /**
       * Keyv suppresses backend failures by default, returning undefined/false while
       * emitting an error event. Auth reads/writes already fall back to MongoDB on
       * cache failures, so enable strict mode for this dedicated auth cache store.
       */
      const cacheWithErrorPolicy = cache as CacheStore & { throwOnErrors?: boolean };
      if (typeof cacheWithErrorPolicy.throwOnErrors === 'boolean') {
        cacheWithErrorPolicy.throwOnErrors = true;
      }
      const authCache = cache as CacheStore;

      const generationWritten = await authCache.set(
        AUTH_USER_DOC_CACHE_GENERATION_KEY,
        randomUUID(),
      );
      if (generationWritten !== true) {
        throw new Error('Auth user document cache generation could not be advanced.');
      }
      generationAdvanced = true;
    } catch (error) {
      let invalidationCause: unknown = error;
      if (!generationAdvanced) {
        process.env.AUTH_USER_CACHE_MODE = 'off';
        try {
          const failedCache = cache;
          if (
            !failedCache ||
            typeof failedCache.delete !== 'function' ||
            typeof failedCache.get !== 'function'
          ) {
            throw new Error(
              'Auth user document cache cannot be disabled after invalidation failure.',
            );
          }
          await deleteAuthUserDocCacheKey(failedCache, AUTH_USER_DOC_CACHE_GENERATION_KEY);
        } catch (disableError) {
          invalidationCause = Object.assign(
            new Error('Auth cache invalidation and shared cache disable both failed.'),
            { cause: error, disableError },
          );
        }
      }
      throw new AuthUserDocCacheInvalidationError(
        userId,
        userDocumentMutationCommitted,
        invalidationCause,
        userDocumentMutationMayHaveCommitted,
      );
    }

    if (userId !== undefined) {
      const authCache = cache as CacheStore;
      const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${userId}`;
      let cachedKeys: unknown;
      try {
        cachedKeys = await authCache.get(indexKey);
        if (cachedKeys !== undefined && !isStringArray(cachedKeys)) {
          throw new Error('Auth user document cache reverse index has an invalid value.');
        }
        if (isStringArray(cachedKeys)) {
          await Promise.all(cachedKeys.map((key) => deleteAuthUserDocCacheKey(authCache, key)));
        }
      } catch (error) {
        if (throwOnCleanupFailure) {
          throw new AuthUserDocCacheInvalidationError(
            userId,
            userDocumentMutationCommitted,
            error,
            userDocumentMutationMayHaveCommitted,
          );
        }
        /** Generation already changed, so stale snapshots cannot be served; let the
         * credential barrier retry cleanup or wait for the cache TTL. */
        logger.warn('[invalidateAuthUserDocCache] Could not evict indexed auth cache entries', {
          userId,
        });
        return false;
      }

      try {
        await deleteAuthUserDocCacheKey(authCache, indexKey);
      } catch (error) {
        if (throwOnCleanupFailure) {
          throw new AuthUserDocCacheInvalidationError(
            userId,
            userDocumentMutationCommitted,
            error,
            userDocumentMutationMayHaveCommitted,
          );
        }
        /** The reverse index is cleanup metadata; all named auth snapshots are gone. */
        logger.warn('[invalidateAuthUserDocCache] Could not remove auth cache reverse index', {
          userId,
        });
      }
    }
    return true;
  }

  async function deleteAuthUserDocCacheKey(cache: CacheStore, key: string): Promise<void> {
    const deleted = await cache.delete!(key);
    if (deleted === true) {
      return;
    }

    /** A missing key is harmless; a false/void result with a remaining value is not. */
    if ((await cache.get(key)) !== undefined) {
      throw new Error(`Auth user document cache entry could not be removed: ${key}`);
    }
  }

  async function attemptUserMutation<T>(
    userId: string | undefined,
    mutation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await mutation();
    } catch (cause) {
      let cacheInvalidationCause: unknown;
      try {
        await invalidateAuthUserDocCache(userId, false, true, true);
      } catch (error) {
        cacheInvalidationCause = error;
      }
      throw new UserMutationStateUncertainError(userId, cause, cacheInvalidationCause);
    }
  }

  /**
   * Atomically records terms acceptance for a user.
   * A null-guarded claim stamps termsAcceptedAt only when no timestamp is
   * already stored (explicit null from the schema default, a missing legacy
   * field, or a terms reset), so the first acceptance within a terms cycle is
   * preserved across concurrent or repeated requests. The repeat-acceptance
   * fallback is guarded by the exact complement (a non-null timestamp) so it
   * can never resurrect termsAccepted into a cycle that config/reset-terms.js
   * started between the two updates; when both guards miss because a reset
   * raced in, the claim retries and records a fresh stamped acceptance. Plain
   * updates are used instead of an aggregation pipeline with $$NOW, which
   * Amazon DocumentDB rejects.
   */
  /** Withdraws every user's acceptance and evicts their cached auth documents, so a reset takes effect at once. */
  async function resetTermsAcceptance(): Promise<{ modifiedCount: number }> {
    const User = mongoose.models.User;
    const result = await attemptUserMutation(undefined, () =>
      User.updateMany(
        {},
        {
          $set: { termsAccepted: false, termsAcceptedAt: null },
          $unset: { termsAcceptedSource: 1 },
        },
      ),
    );
    /** Every user, not only those read as accepted beforehand: an acceptance racing the update may be cached. */
    const cursor = User.find({}).select('_id').lean().cursor();
    let batch: string[] = [];
    for await (const user of cursor) {
      batch.push(String(user._id));
      if (batch.length === TERMS_RESET_EVICTION_BATCH) {
        await Promise.all(batch.map((userId) => invalidateAuthUserDocCache(userId)));
        batch = [];
      }
    }
    await Promise.all(batch.map((userId) => invalidateAuthUserDocCache(userId)));
    if (isAuthUserDocCacheEnabled()) {
      /**
       * A request that read the old document before the update can still fill the cache after
       * the eviction above, so no eviction result proves the reset took effect. Only expiry does.
       */
      logger.info('[resetTermsAcceptance] Waiting for cached auth documents to expire', {
        waitMs: AUTH_USER_DOC_CACHE_TTL_MS + AUTH_USER_DOC_EXPIRY_MARGIN_MS,
      });
      await (deps.delay ?? wait)(AUTH_USER_DOC_CACHE_TTL_MS + AUTH_USER_DOC_EXPIRY_MARGIN_MS);
    }
    return { modifiedCount: result.modifiedCount };
  }

  async function acceptTerms(userId: string): Promise<IUser | null> {
    const User = mongoose.models.User;
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const firstAcceptance = await attemptUserMutation(userId, () =>
        User.findOneAndUpdate(
          { _id: userId, termsAcceptedAt: null },
          {
            $set: { termsAccepted: true, termsAcceptedAt: new Date() },
            $unset: { termsAcceptedSource: 1 },
          },
          { new: true, runValidators: true },
        ).lean<IUser>(),
      );
      if (firstAcceptance) {
        await invalidateAuthUserDocCache(userId, true);
        return firstAcceptance;
      }
      const reacceptance = await attemptUserMutation(userId, () =>
        User.findOneAndUpdate(
          { _id: userId, termsAcceptedAt: { $ne: null } },
          { $set: { termsAccepted: true } },
          { new: true, runValidators: true },
        ).lean<IUser>(),
      );
      if (reacceptance) {
        await invalidateAuthUserDocCache(userId, true);
        return reacceptance;
      }
      const exists = await User.exists({ _id: userId });
      if (!exists) {
        return null;
      }
    }
    return null;
  }

  /**
   * Retrieve a user by ID and convert the found user document to a plain object.
   */
  async function getUserById(
    userId: string,
    fieldsToSelect?: string | string[] | null,
  ): Promise<IUser | null> {
    const User = mongoose.models.User;
    const query = User.findById(userId);
    if (fieldsToSelect) {
      query.select(fieldsToSelect);
    }
    return await query.lean<IUser>();
  }

  /**
   * Delete a user by their unique ID.
   */
  async function deleteUserById(userId: string): Promise<UserDeleteResult> {
    const User = mongoose.models.User;
    const adminStillExists = await User.exists({ _id: userId, role: SystemRoles.ADMIN });
    if (adminStillExists) {
      throw new AdminUserDeletionBlockedError(userId);
    }

    // Remove personal grants before committing the account deletion. If grant cleanup
    // fails, the account remains intact and the caller can safely retry the operation.
    await mongoose.models.ToolApprovalGrant?.deleteMany({ user: userId });

    let result: Awaited<ReturnType<typeof User.deleteOne>>;
    try {
      // The role predicate is part of the delete command itself: a concurrent role
      // promotion cannot turn this into an ADMIN deletion after a prior read.
      result = await User.deleteOne({ _id: userId, role: { $ne: SystemRoles.ADMIN } });
    } catch (error: unknown) {
      try {
        // A transport/server error can happen after Mongo committed the delete. Clear
        // auth cache before surfacing uncertainty; preserve both facts if that fails.
        await invalidateAuthUserDocCache(userId, false, true, true);
      } catch (cacheError) {
        if (cacheError instanceof AuthUserDocCacheInvalidationError) {
          throw cacheError;
        }
        throw new UserDeletionStateUncertainError(userId, { error, cacheError });
      }
      throw new UserDeletionStateUncertainError(userId, error);
    }

    if (result.deletedCount === 0) {
      const adminStillExists = await User.exists({ _id: userId, role: SystemRoles.ADMIN });
      if (adminStillExists) {
        throw new AdminUserDeletionBlockedError(userId);
      }
      return { deletedCount: 0, message: 'No user found with that ID.' };
    }

    await invalidateAuthUserDocCache(userId, true, true, true);
    return { deletedCount: result.deletedCount, message: 'User was deleted successfully.' };
  }

  /** Organization-owned records require a retention/handover plan before account erasure. */
  async function assertAccountErasureAllowed(): Promise<void> {
    const { SystemAdministration } = createAdministrationModels(mongoose);
    if (await SystemAdministration.exists({ _id: 'system' })) {
      throw Object.assign(new Error('ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN'), {
        code: 'ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN',
      });
    }
  }

  /** Establishes the durable admission fence used while account deletion drains triggers. */
  async function beginAgentTriggerUserDeletion(
    userId: string,
    startedAt: Date,
  ): Promise<'acquired' | 'in_progress' | 'missing'> {
    if (!(startedAt instanceof Date) || !Number.isFinite(startedAt.getTime())) {
      throw new TypeError('startedAt must be a valid Date');
    }
    await assertAccountErasureAllowed();
    const User = mongoose.models.User;
    const result = await attemptUserMutation(userId, () =>
      User.updateOne(
        {
          _id: userId,
          role: { $ne: SystemRoles.ADMIN },
          agentTriggerDeletionStartedAt: { $exists: false },
        },
        { $set: { agentTriggerDeletionStartedAt: startedAt } },
      ),
    );
    if (result.modifiedCount === 1) {
      await invalidateAuthUserDocCache(userId, true);
      return 'acquired';
    }
    const currentUser = await User.findById(userId).select('role').lean<{ role?: string }>();
    if (currentUser == null) {
      return 'missing';
    }
    if (currentUser.role === SystemRoles.ADMIN) {
      throw new AdminUserDeletionBlockedError(userId);
    }
    return 'in_progress';
  }

  /** Replaces an abandoned fence only for an operator-confirmed offline deployment.
   * Normal request paths must never call this: age alone cannot prove the prior owner died. */
  async function recoverStaleAgentTriggerUserDeletion(
    userId: string,
    recoveredAt: Date,
  ): Promise<'acquired' | 'in_progress' | 'missing'> {
    if (!(recoveredAt instanceof Date) || !Number.isFinite(recoveredAt.getTime())) {
      throw new TypeError('recoveredAt must be a valid Date');
    }
    const User = mongoose.models.User;
    await assertAccountErasureAllowed();
    const staleBefore = new Date(recoveredAt.getTime() - USER_DELETION_FENCE_STALE_MS);
    const result = await attemptUserMutation(userId, () =>
      User.updateOne(
        {
          _id: userId,
          role: { $ne: SystemRoles.ADMIN },
          agentTriggerDeletionStartedAt: { $lte: staleBefore },
        },
        { $set: { agentTriggerDeletionStartedAt: recoveredAt } },
      ),
    );
    if (result.modifiedCount === 1) {
      await invalidateAuthUserDocCache(userId, true);
      return 'acquired';
    }
    const currentUser = await User.findById(userId).select('role').lean<{ role?: string }>();
    if (currentUser == null) {
      return 'missing';
    }
    if (currentUser.role === SystemRoles.ADMIN) {
      throw new AdminUserDeletionBlockedError(userId);
    }
    return 'in_progress';
  }

  /** Releases only the account-deletion attempt that owns this exact fence. */
  async function cancelAgentTriggerUserDeletion(userId: string, startedAt: Date): Promise<boolean> {
    const User = mongoose.models.User;
    const result = await attemptUserMutation(userId, () =>
      User.updateOne(
        { _id: userId, agentTriggerDeletionStartedAt: startedAt },
        { $unset: { agentTriggerDeletionStartedAt: 1 } },
      ),
    );
    if (result.modifiedCount === 1) {
      await invalidateAuthUserDocCache(userId, true);
      return true;
    }
    return false;
  }

  async function isAgentTriggerPrincipalActive(userId: string): Promise<boolean> {
    const User = mongoose.models.User;
    return (
      (await User.exists({ _id: userId, agentTriggerDeletionStartedAt: { $exists: false } })) !=
      null
    );
  }

  /**
   * Closes subagent admission for one owner while a bulk conversation deletion drains
   * its live children. Every concurrent deletion holds its own fence, so admission
   * reopens only once the last one finishes, in whatever order they complete. Each
   * fence expires on its own, so a process that dies mid-delete cannot lock the
   * account out of running subagents, and expired fences are pruned as new ones
   * arrive rather than accumulating.
   */
  async function fenceSubagentAdmission(
    userId: string,
    token: string,
    fencedUntil: Date,
  ): Promise<void> {
    if (!(fencedUntil instanceof Date) || !Number.isFinite(fencedUntil.getTime())) {
      throw new TypeError('fencedUntil must be a valid Date');
    }
    if (token.length === 0 || token.length > 128) {
      throw new TypeError('A subagent admission fence needs a bounded owner token');
    }
    const User = mongoose.models.User;
    /** Plain update operators only: DocumentDB rejects pipeline-form updates, and
     * this runs before any deletion, so using one would fail the whole endpoint. */
    const pruned = await attemptUserMutation(userId, () =>
      User.updateOne(
        { _id: userId },
        { $pull: { subagentAdmissionFences: { expiresAt: { $lte: new Date() } } } },
        { timestamps: false },
      ),
    );
    let userDocumentMutationCommitted = pruned.modifiedCount === 1;
    try {
      /** Admitted only while the owner is under the concurrent-deletion cap. Dropping
       * an active fence to make room would reopen admission for a deletion that is
       * still running, so an excess deletion is refused instead. */
      const fenced = await attemptUserMutation(userId, () =>
        User.updateOne(
          {
            _id: userId,
            [`subagentAdmissionFences.${MAX_SUBAGENT_ADMISSION_FENCES - 1}`]: {
              $exists: false,
            },
          },
          { $push: { subagentAdmissionFences: { token, expiresAt: fencedUntil } } },
          { timestamps: false },
        ),
      );
      userDocumentMutationCommitted ||= fenced.modifiedCount === 1;
      if (fenced.matchedCount !== 1) {
        throw new Error('Too many concurrent bulk deletions are already fencing this owner.');
      }
    } finally {
      /** The prune above commits on its own, so a refused or failed fence still leaves
       * the cached document describing entries the collection no longer holds. */
      if (userDocumentMutationCommitted) {
        await invalidateAuthUserDocCache(userId, true);
      }
    }
  }

  /** Extends only this deletion's own fence while its work is still running. */
  async function renewSubagentAdmission(
    userId: string,
    token: string,
    fencedUntil: Date,
  ): Promise<boolean> {
    if (!(fencedUntil instanceof Date) || !Number.isFinite(fencedUntil.getTime())) {
      throw new TypeError('fencedUntil must be a valid Date');
    }
    const User = mongoose.models.User;
    const result = await attemptUserMutation(userId, () =>
      User.updateOne(
        { _id: userId, 'subagentAdmissionFences.token': token },
        { $set: { 'subagentAdmissionFences.$.expiresAt': fencedUntil } },
        { timestamps: false },
      ),
    );
    if (result.modifiedCount === 1) {
      await invalidateAuthUserDocCache(userId, true);
    }
    return result.matchedCount === 1;
  }

  /** Lifts only this deletion's fence, so an overlapping one keeps admission closed. */
  async function releaseSubagentAdmission(userId: string, token: string): Promise<void> {
    const User = mongoose.models.User;
    const result = await attemptUserMutation(userId, () =>
      User.updateOne(
        { _id: userId },
        { $pull: { subagentAdmissionFences: { token } } },
        { timestamps: false },
      ),
    );
    if (result.modifiedCount === 1) {
      await invalidateAuthUserDocCache(userId, true);
    }
  }

  /** True while this owner may admit a new child: no account deletion, no live fence. */
  async function isSubagentOwnerAdmissible(userId: string): Promise<boolean> {
    const User = mongoose.models.User;
    return (
      (await User.exists({
        _id: userId,
        agentTriggerDeletionStartedAt: { $exists: false },
        subagentAdmissionFences: { $not: { $elemMatch: { expiresAt: { $gt: new Date() } } } },
      })) != null
    );
  }

  /**
   * Generates a JWT token for a given user.
   * @param user - The user object
   * @param expiresIn - Optional expiry time in milliseconds. Default: 15 minutes
   */
  async function generateToken(user: IUser, expiresIn?: number): Promise<string> {
    if (!user) {
      throw new Error('No user provided');
    }

    const expires = expiresIn ?? DEFAULT_SESSION_EXPIRY;

    return await signPayload({
      payload: {
        id: user._id,
        username: user.username,
        provider: user.provider,
        email: user.email,
        /** `iat` is whole seconds, too coarse to order this token against a password reset that
         * lands in the same second. `isTokenRetired` reads this claim to settle that exactly. */
        issuedAtMs: Date.now(),
      },
      secret: process.env.JWT_SECRET,
      expirationTime: expires / 1000,
    });
  }

  /**
   * Update a user's personalization memories setting.
   * Handles the edge case where the personalization object doesn't exist.
   */
  async function toggleUserMemories(
    userId: string,
    memoriesEnabled: boolean,
  ): Promise<IUser | null> {
    const User = mongoose.models.User;

    // First, ensure the personalization object exists
    const user = await User.findById(userId);
    if (!user) {
      return null;
    }

    // Use $set to update the nested field, which will create the personalization object if it doesn't exist
    const updateOperation = {
      $set: {
        'personalization.memories': memoriesEnabled,
      },
    };

    const updated = await attemptUserMutation(userId, () =>
      User.findByIdAndUpdate(userId, updateOperation, {
        new: true,
        runValidators: true,
      }).lean<IUser>(),
    );
    if (updated) {
      await invalidateAuthUserDocCache(userId, true);
    }
    return updated;
  }

  async function updateUserStatefulCodeEnvironment(
    userId: string,
    environment: StatefulCodeEnvironment,
  ): Promise<IUser | null> {
    const User = mongoose.models.User;
    const updated = await attemptUserMutation(userId, () =>
      User.findByIdAndUpdate(
        userId,
        { $set: { 'personalization.statefulCodeEnvironment': environment } },
        { new: true, runValidators: true },
      ).lean<IUser>(),
    );
    if (updated) {
      await invalidateAuthUserDocCache(userId, true);
    }
    return updated;
  }

  async function updateUserMatterPreferences(
    userId: string,
    preferences: { matterObservationMinimumScore?: number; matterDefaultAgentId?: string },
  ): Promise<IUser | null> {
    if (
      Object.keys(preferences).length === 0 ||
      (preferences.matterObservationMinimumScore !== undefined &&
        (!Number.isInteger(preferences.matterObservationMinimumScore) ||
          preferences.matterObservationMinimumScore < 1 ||
          preferences.matterObservationMinimumScore > 5)) ||
      (preferences.matterDefaultAgentId !== undefined &&
        !/^[a-zA-Z0-9_-]{1,128}$/.test(preferences.matterDefaultAgentId))
    )
      throw new Error('MATTER_PREFERENCES_INVALID');

    const $set: Record<string, number | string> = {};
    if (preferences.matterObservationMinimumScore !== undefined)
      $set['personalization.matterObservationMinimumScore'] =
        preferences.matterObservationMinimumScore;
    if (preferences.matterDefaultAgentId !== undefined)
      $set['personalization.matterDefaultAgentId'] = preferences.matterDefaultAgentId;

    const User = mongoose.models.User;
    const updated = await attemptUserMutation(userId, () =>
      User.findByIdAndUpdate(userId, { $set }, { new: true, runValidators: true }).lean<IUser>(),
    );
    if (updated) await invalidateAuthUserDocCache(userId, true);
    return updated;
  }

  async function updateUserAgentAppearance(
    userId: string,
    agentId: string,
    appearance: string,
  ): Promise<IUser | null> {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(agentId)) throw new Error('Invalid agent ID');
    const User = mongoose.models.User;
    if (agentId === '__clear_all__' && appearance === 'clear') {
      const updated = await attemptUserMutation(userId, () =>
        User.findByIdAndUpdate(
          userId,
          { $set: { agentAppearance: {} } },
          { new: true },
        ).lean<IUser>(),
      );
      if (updated) await invalidateAuthUserDocCache(userId, true);
      return updated;
    }
    // Bound untrusted per-user map growth while allowing existing choices to be updated.
    const updated = await attemptUserMutation(userId, () =>
      User.findOneAndUpdate(
        {
          _id: userId,
          $or: [
            { [`agentAppearance.${agentId}`]: { $exists: true } },
            {
              $expr: {
                $lt: [{ $size: { $objectToArray: { $ifNull: ['$agentAppearance', {}] } } }, 200],
              },
            },
          ],
        },
        { $set: { [`agentAppearance.${agentId}`]: appearance } },
        { new: true, runValidators: true },
      ).lean<IUser>(),
    );
    if (updated) await invalidateAuthUserDocCache(userId, true);
    return updated;
  }

  /**
   * Search for users by word prefix of name, email, or username (see `buildUserSearchFilter`)
   * @param searchPattern - The pattern to search for
   * @param limit - Maximum number of results to return
   * @param fieldsToSelect - The fields to include or exclude in the returned documents
   * @returns Array of matching user documents
   */
  const searchUsers = async function ({
    searchPattern,
    limit = 20,
    fieldsToSelect = null,
  }: {
    searchPattern: string;
    limit?: number;
    fieldsToSelect?: string | string[] | null;
  }): Promise<
    {
      _id: mongoose.Types.ObjectId;
      id: string;
      name?: string;
      username?: string;
      email: string;
      emailVerified: boolean;
      password?: string;
      avatar?: string;
      provider: string;
      role?: string;
      googleId?: string;
      facebookId?: string;
      openidId?: string;
      samlId?: string;
      ldapId?: string;
      githubId?: string;
      discordId?: string;
      appleId?: string;
      plugins?: string[];
      openidIssuer?: string;
      twoFactorEnabled?: boolean;
      totpSecret?: string;
      backupCodes?: Array<{
        codeHash: string;
        used: boolean;
        usedAt?: Date | null;
      }>;
      pendingTotpSecret?: string;
      pendingBackupCodes?: Array<{
        codeHash: string;
        used: boolean;
        usedAt?: Date | null;
      }>;
      twoFactorAcknowledgementNonceHash?: string | null;
      twoFactorFinalizationNonceHash?: string | null;
      refreshToken?: Array<{
        refreshToken: string;
      }>;
      expiresAt?: Date;
      termsAccepted?: boolean;
      personalization?: {
        memories?: boolean;
        statefulCodeEnvironment?: import('librechat-data-provider').StatefulCodeEnvironment;
      };
      favorites?: import('librechat-data-provider').TUserFavorite[];
      skillStates?: Record<string, boolean>;
      createdAt?: Date;
      updatedAt?: Date;
      idOnTheSource?: string;
      tenantId?: string;
      federatedTokens?: import('~/types').OIDCTokens;
      openidTokens?: import('~/types').OIDCTokens;
      $locals: Record<string, unknown>;
      $op: 'save' | 'validate' | 'remove' | null;
      $where: Record<string, unknown>;
      baseModelName?: string;
      collection: mongoose.Collection;
      db: mongoose.Connection;
      errors?: mongoose.Error.ValidationError;
      isNew: boolean;
      schema: mongoose.Schema;
    }[]
  > {
    if (!searchPattern || searchPattern.trim().length === 0) {
      return [];
    }

    const trimmedPattern = searchPattern.trim();
    const filter = buildUserSearchFilter(trimmedPattern);
    if (!filter) {
      return [];
    }
    const User = mongoose.models.User;

    const query = User.find(filter).limit(limit * 2); // Get more results to allow for relevance sorting

    if (fieldsToSelect) {
      query.select(fieldsToSelect);
    }

    const users = await query.lean<IUser[]>();

    const scoredUsers = users.map((user) => ({
      ...user,
      _searchScore: scoreSearchMatch([user.name, user.email, user.username], trimmedPattern),
    }));

    /** Top results sorted by relevance */
    return scoredUsers
      .sort((a, b) => b._searchScore - a._searchScore)
      .slice(0, limit)
      .map((user) => {
        const { _searchScore, ...userWithoutScore } = user;
        return userWithoutScore;
      });
  };

  /**
   * Updates the plugins for a user based on the action specified (install/uninstall).
   * @param userId - The user ID whose plugins are to be updated
   * @param plugins - The current plugins array
   * @param pluginKey - The key of the plugin to install or uninstall
   * @param action - The action to perform, 'install' or 'uninstall'
   * @returns The result of the update operation or null if action is invalid
   */
  async function updateUserPlugins(
    userId: string,
    plugins: string[] | undefined,
    pluginKey: string,
    action: 'install' | 'uninstall',
  ): Promise<IUser | null> {
    const userPlugins = plugins ?? [];
    if (action === 'install') {
      return updateUser(userId, { plugins: [...userPlugins, pluginKey] });
    }
    if (action === 'uninstall') {
      return updateUser(userId, {
        plugins: userPlugins.filter((plugin) => plugin !== pluginKey),
      });
    }
    return null;
  }

  return {
    findUser,
    findUsers,
    listVerifiedLeafTenantUsers,
    listTenantLeafDirectoryAccounts,
    findLeafNativeUserForTenant,
    findVerifiedLeafNativeUser,
    findOwnerContactUsers,
    countUsers,
    createUser,
    createUserIfAbsent,
    updateUser,
    awaitAuthUserDocEviction,
    consumeBackupCode,
    claimSamlIdentity,
    updateTwoFactorEnrollment,
    acceptTerms,
    resetTermsAcceptance,
    searchUsers,
    getUserById,
    generateToken,
    assertAccountErasureAllowed,
    beginAgentTriggerUserDeletion,
    recoverStaleAgentTriggerUserDeletion,
    cancelAgentTriggerUserDeletion,
    isAgentTriggerPrincipalActive,
    fenceSubagentAdmission,
    renewSubagentAdmission,
    releaseSubagentAdmission,
    isSubagentOwnerAdmissible,
    deleteUserById,
    updateUserPlugins,
    toggleUserMemories,
    updateUserStatefulCodeEnvironment,
    updateUserMatterPreferences,
    updateUserAgentAppearance,
  };
}

export type UserMethods = ReturnType<typeof createUserMethods>;
