import { Types } from 'mongoose';
import { PrincipalType, SystemRoles } from 'librechat-data-provider';
import { logger, isValidObjectIdString } from '@librechat/data-schemas';
import type {
  IUser,
  IConfig,
  AdminUserListItem,
  AdminUserSearchResult,
  UserDeleteResult,
} from '@librechat/data-schemas';
import type { FilterQuery } from 'mongoose';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { parsePagination } from './pagination';

const MAX_SEARCH_LENGTH = 200;

const USER_LIST_FIELDS = '_id name username email avatar role provider createdAt updatedAt';

export interface AdminUsersDeps {
  findUsers: (
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
    options?: { limit?: number; offset?: number; sort?: Record<string, 1 | -1> },
  ) => Promise<IUser[]>;
  countUsers: (filter?: FilterQuery<IUser>) => Promise<number>;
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
  /**
   * Thin data-layer delete — removes the User document only.
   * Full cascade of user-owned resources (conversations, messages, files, tokens, etc.)
   * is handled by `UserController.deleteUserController` in the self-delete flow.
   * This admin endpoint fences durable triggers around the user commit and currently
   * cascades Config and AclEntries.
   * A future iteration should consolidate the full cascade into a shared service function.
   */
  deleteUserById: (userId: string) => Promise<UserDeleteResult>;
  deleteConfig: (
    principalType: PrincipalType,
    principalId: string | Types.ObjectId,
  ) => Promise<IConfig | null>;
  deleteAclEntries: (filter: {
    principalType: PrincipalType;
    principalId: string | Types.ObjectId;
  }) => Promise<void>;
}

export function createAdminUsersHandlers(deps: AdminUsersDeps): {
  listUsers: (req: ServerRequest, res: Response) => Promise<Response>;
  searchUsers: (req: ServerRequest, res: Response) => Promise<Response>;
  deleteUser: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const {
    findUsers,
    countUsers,
    beginAgentTriggerUserDeletion,
    cancelAgentTriggerUserDeletion,
    drainAgentTriggerDeliveriesForUser,
    prepareAgentTriggerUserPurge,
    cancelAgentTriggerUserPurge,
    purgeAgentTriggerDeliveriesForUser,
    deleteUserById,
    deleteConfig,
    deleteAclEntries,
  } = deps;

  async function listUsersHandler(req: ServerRequest, res: Response) {
    try {
      const { limit, offset } = parsePagination(req.query);
      const [users, total] = await Promise.all([
        findUsers({}, USER_LIST_FIELDS, { limit, offset, sort: { createdAt: -1 } }),
        countUsers(),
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
        return res
          .status(400)
          .json({ error: `Query must not exceed ${MAX_SEARCH_LENGTH} characters` });
      }

      const searchLimit = Math.min(Math.max(1, parseInt(limitStr, 10) || 20), 50);
      const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`^${escaped}`, 'i');

      const users = await findUsers(
        { $or: [{ name: regex }, { email: regex }, { username: regex }] },
        '_id name email username avatar',
        { limit: searchLimit, sort: { name: 1 } },
      );

      const results: AdminUserSearchResult[] = users.map((u) => ({
        id: u._id?.toString() ?? '',
        name: u.name ?? '',
        email: u.email ?? '',
        username: u.username,
        avatarUrl: u.avatar,
      }));

      return res
        .status(200)
        .json({ users: results, total: results.length, capped: results.length >= searchLimit });
    } catch (error) {
      logger.error('[adminUsers] searchUsers error:', error);
      return res.status(500).json({ error: 'Failed to search users' });
    }
  }

  async function deleteUserHandler(req: ServerRequest, res: Response) {
    let targetUserId: string | undefined;
    let triggerDeletionFence: Date | undefined;
    let userDeleted = false;
    let userDocumentDeleteAttempted = false;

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

      const [targetUser] = await findUsers({ _id: id }, 'role tenantId', { limit: 1 });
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
      await prepareAgentTriggerUserPurge(id, triggerDeletionFence, targetUser.tenantId);
      await drainAgentTriggerDeliveriesForUser(id);

      const objectId = new Types.ObjectId(id);
      const cleanupResults = await Promise.allSettled([
        purgeAgentTriggerDeliveriesForUser(id),
        deleteConfig(PrincipalType.USER, id),
        deleteAclEntries({ principalType: PrincipalType.USER, principalId: objectId }),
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
        const fenceReleaseResults = await Promise.allSettled([
          cancelAgentTriggerUserPurge(id, triggerDeletionFence),
          cancelAgentTriggerUserDeletion(id, triggerDeletionFence),
        ]);
        const fenceReleaseFailed = fenceReleaseResults.some(
          (releaseResult) => releaseResult.status === 'rejected' || releaseResult.value !== true,
        );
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
          cleanup,
          reconciliation: {
            principalType: PrincipalType.USER,
            principalId: id,
            unresolvedOperations,
            deletionFence: fenceReleaseFailed ? 'uncertain' : 'released',
            retrySameEndpoint: !fenceReleaseFailed,
          },
        });
      }

      userDocumentDeleteAttempted = true;
      const result = await deleteUserById(id);

      if (result.deletedCount === 0) {
        await cancelAgentTriggerUserPurge(id, triggerDeletionFence);
        await cancelAgentTriggerUserDeletion(id, triggerDeletionFence);
        triggerDeletionFence = undefined;
        return res.status(404).json({ error: 'User not found' });
      }
      userDeleted = true;
      return res.status(200).json({ message: result.message || 'User deleted successfully' });
    } catch (error) {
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
      if (targetUserId != null && triggerDeletionFence != null && !userDeleted) {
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
    deleteUser: deleteUserHandler,
  };
}
