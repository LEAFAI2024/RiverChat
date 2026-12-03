import { Types } from 'mongoose';
import { buildUserSearchFilter } from '@librechat/data-schemas';
import { PrincipalType, SystemRoles } from 'librechat-data-provider';
import type { IUser, UserDeleteResult } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { AdminUsersDeps } from './users';
import { createAdminUsersHandlers } from './users';
import { eraseUserData } from '~/user/erasure';

jest.mock('~/user/erasure', () => ({
  eraseUserData: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: {
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));

const validUserId = new Types.ObjectId().toString();

function mockUser(overrides: Partial<IUser> = {}): IUser {
  return {
    _id: new Types.ObjectId(),
    name: 'Test User',
    username: 'testuser',
    email: 'test@example.com',
    avatar: 'https://example.com/avatar.png',
    role: 'USER',
    provider: 'local',
    createdAt: new Date('2025-01-01'),
    updatedAt: new Date('2025-06-01'),
    ...overrides,
  } as IUser;
}

function createReqRes(
  overrides: {
    params?: Record<string, string>;
    query?: Record<string, string | string[]>;
    body?: unknown;
    user?: {
      _id?: Types.ObjectId;
      id?: string;
      role?: string;
      tenantId?: string;
    };
  } = {},
) {
  const req = {
    params: overrides.params ?? {},
    query: overrides.query ?? {},
    body: overrides.body ?? {},
    user: overrides.user ?? {
      _id: new Types.ObjectId(),
      id: new Types.ObjectId().toString(),
      role: 'admin',
    },
  } as unknown as ServerRequest;

  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, json } as unknown as Response;

  return { req, res, status, json };
}

function createDeps(overrides: Partial<AdminUsersDeps> = {}): AdminUsersDeps {
  return {
    resolveReadableUserIds: jest.fn().mockResolvedValue(null),
    listReadableUserProjects: jest.fn().mockResolvedValue([]),
    findUsers: jest.fn().mockResolvedValue([]),
    countUsers: jest.fn().mockResolvedValue(0),
    updateUser: jest.fn().mockResolvedValue(null),
    beginAgentTriggerUserDeletion: jest.fn().mockResolvedValue('acquired'),
    cancelAgentTriggerUserDeletion: jest.fn().mockResolvedValue(true),
    drainAgentTriggerDeliveriesForUser: jest.fn().mockResolvedValue(undefined),
    prepareAgentTriggerUserPurge: jest.fn().mockResolvedValue(undefined),
    cancelAgentTriggerUserPurge: jest.fn().mockResolvedValue(true),
    purgeAgentTriggerDeliveriesForUser: jest.fn().mockResolvedValue(undefined),
    revokeUserCodeEnvironmentWorkers: jest.fn().mockResolvedValue(0),
    deleteUserById: jest.fn().mockResolvedValue({
      deletedCount: 1,
      message: 'User was deleted successfully.',
    }),
    deleteUserCodeEnvironments: jest.fn().mockResolvedValue(0),
    invalidateCodeEnvironmentConfigCache: jest.fn().mockResolvedValue(undefined),
    deleteConfig: jest.fn().mockResolvedValue(null),
    deleteAclEntries: jest.fn().mockResolvedValue(undefined),
    deletePasskeysByUser: jest.fn().mockResolvedValue(0),
    recordAuditEntry: jest.fn().mockResolvedValue(undefined),
    resolveErasure: jest.fn().mockResolvedValue({ deps: {}, nativeDataScope: { kind: 'absent' } }),
    cancelSubagentTasks: jest.fn().mockResolvedValue(undefined),
    quiesceUserSchedules: jest.fn().mockResolvedValue(true),
    restoreUserSchedulesFromDeletion: jest.fn().mockResolvedValue(undefined),
    generationJobs: {
      getAccountCleanupJobIdsForUser: jest.fn().mockResolvedValue([]),
      getCleanupJob: jest.fn().mockResolvedValue(undefined),
      abortJob: jest.fn().mockResolvedValue(null),
    },
    ...overrides,
  };
}

function createDeleteUserDeps(overrides: Partial<AdminUsersDeps> = {}): AdminUsersDeps {
  return createDeps({
    findUsers: jest.fn().mockResolvedValue([
      mockUser({
        _id: new Types.ObjectId(validUserId),
        role: SystemRoles.USER,
      }),
    ]),
    ...overrides,
  });
}

describe('createAdminUsersHandlers', () => {
  beforeEach(() => {
    jest.mocked(eraseUserData).mockReset().mockResolvedValue(undefined);
  });

  describe('listUsers', () => {
    it('returns paginated users with total count', async () => {
      const users = [
        mockUser({ _id: new Types.ObjectId(validUserId) }),
        mockUser({ name: 'Other' }),
      ];
      const deps = createDeps({
        findUsers: jest.fn().mockResolvedValue(users),
        countUsers: jest.fn().mockResolvedValue(2),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listUsers(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const response = json.mock.calls[0][0];
      expect(response.users).toHaveLength(2);
      expect(response.total).toBe(2);
      expect(response).toHaveProperty('limit');
      expect(response).toHaveProperty('offset');
      expect(response.users[0]).toHaveProperty('id');
      expect(response.users[0]).toHaveProperty('name');
      expect(response.users[0]).toHaveProperty('email');
      expect(response.users[0]).toHaveProperty('role');
    });

    it('passes pagination params to findUsers and unfiltered count', async () => {
      const findUsers = jest.fn().mockResolvedValue([]);
      const countUsers = jest.fn().mockResolvedValue(0);
      const deps = createDeps({ findUsers, countUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({
        query: { limit: '10', offset: '20' },
      });

      await handlers.listUsers(req, res);

      expect(findUsers).toHaveBeenCalledWith({}, expect.any(String), {
        limit: 10,
        offset: 20,
        sort: { createdAt: -1 },
      });
      expect(countUsers).toHaveBeenCalledWith({});
    });

    it('returns empty list when no users', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listUsers(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0].users).toEqual([]);
      expect(json.mock.calls[0][0].total).toBe(0);
    });

    it('returns 500 when findUsers throws', async () => {
      const deps = createDeps({
        findUsers: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listUsers(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to list users' });
    });

    it('returns 500 when countUsers throws', async () => {
      const deps = createDeps({
        countUsers: jest.fn().mockRejectedValue(new Error('count failed')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listUsers(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to list users' });
    });
  });

  describe('searchUsers', () => {
    it('returns matching users with total and capped flag', async () => {
      const users = [mockUser({ role: undefined })];
      const deps = createDeps({
        findUsers: jest.fn().mockResolvedValue(users),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { q: 'test' } });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const response = json.mock.calls[0][0];
      expect(response.users).toHaveLength(1);
      expect(response.total).toBe(1);
      expect(response.capped).toBe(false);
      expect(response.users[0]).toHaveProperty('id');
      expect(response.users[0]).toHaveProperty('name');
      expect(response.users[0]).toHaveProperty('email');
      expect(response.users[0]).toHaveProperty('username');
      expect(response.users[0].role).toBe('USER');
    });

    it('sets capped to true when results hit the limit', async () => {
      const users = Array.from({ length: 20 }, () => mockUser());
      const deps = createDeps({
        findUsers: jest.fn().mockResolvedValue(users),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, json } = createReqRes({
        query: { q: 'test', limit: '20' },
      });

      await handlers.searchUsers(req, res);

      const response = json.mock.calls[0][0];
      expect(response.total).toBe(20);
      expect(response.capped).toBe(true);
    });

    it('searches the indexed word-prefix tokens of name, email, and username', async () => {
      const findUsers = jest.fn().mockResolvedValue([]);
      const deps = createDeps({ findUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({ query: { q: 'Test' } });

      await handlers.searchUsers(req, res);

      const filter = findUsers.mock.calls[0][0];
      expect(filter).toEqual(buildUserSearchFilter('Test', { legacyPrefix: true }));
      expect(filter.$or).toEqual(
        expect.arrayContaining([
          { nameTokens: /^test/ },
          { emailTokens: /^test/ },
          { usernameTokens: /^test/ },
        ]),
      );
    });

    it('projects username in the field selection', async () => {
      const findUsers = jest.fn().mockResolvedValue([]);
      const deps = createDeps({ findUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({ query: { q: 'test' } });

      await handlers.searchUsers(req, res);

      const projection = findUsers.mock.calls[0][1];
      expect(projection).toContain('username');
      expect(projection).toContain('role');
    });

    it('escapes regex special characters in query', async () => {
      const findUsers = jest.fn().mockResolvedValue([]);
      const deps = createDeps({ findUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({ query: { q: 'test.user+1' } });

      await handlers.searchUsers(req, res);

      const filter = findUsers.mock.calls[0][0];
      expect(filter.$and[0].$or).toContainEqual({
        emailTokens: /^test\.user\+1/,
      });
      /** Documents awaiting the backfill keep the old anchored prefix match. */
      expect(filter.$and[0].$or).toContainEqual({
        nameTokens: { $exists: false },
        name: /^test\.user\+1/i,
      });
    });

    it('returns no users without querying when the query has nothing to match', async () => {
      const findUsers = jest.fn();
      const deps = createDeps({ findUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        query: { q: '\u0301\u0301' },
      });

      await handlers.searchUsers(req, res);

      expect(findUsers).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ users: [], total: 0, capped: false });
    });

    it('returns 400 when query is missing', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: {} });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'Query parameter "q" is required',
      });
    });

    it('returns 400 when query is empty string', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { q: '' } });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'Query parameter "q" is required',
      });
    });

    it('returns 400 when query is whitespace-only', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { q: '   ' } });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'Query parameter "q" is required',
      });
    });

    it('returns 400 when query is too short', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { q: 'a' } });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'Query must be at least 2 characters',
      });
    });

    it('returns 400 when query exceeds max length', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        query: { q: 'a'.repeat(201) },
      });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining('200') }),
      );
    });

    it('treats array query param as missing', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        query: { q: ['foo', 'bar'] },
      });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'Query parameter "q" is required',
      });
    });

    it('passes limit to findUsers', async () => {
      const findUsers = jest.fn().mockResolvedValue([mockUser()]);
      const deps = createDeps({ findUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({ query: { q: 'User', limit: '3' } });

      await handlers.searchUsers(req, res);

      expect(findUsers).toHaveBeenCalledWith(expect.any(Object), expect.any(String), {
        limit: 3,
        sort: { name: 1 },
      });
    });

    it('caps limit at 50', async () => {
      const findUsers = jest.fn().mockResolvedValue([]);
      const deps = createDeps({ findUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({ query: { q: 'User', limit: '100' } });

      await handlers.searchUsers(req, res);

      expect(findUsers).toHaveBeenCalledWith(expect.any(Object), expect.any(String), {
        limit: 50,
        sort: { name: 1 },
      });
    });

    it('returns 500 on error', async () => {
      const deps = createDeps({
        findUsers: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { q: 'test' } });

      await handlers.searchUsers(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to search users' });
    });
  });

  describe('getUser and updateProfile', () => {
    it('loads a user by exact account ID without a name search', async () => {
      const user = mockUser({ _id: new Types.ObjectId(validUserId) });
      const findUsers = jest.fn().mockResolvedValue([user]);
      const deps = createDeps({ findUsers });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.getUser(req, res);

      expect(findUsers).toHaveBeenCalledWith(
        { $and: [{}, { _id: validUserId }] },
        '_id name email role username avatar',
        { limit: 1 },
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        user: {
          id: validUserId,
          name: 'Test User',
          email: 'test@example.com',
          role: 'USER',
          username: 'testuser',
          avatarUrl: 'https://example.com/avatar.png',
        },
      });
    });

    it('updates only the account name and records the changed field', async () => {
      const existing = mockUser({
        _id: new Types.ObjectId(validUserId),
        name: 'Old Name',
      });
      const updated = mockUser({
        _id: new Types.ObjectId(validUserId),
        name: 'New Name',
      });
      const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
      const updateUser = jest.fn().mockResolvedValue(updated);
      const deps = createDeps({
        findUsers: jest.fn().mockResolvedValue([existing]),
        updateUser,
        recordAuditEntry,
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
        body: { name: ' New Name ' },
      });

      await handlers.updateProfile(req, res);

      expect(updateUser).toHaveBeenCalledWith(validUserId, {
        name: 'New Name',
      });
      expect(recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'user.profile_updated',
          target: { type: 'user', id: validUserId, name: 'New Name' },
          metadata: { changedFields: 'name' },
        }),
        { failClosed: true },
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0].user).toMatchObject({
        id: validUserId,
        name: 'New Name',
      });
    });

    it('rejects email, role, and identity changes instead of forwarding them to storage', async () => {
      const updateUser = jest.fn();
      const handlers = createAdminUsersHandlers(createDeps({ updateUser }));
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
        body: {
          name: 'New Name',
          email: 'attacker@example.com',
          role: 'ADMIN',
        },
      });

      await handlers.updateProfile(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'Only a non-empty account name can be updated',
      });
      expect(updateUser).not.toHaveBeenCalled();
    });

    it('requires an audit writer before modifying the account', async () => {
      const updateUser = jest.fn();
      const handlers = createAdminUsersHandlers(
        createDeps({ updateUser, recordAuditEntry: undefined }),
      );
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
        body: { name: 'New Name' },
      });
      await handlers.updateProfile(req, res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith({ code: 'USER_AUDIT_UNAVAILABLE' });
      expect(updateUser).not.toHaveBeenCalled();
    });
  });

  describe('deleteUser', () => {
    it('returns retention conflict before draining, purging or deleting any account data', async () => {
      const deps = createDeleteUserDeps({
        beginAgentTriggerUserDeletion: jest.fn().mockRejectedValue(
          Object.assign(new Error('retention required'), {
            code: 'ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN',
          }),
        ),
      });
      const { req, res, status, json } = createReqRes({ params: { id: validUserId } });
      await createAdminUsersHandlers(deps).deleteUser(req, res);
      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN' }),
      );
      expect(deps.prepareAgentTriggerUserPurge).not.toHaveBeenCalled();
      expect(deps.drainAgentTriggerDeliveriesForUser).not.toHaveBeenCalled();
      expect(deps.quiesceUserSchedules).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('deletes user and returns 200', async () => {
      const result: UserDeleteResult = {
        deletedCount: 1,
        message: 'User was deleted successfully.',
      };
      const deps = createDeleteUserDeps({
        deleteUserById: jest.fn().mockResolvedValue(result),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        message: 'User was deleted successfully.',
      });
      expect(deps.recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'user.deleted',
          target: expect.objectContaining({ type: 'user', id: validUserId }),
        }),
        { failClosed: true },
      );
      expect(deps.beginAgentTriggerUserDeletion).toHaveBeenCalledWith(
        validUserId,
        expect.any(Date),
      );
      expect(deps.drainAgentTriggerDeliveriesForUser).toHaveBeenCalledWith(validUserId);
      expect(deps.prepareAgentTriggerUserPurge).toHaveBeenCalledWith(
        validUserId,
        expect.any(Date),
        undefined,
      );
      expect(deps.purgeAgentTriggerDeliveriesForUser).toHaveBeenCalledWith(validUserId);
      expect(deps.cancelAgentTriggerUserPurge).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
    });

    it('returns fallback message when result.message is empty', async () => {
      const result: UserDeleteResult = { deletedCount: 1, message: '' };
      const deps = createDeleteUserDeps({
        deleteUserById: jest.fn().mockResolvedValue(result),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        message: 'User deleted successfully',
      });
    });

    it('returns 403 when deleting own account', async () => {
      const userId = new Types.ObjectId();
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: userId.toString() },
        user: { _id: userId, role: 'admin' },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({
        error: 'Cannot delete your own account',
      });
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('requires an audit writer before starting account deletion', async () => {
      const deps = createDeleteUserDeps({ recordAuditEntry: undefined });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith({ code: 'USER_AUDIT_UNAVAILABLE' });
      expect(deps.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('reports audit failure as post-commit cleanup uncertainty after account deletion', async () => {
      const recordAuditEntry = jest.fn().mockRejectedValue(new Error('audit unavailable'));
      const deps = createDeleteUserDeps({ recordAuditEntry });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(deps.deleteUserById).toHaveBeenCalledWith(validUserId);
      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'USER_DELETION_POST_COMMIT_CLEANUP_UNCERTAIN',
          user: { id: validUserId, state: 'deleted' },
          reconciliation: expect.objectContaining({
            unresolvedOperations: ['audit'],
          }),
        }),
      );
    });

    it('returns forbidden before cleanup when the target is ADMIN', async () => {
      const targetId = new Types.ObjectId().toString();
      const deps = createDeleteUserDeps({
        findUsers: jest.fn().mockResolvedValue([mockUser({ role: SystemRoles.ADMIN })]),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: targetId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({
        code: 'ADMIN_USER_DELETE_BLOCKED',
        error:
          'ADMIN user deletion is disabled because this deployment cannot guarantee role safety',
      });
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(deps.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.prepareAgentTriggerUserPurge).not.toHaveBeenCalled();
      expect(deps.drainAgentTriggerDeliveriesForUser).not.toHaveBeenCalled();
    });

    it('never allows deleting an ADMIN based on a non-atomic count', async () => {
      const targetId = new Types.ObjectId().toString();
      const deps = createDeleteUserDeps({
        findUsers: jest.fn().mockResolvedValue([mockUser({ role: SystemRoles.ADMIN })]),
        countUsers: jest.fn().mockResolvedValue(3),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: targetId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'ADMIN_USER_DELETE_BLOCKED' }),
      );
      expect(deps.countUsers).not.toHaveBeenCalled();
      expect(deps.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('does not check admin count when target is a regular user', async () => {
      const targetId = new Types.ObjectId().toString();
      const deps = createDeleteUserDeps({
        findUsers: jest.fn().mockResolvedValue([mockUser({ role: 'USER' })]),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({ params: { id: targetId } });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.countUsers).not.toHaveBeenCalled();
    });

    it('cascades cleanup of Config, code environments, and AclEntries', async () => {
      const result: UserDeleteResult = {
        deletedCount: 1,
        message: 'User was deleted successfully.',
      };
      const deps = createDeleteUserDeps({
        deleteUserById: jest.fn().mockResolvedValue(result),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.deleteConfig).toHaveBeenCalledWith(PrincipalType.USER, validUserId);
      expect(deps.deleteUserCodeEnvironments).toHaveBeenCalledWith(expect.any(Types.ObjectId));
      expect(deps.invalidateCodeEnvironmentConfigCache).toHaveBeenCalledWith(undefined);
      expect(deps.deleteAclEntries).toHaveBeenCalledWith({
        principalType: PrincipalType.USER,
        principalId: expect.any(Types.ObjectId),
      });
      expect(deps.deletePasskeysByUser).toHaveBeenCalledWith(validUserId);
    });

    it('runs the shared erasure cascade for the target before removing the user', async () => {
      const checkpointer = { ttl: 60 };
      const erasureDeps = { marker: true };
      const deps = createDeleteUserDeps({
        findUsers: jest.fn().mockResolvedValue([mockUser({ role: 'USER', tenantId: 'tenant-1' })]),
        resolveErasure: jest.fn().mockResolvedValue({
          deps: erasureDeps,
          checkpointer,
          nativeDataScope: { kind: 'tenant', tenantId: 'tenant-1' },
        }),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.resolveErasure).toHaveBeenCalledWith(
        expect.objectContaining({
          id: validUserId,
          role: 'USER',
          tenantId: 'tenant-1',
          idOnTheSource: null,
          profile: expect.objectContaining({ role: 'USER' }),
        }),
      );
      expect(eraseUserData).toHaveBeenCalledWith(
        {
          userId: validUserId,
          tenantId: 'tenant-1',
          nativeDataScope: { kind: 'tenant', tenantId: 'tenant-1' },
          checkpointer,
        },
        erasureDeps,
      );
      expect(
        jest.mocked(deps.purgeAgentTriggerDeliveriesForUser).mock.invocationCallOrder[0],
      ).toBeLessThan(jest.mocked(eraseUserData).mock.invocationCallOrder[0]);
      expect(jest.mocked(deps.deleteConfig).mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(eraseUserData).mock.invocationCallOrder[0],
      );
      expect(jest.mocked(deps.deleteAclEntries).mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(eraseUserData).mock.invocationCallOrder[0],
      );
      expect(jest.mocked(eraseUserData).mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(deps.deleteUserById).mock.invocationCallOrder[0],
      );
    });

    it('keeps the user, and releases the fence, when the erasure cascade fails', async () => {
      jest.mocked(eraseUserData).mockRejectedValueOnce(new Error('storage down'));
      const deps = createDeleteUserDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to delete user' });
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserPurge).toHaveBeenCalled();
    });

    it('does not remove user-linked access when erasure dependencies cannot be resolved', async () => {
      const deps = createDeleteUserDeps({
        resolveErasure: jest.fn().mockRejectedValue(new Error('storage configuration unavailable')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(deps.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.drainAgentTriggerDeliveriesForUser).not.toHaveBeenCalled();
      expect(deps.cancelSubagentTasks).not.toHaveBeenCalled();
      expect(deps.quiesceUserSchedules).not.toHaveBeenCalled();
      expect(deps.generationJobs.getAccountCleanupJobIdsForUser).not.toHaveBeenCalled();
      expect(eraseUserData).not.toHaveBeenCalled();
      expect(deps.purgeAgentTriggerDeliveriesForUser).not.toHaveBeenCalled();
      expect(deps.deleteConfig).not.toHaveBeenCalled();
      expect(deps.deleteAclEntries).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('suspends schedules before erasing and restores them when the deletion fails', async () => {
      jest.mocked(eraseUserData).mockRejectedValueOnce(new Error('storage down'));
      const deps = createDeleteUserDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      const token = jest.mocked(deps.quiesceUserSchedules).mock.calls[0][1];
      expect(status).toHaveBeenCalledWith(500);
      expect(deps.restoreUserSchedulesFromDeletion).toHaveBeenCalledWith(validUserId, token);
      expect(
        jest.mocked(deps.restoreUserSchedulesFromDeletion).mock.invocationCallOrder[0],
      ).toBeLessThan(jest.mocked(deps.cancelAgentTriggerUserDeletion).mock.invocationCallOrder[0]);
    });

    it('takes the trigger deletion fence before listing generations to stop', async () => {
      const deps = createDeleteUserDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({ params: { id: validUserId } });

      await handlers.deleteUser(req, res);

      expect(
        jest.mocked(deps.beginAgentTriggerUserDeletion).mock.invocationCallOrder[0],
      ).toBeLessThan(
        jest.mocked(deps.generationJobs.getAccountCleanupJobIdsForUser).mock.invocationCallOrder[0],
      );
    });

    it('does not erase when schedules cannot be confirmed stopped', async () => {
      const deps = createDeleteUserDeps({
        quiesceUserSchedules: jest.fn().mockResolvedValue(false),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(eraseUserData).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('aborts the cleanup jobs of the target and refuses to erase when a stop is unconfirmed', async () => {
      const abortJob = jest.fn().mockResolvedValue(null);
      const deps = createDeleteUserDeps({
        generationJobs: {
          getAccountCleanupJobIdsForUser: jest.fn().mockResolvedValue(['s1', 's2']),
          getCleanupJob: jest.fn(async (id: string) => ({
            createdAt: 5,
            metadata: { userId: id === 's1' ? validUserId : 'someone-else' },
          })),
          abortJob,
        } as unknown as AdminUsersDeps['generationJobs'],
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(abortJob).toHaveBeenCalledTimes(1);
      expect(abortJob).toHaveBeenCalledWith('s1', {
        expectedCreatedAt: 5,
        awaitProviderDrain: true,
      });
      expect(status).toHaveBeenCalledWith(500);
      expect(eraseUserData).not.toHaveBeenCalled();
    });

    it('keeps the user present and permits retry when config cleanup rejects', async () => {
      const result: UserDeleteResult = {
        deletedCount: 1,
        message: 'User was deleted successfully.',
      };
      const deps = createDeleteUserDeps({
        deleteUserById: jest.fn().mockResolvedValue(result),
        deleteConfig: jest.fn().mockRejectedValue(new Error('cleanup failed')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'USER_DELETION_CLEANUP_UNCERTAIN',
        error: 'The user remains, but some related cleanup could not be confirmed',
        user: { id: validUserId, state: 'present' },
        cleanup: {
          triggerDeliveries: 'completed',
          config: 'uncertain',
          aclEntries: 'completed',
          schedules: 'restored',
        },
        reconciliation: {
          principalType: PrincipalType.USER,
          principalId: validUserId,
          unresolvedOperations: ['config'],
          deletionFence: 'released',
          retrySameEndpoint: true,
        },
      });
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(eraseUserData).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).toHaveBeenCalledWith(
        validUserId,
        expect.any(Date),
      );
      expect(deps.cancelAgentTriggerUserPurge).toHaveBeenCalledWith(validUserId, expect.any(Date));
    });

    it('retains the deletion fence when schedules cannot be restored after cleanup failure', async () => {
      const deps = createDeleteUserDeps({
        deleteConfig: jest.fn().mockRejectedValue(new Error('cleanup failed')),
        restoreUserSchedulesFromDeletion: jest
          .fn()
          .mockRejectedValue(new Error('schedule restore failed')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'USER_DELETION_CLEANUP_UNCERTAIN',
        error: 'The user remains, but some related cleanup could not be confirmed',
        user: { id: validUserId, state: 'present' },
        cleanup: {
          triggerDeliveries: 'completed',
          config: 'uncertain',
          aclEntries: 'completed',
          schedules: 'uncertain',
        },
        reconciliation: {
          principalType: PrincipalType.USER,
          principalId: validUserId,
          unresolvedOperations: ['config', 'schedules'],
          deletionFence: 'retained_or_uncertain',
          retrySameEndpoint: false,
        },
      });
      expect(deps.restoreUserSchedulesFromDeletion).toHaveBeenCalledWith(
        validUserId,
        expect.any(String),
      );
      expect(deps.cancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserPurge).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('returns an uncertain cleanup failure when ACL cleanup rejects', async () => {
      const deps = createDeleteUserDeps({
        deleteAclEntries: jest.fn().mockRejectedValue(new Error('ACL cleanup failed')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'USER_DELETION_CLEANUP_UNCERTAIN',
        error: 'The user remains, but some related cleanup could not be confirmed',
        user: { id: validUserId, state: 'present' },
        cleanup: {
          triggerDeliveries: 'completed',
          config: 'completed',
          aclEntries: 'uncertain',
          schedules: 'restored',
        },
        reconciliation: {
          principalType: PrincipalType.USER,
          principalId: validUserId,
          unresolvedOperations: ['aclEntries'],
          deletionFence: 'released',
          retrySameEndpoint: true,
        },
      });
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(eraseUserData).not.toHaveBeenCalled();
    });

    it('retries idempotent cleanup through the same endpoint before deleting the user', async () => {
      const deleteConfig = jest
        .fn()
        .mockRejectedValueOnce(new Error('temporary cleanup failure'))
        .mockResolvedValue(null);
      const deps = createDeleteUserDeps({ deleteConfig });
      const handlers = createAdminUsersHandlers(deps);
      const first = createReqRes({ params: { id: validUserId } });
      const second = createReqRes({ params: { id: validUserId } });

      await handlers.deleteUser(first.req, first.res);
      expect(first.status).toHaveBeenCalledWith(500);
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(eraseUserData).not.toHaveBeenCalled();

      await handlers.deleteUser(second.req, second.res);
      expect(second.status).toHaveBeenCalledWith(200);
      expect(deleteConfig).toHaveBeenCalledTimes(2);
      expect(deps.deleteAclEntries).toHaveBeenCalledTimes(2);
      expect(deps.purgeAgentTriggerDeliveriesForUser).toHaveBeenCalledTimes(2);
      expect(eraseUserData).toHaveBeenCalledTimes(1);
      expect(deps.deleteUserById).toHaveBeenCalledTimes(1);
    });

    it('preserves code environment records when revocation marking fails', async () => {
      const deps = createDeleteUserDeps({
        revokeUserCodeEnvironmentWorkers: jest.fn().mockRejectedValue(new Error('mongo down')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(deps.deleteUserById).toHaveBeenCalledWith(validUserId);
      expect(deps.deleteUserCodeEnvironments).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'USER_DELETION_POST_COMMIT_CLEANUP_UNCERTAIN',
          user: { id: validUserId, state: 'deleted' },
          cleanup: expect.objectContaining({
            codeEnvironmentWorkers: 'uncertain',
            codeEnvironments: 'not_attempted',
          }),
          reconciliation: expect.objectContaining({
            unresolvedOperations: ['codeEnvironmentWorkers'],
          }),
        }),
      );
    });

    it('returns an explicit incomplete result when any post-delete cleanup fails', async () => {
      const deps = createDeleteUserDeps({
        deleteUserCodeEnvironments: jest
          .fn()
          .mockRejectedValue(new Error('environment cleanup failed')),
        deletePasskeysByUser: jest.fn().mockRejectedValue(new Error('passkey cleanup failed')),
        invalidateCodeEnvironmentConfigCache: jest
          .fn()
          .mockRejectedValue(new Error('cache invalidation failed')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith({
        code: 'USER_DELETION_POST_COMMIT_CLEANUP_UNCERTAIN',
        error: 'The user was deleted, but related cleanup could not be confirmed',
        user: { id: validUserId, state: 'deleted' },
        cleanup: {
          codeEnvironmentWorkers: 'completed',
          codeEnvironments: 'uncertain',
          passkeys: 'uncertain',
          codeEnvironmentConfigCache: 'uncertain',
          browserViewerAccess: 'completed',
        },
        reconciliation: {
          principalType: PrincipalType.USER,
          principalId: validUserId,
          unresolvedOperations: ['codeEnvironments', 'passkeys', 'codeEnvironmentConfigCache'],
          verifyPrincipalRemainsAbsentBeforeRetry: true,
        },
      });
    });

    it('does not cascade when user is not found', async () => {
      const result: UserDeleteResult = { deletedCount: 0, message: '' };
      const deps = createDeleteUserDeps({
        findUsers: jest.fn().mockResolvedValue([]),
        deleteUserById: jest.fn().mockResolvedValue(result),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(deps.deleteConfig).not.toHaveBeenCalled();
      expect(deps.deleteUserCodeEnvironments).not.toHaveBeenCalled();
      expect(deps.deleteAclEntries).not.toHaveBeenCalled();
      expect(deps.purgeAgentTriggerDeliveriesForUser).not.toHaveBeenCalled();
      expect(deps.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserPurge).not.toHaveBeenCalled();
    });

    it('returns 400 for invalid ObjectId', async () => {
      const deps = createDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: 'not-valid' },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'Invalid user ID format' });
    });

    it('returns 404 when user not found', async () => {
      const result: UserDeleteResult = { deletedCount: 0, message: '' };
      const deps = createDeleteUserDeps({
        findUsers: jest.fn().mockResolvedValue([]),
        deleteUserById: jest.fn().mockResolvedValue(result),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'User not found' });
      expect(deps.deleteConfig).not.toHaveBeenCalled();
      expect(deps.deleteAclEntries).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
    });

    it('returns 500 on error', async () => {
      const deps = createDeleteUserDeps({
        deleteUserById: jest.fn().mockRejectedValue(new Error('db crash')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to delete user' });
      expect(deps.cancelAgentTriggerUserDeletion).toHaveBeenCalledWith(
        validUserId,
        expect.any(Date),
      );
      expect(deps.cancelAgentTriggerUserPurge).toHaveBeenCalledWith(validUserId, expect.any(Date));
      expect(deps.purgeAgentTriggerDeliveriesForUser).toHaveBeenCalledWith(validUserId);
    });

    it('keeps the deletion fence when the user delete may have committed', async () => {
      const uncertainError = Object.assign(new Error('cache invalidation failed'), {
        code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
        userDocumentMutationCommitted: true,
        userDocumentMutationMayHaveCommitted: true,
      });
      const deps = createDeleteUserDeps({
        deleteUserById: jest.fn().mockRejectedValue(uncertainError),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith({
        code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
        error: 'User deletion may have completed; sign-in state is being reconciled',
        user: { id: validUserId, state: 'uncertain' },
        cleanup: {
          triggerDeliveries: 'completed',
          config: 'completed',
          aclEntries: 'completed',
        },
        reconciliation: {
          principalType: PrincipalType.USER,
          principalId: validUserId,
          unresolvedOperations: ['userDeletion'],
          verifyPrincipalStateBeforeRetry: true,
        },
      });
      expect(deps.cancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserPurge).not.toHaveBeenCalled();
      expect(deps.purgeAgentTriggerDeliveriesForUser).toHaveBeenCalledWith(validUserId);
    });

    it('does not delete while another deletion owns the trigger fence', async () => {
      const deps = createDeleteUserDeps({
        beginAgentTriggerUserDeletion: jest.fn().mockResolvedValue('in_progress'),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        error: 'User deletion is already in progress',
      });
      expect(deps.drainAgentTriggerDeliveriesForUser).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
    });

    it('returns not found without draining when the trigger fence principal is missing', async () => {
      const deps = createDeleteUserDeps({
        beginAgentTriggerUserDeletion: jest.fn().mockResolvedValue('missing'),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'User not found' });
      expect(deps.drainAgentTriggerDeliveriesForUser).not.toHaveBeenCalled();
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
    });

    it('completes trigger and related-data cleanup before deleting the user', async () => {
      const deps = createDeleteUserDeps();
      const handlers = createAdminUsersHandlers(deps);
      const { req, res } = createReqRes({ params: { id: validUserId } });

      await handlers.deleteUser(req, res);

      const beginOrder = (deps.beginAgentTriggerUserDeletion as jest.Mock).mock
        .invocationCallOrder[0];
      const prepareOrder = (deps.prepareAgentTriggerUserPurge as jest.Mock).mock
        .invocationCallOrder[0];
      const drainOrder = (deps.drainAgentTriggerDeliveriesForUser as jest.Mock).mock
        .invocationCallOrder[0];
      const deleteOrder = (deps.deleteUserById as jest.Mock).mock.invocationCallOrder[0];
      const revokeCodeOrder = (deps.revokeUserCodeEnvironmentWorkers as jest.Mock).mock
        .invocationCallOrder[0];
      const deleteCodeOrder = (deps.deleteUserCodeEnvironments as jest.Mock).mock
        .invocationCallOrder[0];
      const purgeOrder = (deps.purgeAgentTriggerDeliveriesForUser as jest.Mock).mock
        .invocationCallOrder[0];
      const configOrder = (deps.deleteConfig as jest.Mock).mock.invocationCallOrder[0];
      const aclOrder = (deps.deleteAclEntries as jest.Mock).mock.invocationCallOrder[0];
      expect(beginOrder).toBeLessThan(drainOrder);
      expect(beginOrder).toBeLessThan(prepareOrder);
      expect(prepareOrder).toBeLessThan(drainOrder);
      expect(drainOrder).toBeLessThan(deleteOrder);
      expect(purgeOrder).toBeLessThan(deleteOrder);
      expect(configOrder).toBeLessThan(deleteOrder);
      expect(aclOrder).toBeLessThan(deleteOrder);
      expect(deleteOrder).toBeLessThan(revokeCodeOrder);
      expect(revokeCodeOrder).toBeLessThan(deleteCodeOrder);
    });

    it('keeps the user present and releases the deletion fence when trigger cleanup fails', async () => {
      const deps = createDeleteUserDeps({
        purgeAgentTriggerDeliveriesForUser: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminUsersHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { id: validUserId },
      });

      await handlers.deleteUser(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'USER_DELETION_CLEANUP_UNCERTAIN',
        error: 'The user remains, but some related cleanup could not be confirmed',
        user: { id: validUserId, state: 'present' },
        cleanup: {
          triggerDeliveries: 'uncertain',
          config: 'completed',
          aclEntries: 'completed',
          schedules: 'restored',
        },
        reconciliation: {
          principalType: PrincipalType.USER,
          principalId: validUserId,
          unresolvedOperations: ['triggerDeliveries'],
          deletionFence: 'released',
          retrySameEndpoint: true,
        },
      });
      expect(deps.deleteUserById).not.toHaveBeenCalled();
      expect(eraseUserData).not.toHaveBeenCalled();
      expect(deps.prepareAgentTriggerUserPurge).toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserPurge).toHaveBeenCalled();
      expect(deps.cancelAgentTriggerUserDeletion).toHaveBeenCalled();
    });
  });
});
