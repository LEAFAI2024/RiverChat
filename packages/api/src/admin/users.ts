import { z } from 'zod';
import { Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { PrincipalType, SystemRoles } from 'librechat-data-provider';
import {
  logger,
  isValidObjectIdString,
  buildUserSearchFilter,
  runAsSystem,
} from '@librechat/data-schemas';
import type {
  IUser,
  IConfig,
  AdminUserListItem,
  AdminUserSearchResult,
  UserDeleteResult,
  NativeDataScope,
} from '@librechat/data-schemas';
import type { TCheckpointerConfig } from 'librechat-data-provider';
import type { FilterQuery } from 'mongoose';
import type { Response } from 'express';
import type { UserGenerationControl } from '~/user/generations';
import type { UserErasureDeps } from '~/user/erasure';
import type { ServerRequest } from '~/types/http';
import type { RecordAuditEntry } from './audit';
import { stopUserGenerations } from '~/user/generations';
import { createAdminAuditEmitter } from './audit';
import { parsePagination } from './pagination';
import { UserDirectoryAccessDenied } from './userDirectoryAccess';
import { eraseUserData } from '~/user/erasure';

const MAX_SEARCH_LENGTH = 200;
const profileUpdateSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();

const ERASURE_PROFILE_KEYS = [
  'name',
  'username',
  'email',
  'provider',
  'googleId',
  'facebookId',
  'openidId',
  'samlId',
  'ldapId',
  'githubId',
  'discordId',
  'appleId',
  'emailVerified',
  'twoFactorEnabled',
  'termsAccepted',
  'termsAcceptedAt',
] as const;

const ERASURE_TARGET_FIELDS = ['role', 'tenantId', 'idOnTheSource', ...ERASURE_PROFILE_KEYS].join(
  ' ',
);

/** The target's plain profile fields, which storage header templates such as the user email read. */
export type ErasureTargetProfile = Partial<Pick<IUser, (typeof ERASURE_PROFILE_KEYS)[number]>>;

const USER_LIST_FIELDS = '_id name username email avatar role provider createdAt updatedAt';

/** The target account's identity, from which the caller builds storage and MCP cleanup. */
export interface AdminErasureTarget {
  id: string;
  role?: string;
  tenantId?: string;
  /** External identity key, so principal resolution reuses the loaded user instead of re-reading it. */
  idOnTheSource?: string | null;
  profile?: ErasureTargetProfile;
}

export interface AdminErasureContext {
  deps: UserErasureDeps;
  nativeDataScope: NativeDataScope;
  checkpointer?: TCheckpointerConfig;
}

export interface AdminUsersDeps {
  /** null is reserved for the fresh DB Owner; every other read uses exact trusted User IDs. */
  resolveReadableUserIds: (actorUserId: string) => Promise<readonly string[] | null>;
  listReadableUserProjects: (
    actorUserId: string,
    targetUserId: string,
  ) => Promise<readonly { groupId: string; name: string }[]>;
  onBrowserAccessDeleted?: (req: ServerRequest, actorIds: readonly string[]) => Promise<void>;
  findUsers: (
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
    options?: {
      limit?: number;
      offset?: number;
      sort?: Record<string, 1 | -1>;
    },
  ) => Promise<IUser[]>;
  countUsers: (filter?: FilterQuery<IUser>) => Promise<number>;
  updateUser: (userId: string, update: Partial<IUser>) => Promise<IUser | null>;
  beginAgentTriggerUserDeletion: (
    userId: string,
    startedAt: Date,
  ) => Promise<'acquired' | 'in_progress' | 'missing'>;
  cancelAgentTriggerUserDeletion: (userId: string, startedAt: Date) => Promise<boolean>;
  drainAgentTriggerDeliveriesForUser: (userId: string) => Promise<void>;
  prepareAgentTriggerUserPurge: (
    userId: string,
    fenceStartedAt: Date,
    tenantId?: string,
  ) => Promise<void>;
  cancelAgentTriggerUserPurge: (userId: string, fenceStartedAt: Date) => Promise<boolean>;
  purgeAgentTriggerDeliveriesForUser: (userId: string) => Promise<void>;
  revokeUserCodeEnvironmentWorkers?: (userId: string) => Promise<number>;
  /** Cancels and drains the account's subagent thread tasks. */
  cancelSubagentTasks?: (userId: string, tenantId?: string) => Promise<unknown>;
  /**
   * Reversibly suspends the account's schedules under a per-attempt token; false means the
   * executions could not be confirmed stopped. Restored if the deletion fails.
   */
  quiesceUserSchedules: (userId: string, token: string) => Promise<boolean>;
  restoreUserSchedulesFromDeletion: (userId: string, token: string) => Promise<unknown>;
  generationJobs: UserGenerationControl;
  /**
   * Resolves the dependencies of the shared `eraseUserData` cascade for the account being
   * deleted, the same set the self-service controller and the delete-user CLI pass. Storage
   * cleanup must run as the target user, not the calling admin.
   */
  resolveErasure: (target: AdminErasureTarget) => Promise<AdminErasureContext>;
  /** Thin data-layer delete: removes the User document after the erasure cascade has run. */
  deleteUserById: (userId: string) => Promise<UserDeleteResult>;
  deleteUserCodeEnvironments: (userId: string | Types.ObjectId) => Promise<number>;
  invalidateCodeEnvironmentConfigCache: (tenantId?: string) => Promise<void>;
  deleteConfig: (
    principalType: PrincipalType,
    principalId: string | Types.ObjectId,
  ) => Promise<IConfig | null>;
  deleteAclEntries: (filter: {
    principalType: PrincipalType;
    principalId: string | Types.ObjectId;
  }) => Promise<void>;
  /**
   * Credential IDs are globally unique, so passkeys left behind by a deleted user
   * keep authentication material and can collide with a later registration.
   */
  deletePasskeysByUser: (userId: string) => Promise<number>;
  recordAuditEntry?: RecordAuditEntry;
}

export function createAdminUsersHandlers(deps: AdminUsersDeps): {
  listUsers: (req: ServerRequest, res: Response) => Promise<Response>;
  searchUsers: (req: ServerRequest, res: Response) => Promise<Response>;
  getUser: (req: ServerRequest, res: Response) => Promise<Response>;
  getUserProjects: (req: ServerRequest, res: Response) => Promise<Response>;
  updateProfile: (req: ServerRequest, res: Response) => Promise<Response>;
  deleteUser: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const {
    findUsers,
    countUsers,
    updateUser,
    beginAgentTriggerUserDeletion,
    cancelAgentTriggerUserDeletion,
    drainAgentTriggerDeliveriesForUser,
    prepareAgentTriggerUserPurge,
    cancelAgentTriggerUserPurge,
    purgeAgentTriggerDeliveriesForUser,
    revokeUserCodeEnvironmentWorkers,
    deleteUserCodeEnvironments,
    deleteUserById,
    invalidateCodeEnvironmentConfigCache,
    deleteConfig,
    deleteAclEntries,
    deletePasskeysByUser,
    resolveErasure,
    cancelSubagentTasks,
    quiesceUserSchedules,
    restoreUserSchedulesFromDeletion,
    generationJobs,
  } = deps;
  const emitAudit = createAdminAuditEmitter({
    recordAuditEntry: deps.recordAuditEntry,
    failClosed: true,
    logPrefix: '[adminUsers]',
  });

  function serializeUser(user: IUser) {
    return {
      id: user._id?.toString() ?? '',
      name: user.name ?? '',
      email: user.email ?? '',
      role: user.role ?? SystemRoles.USER,
      username: user.username,
      avatarUrl: user.avatar,
    };
  }

  function actorId(req: ServerRequest): string {
    const id = req.user?.id;
    if (!id || !isValidObjectIdString(id)) throw new UserDirectoryAccessDenied();
    return id;
  }

  async function readFilter(req: ServerRequest): Promise<FilterQuery<IUser>> {
    const ids = await deps.resolveReadableUserIds(actorId(req));
    if (ids === null) return {};
    if (ids.some((id) => !isValidObjectIdString(id))) throw new Error('USER_DIRECTORY_ID_INVALID');
    return { _id: { $in: ids.map((id) => new Types.ObjectId(id)) } };
  }

  async function listUsersHandler(req: ServerRequest, res: Response) {
    try {
      const { limit, offset } = parsePagination(req.query);
      const scopeFilter = await readFilter(req);
      const [users, total] = await Promise.all([
        runAsSystem(
          async () =>
            await findUsers(scopeFilter, USER_LIST_FIELDS, {
              limit,
              offset,
              sort: { createdAt: -1 },
            }),
        ),
        runAsSystem(async () => await countUsers(scopeFilter)),
      ]);

      const mapped: AdminUserListItem[] = users.map((u) => ({
        id: u._id?.toString() ?? '',
        name: u.name ?? '',
        username: u.username ?? '',
        email: u.email ?? '',
        avatar: u.avatar ?? '',
        role: u.role ?? 'USER',
        provider: u.provider ?? 'local',
        createdAt: u.createdAt?.toISOString(),
        updatedAt: u.updatedAt?.toISOString(),
      }));

      return res.status(200).json({ users: mapped, total, limit, offset });
    } catch (error) {
      if (error instanceof UserDirectoryAccessDenied)
        return res.status(403).json({ code: error.code });
      logger.error('[adminUsers] listUsers error:', error);
      return res.status(500).json({ error: 'Failed to list users' });
    }
  }

  async function searchUsersHandler(req: ServerRequest, res: Response) {
    try {
      const rawQ = req.query.q;
      const rawLimit = req.query.limit;
      const query = typeof rawQ === 'string' ? rawQ : undefined;
      const limitStr = typeof rawLimit === 'string' ? rawLimit : '20';
      const trimmed = query?.trim() ?? '';

      if (!trimmed) {
        return res.status(400).json({ error: 'Query parameter "q" is required' });
      }

      if (trimmed.length < 2) {
        return res.status(400).json({ error: 'Query must be at least 2 characters' });
      }

      if (trimmed.length > MAX_SEARCH_LENGTH) {
        return res.status(400).json({
          error: `Query must not exceed ${MAX_SEARCH_LENGTH} characters`,
        });
      }

      const searchLimit = Math.min(Math.max(1, parseInt(limitStr, 10) || 20), 50);
      const filter = buildUserSearchFilter(trimmed, { legacyPrefix: true });
      const scopeFilter = await readFilter(req);
      const users = filter
        ? await runAsSystem(
            async () =>
              await findUsers(
                { ...filter, ...scopeFilter },
                '_id name email role username avatar',
                {
                  limit: searchLimit,
                  sort: { name: 1 },
                },
              ),
          )
        : [];

      const results: AdminUserSearchResult[] = users.map((u) => ({
        id: u._id?.toString() ?? '',
        name: u.name ?? '',
        email: u.email ?? '',
        role: u.role ?? SystemRoles.USER,
        username: u.username,
        avatarUrl: u.avatar,
      }));

      return res.status(200).json({
        users: results,
        total: results.length,
        capped: results.length >= searchLimit,
      });
    } catch (error) {
      if (error instanceof UserDirectoryAccessDenied)
        return res.status(403).json({ code: error.code });
      logger.error('[adminUsers] searchUsers error:', error);
      return res.status(500).json({ error: 'Failed to search users' });
    }
  }

  async function getUserHandler(req: ServerRequest, res: Response) {
    const { id } = req.params as { id?: string };
    if (!id || !isValidObjectIdString(id)) {
      return res.status(400).json({ error: 'Invalid user ID format' });
    }
    try {
      const scopeFilter = await readFilter(req);
      const [user] = await runAsSystem(
        async () =>
          await findUsers(
            { $and: [scopeFilter, { _id: id }] },
            '_id name email role username avatar',
            {
              limit: 1,
            },
          ),
      );
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.status(200).json({ user: serializeUser(user) });
    } catch (error) {
      if (error instanceof UserDirectoryAccessDenied)
        return res.status(403).json({ code: error.code });
      logger.error('[adminUsers] getUser error:', error);
      return res.status(500).json({ error: 'Failed to fetch user' });
    }
  }

  async function getUserProjectsHandler(req: ServerRequest, res: Response) {
    const { id } = req.params as { id?: string };
    if (!id || !isValidObjectIdString(id))
      return res.status(400).json({ error: 'Invalid user ID format' });
    try {
      const scopeFilter = await readFilter(req);
      const users = await runAsSystem(
        async () => await findUsers({ $and: [scopeFilter, { _id: id }] }, '_id', { limit: 1 }),
      );
      if (users.length !== 1) return res.status(404).json({ error: 'User not found' });
      return res
        .status(200)
        .json({ userId: id, projects: await deps.listReadableUserProjects(actorId(req), id) });
    } catch (error) {
      if (error instanceof UserDirectoryAccessDenied)
        return res.status(403).json({ code: error.code });
      logger.error('[adminUsers] project directory unavailable:', error);
      return res.status(503).json({ code: 'USER_PROJECT_DIRECTORY_UNAVAILABLE' });
    }
  }

  async function updateProfileHandler(req: ServerRequest, res: Response) {
    const { id } = req.params as { id?: string };
    if (!id || !isValidObjectIdString(id)) {
      return res.status(400).json({ error: 'Invalid user ID format' });
    }
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Only a non-empty account name can be updated' });
    }
    if (!deps.recordAuditEntry) {
      return res.status(503).json({ code: 'USER_AUDIT_UNAVAILABLE' });
    }
    try {
      const [existing] = await findUsers({ _id: id }, '_id name email role username avatar', {
        limit: 1,
      });
      if (!existing) return res.status(404).json({ error: 'User not found' });
      if ((existing.name ?? '') === parsed.data.name) {
        return res.status(200).json({ user: serializeUser(existing) });
      }
      const updated = await updateUser(id, { name: parsed.data.name });
      if (!updated) return res.status(404).json({ error: 'User not found' });
      const user = serializeUser(updated);
      try {
        await emitAudit(req, {
          action: 'user.profile_updated',
          target: { type: 'user', id, name: user.name || id },
          metadata: { changedFields: 'name' },
        });
      } catch (error) {
        logger.error('[adminUsers] profile update audit failed after commit:', error);
        return res.status(503).json({
          code: 'USER_PROFILE_UPDATE_AUDIT_FAILED_AFTER_COMMIT',
          committed: true,
          user,
        });
      }
      return res.status(200).json({ user });
    } catch (error) {
      logger.error('[adminUsers] updateProfile error:', error);
      return res.status(500).json({ error: 'Failed to update user profile' });
    }
  }

  async function deleteUserHandler(req: ServerRequest, res: Response) {
    let targetUserId: string | undefined;
    let triggerDeletionFence: Date | undefined;
    let scheduleSuspensionToken: string | undefined;
    let userDeleted = false;
    let userDocumentDeleteAttempted = false;
    let deletionAdmissionAcquired = false;

    try {
      const { id } = req.params as { id: string };
      targetUserId = id;

      if (!isValidObjectIdString(id)) {
        return res.status(400).json({ error: 'Invalid user ID format' });
      }

      const callerId = req.user?._id?.toString() ?? req.user?.id;
      if (callerId === id) {
        return res.status(403).json({ error: 'Cannot delete your own account' });
      }

      const [targetUser] = await findUsers({ _id: id }, ERASURE_TARGET_FIELDS, {
        limit: 1,
      });
      if (!targetUser) {
        return res.status(404).json({ error: 'User not found' });
      }
      if (targetUser.role === SystemRoles.ADMIN) {
        return res.status(403).json({
          code: 'ADMIN_USER_DELETE_BLOCKED',
          error:
            'ADMIN user deletion is disabled because this deployment cannot guarantee role safety',
        });
      }
      if ((targetUser.role ?? '').toUpperCase() !== SystemRoles.USER) {
        return res.status(403).json({ code: 'USER_DELETE_ROLE_UNSUPPORTED' });
      }
      if (!deps.recordAuditEntry) {
        return res.status(503).json({ code: 'USER_AUDIT_UNAVAILABLE' });
      }

      // Resolve target authority and storage before interrupting any running work.
      const {
        deps: erasureDeps,
        checkpointer,
        nativeDataScope,
      } = await resolveErasure({
        id,
        role: targetUser.role,
        tenantId: targetUser.tenantId,
        idOnTheSource: targetUser.idOnTheSource ?? null,
        profile: targetUser,
      });

      triggerDeletionFence = new Date();
      const fenceState = await beginAgentTriggerUserDeletion(id, triggerDeletionFence);
      if (fenceState === 'in_progress') {
        triggerDeletionFence = undefined;
        return res.status(409).json({ error: 'User deletion is already in progress' });
      }
      if (fenceState === 'missing') {
        triggerDeletionFence = undefined;
        return res.status(404).json({ error: 'User not found' });
      }
      deletionAdmissionAcquired = true;
      await prepareAgentTriggerUserPurge(id, triggerDeletionFence, targetUser.tenantId);
      await drainAgentTriggerDeliveriesForUser(id);

      await cancelSubagentTasks?.(id, targetUser.tenantId);
      scheduleSuspensionToken = randomUUID();
      if (!(await quiesceUserSchedules(id, scheduleSuspensionToken))) {
        throw new Error('Scheduled executions could not be confirmed stopped');
      }
      await stopUserGenerations(id, targetUser.tenantId, generationJobs);
      const objectId = new Types.ObjectId(id);
      const cleanupResults = await Promise.allSettled([
        purgeAgentTriggerDeliveriesForUser(id),
        deleteConfig(PrincipalType.USER, id),
        deleteAclEntries({
          principalType: PrincipalType.USER,
          principalId: objectId,
        }),
      ]);
      const cleanup = {
        triggerDeliveries: cleanupResults[0].status === 'fulfilled' ? 'completed' : 'uncertain',
        config: cleanupResults[1].status === 'fulfilled' ? 'completed' : 'uncertain',
        aclEntries: cleanupResults[2].status === 'fulfilled' ? 'completed' : 'uncertain',
      } as const;
      const unresolvedOperations: string[] = [];
      const cleanupOutcomes = [
        ['triggerDeliveries', cleanupResults[0]],
        ['config', cleanupResults[1]],
        ['aclEntries', cleanupResults[2]],
      ] as const;
      for (const [operation, result] of cleanupOutcomes) {
        if (result.status === 'rejected') {
          unresolvedOperations.push(operation);
          logger.error(
            `[adminUsers] cascade cleanup outcome is uncertain for user ${id} (${operation}):`,
            result.reason,
          );
        }
      }

      if (unresolvedOperations.length > 0) {
        let schedulesRestored = true;
        if (scheduleSuspensionToken != null) {
          try {
            await restoreUserSchedulesFromDeletion(id, scheduleSuspensionToken);
          } catch (restoreError) {
            schedulesRestored = false;
            unresolvedOperations.push('schedules');
            logger.error(
              `[adminUsers] failed to restore suspended schedules after cleanup failure for user ${id}:`,
              restoreError,
            );
          }
        }
        const fenceReleaseResults = schedulesRestored
          ? await Promise.allSettled([
              cancelAgentTriggerUserPurge(id, triggerDeletionFence),
              cancelAgentTriggerUserDeletion(id, triggerDeletionFence),
            ])
          : [];
        const fenceReleaseFailed =
          fenceReleaseResults.some(
            (releaseResult) => releaseResult.status === 'rejected' || releaseResult.value !== true,
          ) || !schedulesRestored;
        for (const [index, releaseResult] of fenceReleaseResults.entries()) {
          if (releaseResult.status === 'rejected' || releaseResult.value !== true) {
            logger.error(
              `[adminUsers] failed to release deletion fence after cleanup failure for user ${id} (${index})`,
              releaseResult.status === 'rejected'
                ? releaseResult.reason
                : 'Fence release not confirmed',
            );
          }
        }
        if (!fenceReleaseFailed) {
          triggerDeletionFence = undefined;
        }
        return res.status(500).json({
          code: 'USER_DELETION_CLEANUP_UNCERTAIN',
          error: 'The user remains, but some related cleanup could not be confirmed',
          user: { id, state: 'present' },
          cleanup: {
            ...cleanup,
            schedules: schedulesRestored ? 'restored' : 'uncertain',
          },
          reconciliation: {
            principalType: PrincipalType.USER,
            principalId: id,
            unresolvedOperations,
            deletionFence: fenceReleaseFailed ? 'retained_or_uncertain' : 'released',
            retrySameEndpoint: !fenceReleaseFailed,
          },
        });
      }

      // Delay account-data erasure until pre-delete cleanup succeeds. If the erasure itself
      // fails, earlier cascade steps may already have completed; the error response must remain
      // a failure so the operator can retry or reconcile the remaining account data.
      await eraseUserData(
        {
          userId: id,
          tenantId: targetUser.tenantId,
          nativeDataScope,
          checkpointer,
        },
        erasureDeps,
      );

      userDocumentDeleteAttempted = true;
      const result = await deleteUserById(id);

      if (result.deletedCount === 0) {
        await cancelAgentTriggerUserPurge(id, triggerDeletionFence);
        await cancelAgentTriggerUserDeletion(id, triggerDeletionFence);
        triggerDeletionFence = undefined;
        return res.status(404).json({ error: 'User not found' });
      }
      userDeleted = true;
      let deletionAuditFailed = false;
      try {
        await emitAudit(req, {
          action: 'user.deleted',
          target: { type: 'user', id, name: targetUser.name || id },
        });
      } catch (error) {
        deletionAuditFailed = true;
        logger.error('[adminUsers] deletion audit failed after commit:', error);
      }
      let codeEnvironmentCleanupSafe = true;
      const postDeleteUnresolvedOperations: string[] = [];
      try {
        await deps.onBrowserAccessDeleted?.(req, [id]);
      } catch {
        postDeleteUnresolvedOperations.push('browserViewerAccess');
        logger.error('[adminUsers] Browser Viewer access revocation delivery unconfirmed');
      }
      if (deletionAuditFailed) postDeleteUnresolvedOperations.push('audit');
      try {
        await revokeUserCodeEnvironmentWorkers?.(id);
      } catch (error) {
        codeEnvironmentCleanupSafe = false;
        postDeleteUnresolvedOperations.push('codeEnvironmentWorkers');
        logger.error('[adminUsers] failed to revoke code environment workers:', id, error);
      }
      if (targetUser?.role === SystemRoles.ADMIN) {
        const remaining = await countUsers({ role: SystemRoles.ADMIN });
        if (remaining === 0) {
          logger.error(
            `[adminUsers] CRITICAL: last admin deleted via race condition, user: ${id}. ` +
              'Manual DB intervention required to restore an ADMIN user.',
          );
        }
      }

      const postDeleteCleanupOperations = [
        ...(codeEnvironmentCleanupSafe
          ? [
              {
                name: 'codeEnvironments',
                operation: deleteUserCodeEnvironments(objectId),
              },
            ]
          : []),
        { name: 'passkeys', operation: deletePasskeysByUser(id) },
      ];
      const postDeleteCleanupResults = await Promise.allSettled(
        postDeleteCleanupOperations.map(({ operation }) => operation),
      );
      for (const [index, r] of postDeleteCleanupResults.entries()) {
        if (r.status === 'rejected') {
          postDeleteUnresolvedOperations.push(postDeleteCleanupOperations[index].name);
          logger.error('[adminUsers] cascade cleanup failed for user:', id, r.reason);
        }
      }
      try {
        await invalidateCodeEnvironmentConfigCache(targetUser?.tenantId);
      } catch (error) {
        postDeleteUnresolvedOperations.push('codeEnvironmentConfigCache');
        logger.error('[adminUsers] code environment cache invalidation failed:', id, error);
      }

      if (postDeleteUnresolvedOperations.length > 0) {
        let codeEnvironmentsState: 'completed' | 'uncertain' | 'not_attempted';
        if (!codeEnvironmentCleanupSafe) {
          codeEnvironmentsState = 'not_attempted';
        } else if (postDeleteUnresolvedOperations.includes('codeEnvironments')) {
          codeEnvironmentsState = 'uncertain';
        } else {
          codeEnvironmentsState = 'completed';
        }
        return res.status(503).json({
          code: 'USER_DELETION_POST_COMMIT_CLEANUP_UNCERTAIN',
          error: 'The user was deleted, but related cleanup could not be confirmed',
          user: { id, state: 'deleted' },
          cleanup: {
            browserViewerAccess: postDeleteUnresolvedOperations.includes('browserViewerAccess')
              ? 'uncertain'
              : 'completed',
            codeEnvironmentWorkers: codeEnvironmentCleanupSafe ? 'completed' : 'uncertain',
            codeEnvironments: codeEnvironmentsState,
            passkeys: postDeleteUnresolvedOperations.includes('passkeys')
              ? 'uncertain'
              : 'completed',
            codeEnvironmentConfigCache: postDeleteUnresolvedOperations.includes(
              'codeEnvironmentConfigCache',
            )
              ? 'uncertain'
              : 'invalidated',
          },
          reconciliation: {
            principalType: PrincipalType.USER,
            principalId: id,
            unresolvedOperations: postDeleteUnresolvedOperations,
            verifyPrincipalRemainsAbsentBeforeRetry: true,
          },
        });
      }

      return res.status(200).json({ message: result.message || 'User deleted successfully' });
    } catch (error) {
      if (
        (error as { code?: string })?.code === 'ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN' &&
        !deletionAdmissionAcquired
      ) {
        return res.status(409).json({
          code: 'ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN',
          error: 'Account erasure requires a verified retention and handover plan.',
        });
      }
      const mutationMayHaveCommitted =
        userDocumentDeleteAttempted &&
        ((error as { mutationMayHaveCommitted?: boolean })?.mutationMayHaveCommitted === true ||
          (error as { userDocumentMutationMayHaveCommitted?: boolean })
            ?.userDocumentMutationMayHaveCommitted === true ||
          (error as { userDocumentMutationCommitted?: boolean })?.userDocumentMutationCommitted ===
            true);
      if (mutationMayHaveCommitted) {
        // Do not release the durable deletion fence when Mongo may have committed.
        // The cache layer already attempted strict invalidation; retain the error for repair.
        userDeleted = true;
      }
      let scheduleRestorationFailed = false;
      /** Restore before releasing the fence, as the self-service flow does. */
      if (targetUserId != null && scheduleSuspensionToken != null && !userDeleted) {
        try {
          await restoreUserSchedulesFromDeletion(targetUserId, scheduleSuspensionToken);
        } catch (restoreError) {
          scheduleRestorationFailed = true;
          logger.error(
            `[adminUsers] failed to restore suspended schedules for user ${targetUserId} under token ${scheduleSuspensionToken}:`,
            restoreError,
          );
        }
      }
      if (
        targetUserId != null &&
        triggerDeletionFence != null &&
        !userDeleted &&
        !scheduleRestorationFailed
      ) {
        try {
          await cancelAgentTriggerUserPurge(targetUserId, triggerDeletionFence);
        } catch (purgeFenceError) {
          logger.error('[adminUsers] failed to disarm trigger purge recovery:', purgeFenceError);
        }
        try {
          await cancelAgentTriggerUserDeletion(targetUserId, triggerDeletionFence);
        } catch (fenceError) {
          logger.error('[adminUsers] failed to release trigger deletion fence:', fenceError);
        }
      }
      logger.error('[adminUsers] deleteUser error:', error);
      if (scheduleRestorationFailed) {
        return res.status(503).json({
          code: 'USER_SCHEDULE_RESTORE_UNCERTAIN',
          error: 'User remains, but scheduled executions could not be restored',
          user: { id: targetUserId, state: 'present' },
          cleanup: { schedules: 'uncertain' },
          reconciliation: {
            principalType: PrincipalType.USER,
            principalId: targetUserId,
            unresolvedOperations: ['schedules'],
            deletionFence: 'retained',
            retrySameEndpoint: false,
          },
        });
      }
      if ((error as { code?: string })?.code === 'ADMIN_USER_DELETE_BLOCKED') {
        return res.status(403).json({
          code: 'ADMIN_USER_DELETE_BLOCKED',
          error:
            'ADMIN user deletion is disabled because this deployment cannot guarantee role safety',
        });
      }
      if (mutationMayHaveCommitted) {
        return res.status(503).json({
          code: (error as { code?: string })?.code ?? 'USER_DELETE_STATE_UNCERTAIN',
          error: 'User deletion may have completed; sign-in state is being reconciled',
          user: { id: targetUserId, state: 'uncertain' },
          cleanup: {
            triggerDeliveries: 'completed',
            config: 'completed',
            aclEntries: 'completed',
          },
          reconciliation: {
            principalType: PrincipalType.USER,
            principalId: targetUserId,
            unresolvedOperations: ['userDeletion'],
            verifyPrincipalStateBeforeRetry: true,
          },
        });
      }
      if (userDeleted) {
        return res.status(500).json({
          code: 'USER_DELETION_POST_COMMIT_CLEANUP_UNCERTAIN',
          error: 'The user was deleted, but post-delete cleanup could not be confirmed',
          user: { id: targetUserId, state: 'deleted' },
          cleanup: {
            triggerDeliveries: 'uncertain',
            config: 'not_attempted',
            aclEntries: 'not_attempted',
          },
          reconciliation: {
            principalType: PrincipalType.USER,
            principalId: targetUserId,
            unresolvedOperations: ['triggerDeliveries'],
            verifyPrincipalRemainsAbsentBeforeRetry: true,
          },
        });
      }
      return res.status(500).json({ error: 'Failed to delete user' });
    }
  }

  return {
    listUsers: listUsersHandler,
    searchUsers: searchUsersHandler,
    getUser: getUserHandler,
    getUserProjects: getUserProjectsHandler,
    updateProfile: updateProfileHandler,
    deleteUser: deleteUserHandler,
  };
}
