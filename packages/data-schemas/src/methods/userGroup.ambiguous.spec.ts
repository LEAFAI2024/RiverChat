import mongoose from 'mongoose';
import { EventEmitter } from 'node:events';
import { CacheKeys } from 'librechat-data-provider';
import { ClientSession as MongoClientSession, MongoError, MongoErrorLabel } from 'mongodb';
import type { ClientSession } from 'mongoose';
import type { CacheStore } from '~/types';
import {
  createUserGroupMethods,
  GroupMutationCacheInvalidationError,
  runAfterTransaction,
} from './userGroup';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const mockLogger = jest.requireMock('~/config/winston') as { error: jest.Mock };

function userGroupMethods(options: {
  updateMany: jest.Mock;
  idOnTheSource?: string;
  cache: CacheStore;
  onMemberGroupsInvalidated?: () => void | Promise<void>;
  groupMethods?: Record<string, unknown>;
}) {
  const fakeMongoose = {
    models: {
      User: {
        findById: jest.fn(() => ({
          lean: jest
            .fn()
            .mockResolvedValue(
              options.idOnTheSource === undefined ? null : { idOnTheSource: options.idOnTheSource },
            ),
        })),
      },
      Group: { updateMany: options.updateMany, ...options.groupMethods },
    },
  } as unknown as typeof mongoose;

  return createUserGroupMethods(fakeMongoose, {
    getCache: (key) => (key === CacheKeys.USER_PRINCIPALS ? options.cache : undefined),
    onMemberGroupsInvalidated: options.onMemberGroupsInvalidated,
  });
}

function cacheStore(): CacheStore {
  return {
    get: jest.fn().mockResolvedValue(undefined),
    set: jest.fn().mockResolvedValue(true),
    delete: jest.fn().mockResolvedValue(true),
    clear: jest.fn().mockResolvedValue(undefined),
  };
}

it('clears membership and dependent access caches after a successful dotted member update', async () => {
  const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
  const cache = cacheStore();
  const onMemberGroupsInvalidated = jest.fn().mockResolvedValue(undefined);
  const methods = userGroupMethods({ updateMany, cache, onMemberGroupsInvalidated });

  await methods.bulkUpdateGroups({}, { $set: { 'memberIds.0': 'new-member' } });

  expect(cache.clear).toHaveBeenCalledTimes(1);
  expect(cache.delete).not.toHaveBeenCalled();
  expect(onMemberGroupsInvalidated).toHaveBeenCalledTimes(1);
});

it('clears membership and dependent access caches after an ambiguous dotted member update', async () => {
  const writeError = new Error('write acknowledgement was lost');
  const updateMany = jest.fn().mockRejectedValue(writeError);
  const cache = cacheStore();
  const onMemberGroupsInvalidated = jest.fn().mockResolvedValue(undefined);
  const methods = userGroupMethods({ updateMany, cache, onMemberGroupsInvalidated });

  await expect(
    methods.bulkUpdateGroups({}, { $set: { 'memberIds.0': 'new-member' } }),
  ).rejects.toBe(writeError);

  expect(cache.clear).toHaveBeenCalledTimes(1);
  expect(cache.delete).not.toHaveBeenCalled();
  expect(onMemberGroupsInvalidated).toHaveBeenCalledTimes(1);
});

it('does not invalidate caches when addUserToGroup is a confirmed no-op', async () => {
  const cache = cacheStore();
  jest.mocked(cache.delete!).mockRejectedValue(new Error('membership cache unavailable'));
  const onMemberGroupsInvalidated = jest.fn();
  const group = { _id: 'group-1', memberIds: ['member-1'] };
  const findOneAndUpdate = jest.fn(() => ({ lean: jest.fn().mockResolvedValue(null) }));
  const findById = jest.fn(() => ({ lean: jest.fn().mockResolvedValue(group) }));
  const methods = userGroupMethods({
    updateMany: jest.fn(),
    idOnTheSource: 'member-1',
    cache,
    onMemberGroupsInvalidated,
    groupMethods: { findOneAndUpdate, findById },
  });

  const result = await methods.addUserToGroup('user-1', 'group-1');

  expect(result).toMatchObject({ group, changed: false });
  expect(cache.delete).not.toHaveBeenCalled();
  expect(onMemberGroupsInvalidated).not.toHaveBeenCalled();
});

it('does not invalidate caches when removeUserFromGroup is a confirmed no-op', async () => {
  const cache = cacheStore();
  jest.mocked(cache.delete!).mockRejectedValue(new Error('membership cache unavailable'));
  const onMemberGroupsInvalidated = jest.fn();
  const group = { _id: 'group-1', memberIds: [] };
  const findOneAndUpdate = jest.fn(() => ({ lean: jest.fn().mockResolvedValue(null) }));
  const findById = jest.fn(() => ({ lean: jest.fn().mockResolvedValue(group) }));
  const methods = userGroupMethods({
    updateMany: jest.fn(),
    idOnTheSource: 'member-1',
    cache,
    onMemberGroupsInvalidated,
    groupMethods: { findOneAndUpdate, findById },
  });

  const result = await methods.removeUserFromGroup('user-1', 'group-1');

  expect(result).toMatchObject({ group, changed: false });
  expect(cache.delete).not.toHaveBeenCalled();
  expect(onMemberGroupsInvalidated).not.toHaveBeenCalled();
});

it('does not report a committed cache failure when updateGroupById has no pre-image', async () => {
  const cache = cacheStore();
  jest.mocked(cache.delete!).mockRejectedValue(new Error('membership cache unavailable'));
  const onMemberGroupsInvalidated = jest.fn();
  const findByIdAndUpdate = jest.fn(() => ({ lean: jest.fn().mockResolvedValue(null) }));
  const methods = userGroupMethods({
    updateMany: jest.fn(),
    cache,
    onMemberGroupsInvalidated,
    groupMethods: { findByIdAndUpdate },
  });

  await expect(methods.updateGroupById('missing-group', { memberIds: ['member-1'] })).resolves.toBe(
    null,
  );

  expect(cache.delete).not.toHaveBeenCalled();
  expect(onMemberGroupsInvalidated).not.toHaveBeenCalled();
});

it('removes and invalidates both the source identity and Mongo identity', async () => {
  const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
  const cache = cacheStore();
  const methods = userGroupMethods({ updateMany, idOnTheSource: 'external-user-1', cache });

  await methods.removeUserFromAllGroups('mongo-user-1');

  expect(updateMany).toHaveBeenCalledWith(
    { memberIds: { $in: ['mongo-user-1', 'external-user-1'] } },
    { $pullAll: { memberIds: ['mongo-user-1', 'external-user-1'] } },
  );
  expect(cache.delete).toHaveBeenCalledWith('mongo-user-1');
  expect(cache.delete).toHaveBeenCalledWith('external-user-1');
});

it('invalidates both identities when group removal reports an ambiguous write failure', async () => {
  const writeError = new Error('connection ended after the group update may have committed');
  const updateMany = jest.fn().mockRejectedValue(writeError);
  const cache = cacheStore();
  const methods = userGroupMethods({ updateMany, idOnTheSource: 'external-user-2', cache });

  await expect(methods.removeUserFromAllGroups('mongo-user-2')).rejects.toBe(writeError);

  expect(cache.delete).toHaveBeenCalledWith('mongo-user-2');
  expect(cache.delete).toHaveBeenCalledWith('external-user-2');
});

it('marks a successful group write as committed when cache invalidation fails', async () => {
  const cacheError = new Error('membership cache unavailable');
  const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
  const cache = cacheStore();
  jest.mocked(cache.delete!).mockRejectedValue(cacheError);
  const methods = userGroupMethods({ updateMany, cache });

  await expect(methods.removeUserFromAllGroups('mongo-user-cache-failure')).rejects.toMatchObject({
    name: 'GroupMutationCacheInvalidationError',
    code: 'GROUP_MUTATION_CACHE_INVALIDATION_FAILED',
    writeState: 'committed',
    writeRetrySafe: false,
    causes: [
      expect.objectContaining({
        name: 'GroupMembershipCacheInvalidationError',
        causes: [cacheError],
      }),
    ],
  });
  expect(updateMany).toHaveBeenCalledTimes(1);
});

it('returns dependent access-cache invalidation failures instead of swallowing them', async () => {
  const cacheError = new Error('dependent access cache unavailable');
  const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
  const methods = userGroupMethods({
    updateMany,
    cache: cacheStore(),
    onMemberGroupsInvalidated: jest.fn().mockRejectedValue(cacheError),
  });

  await expect(
    methods.removeUserFromAllGroups('mongo-user-dependent-cache-failure'),
  ).rejects.toMatchObject({
    name: 'GroupMutationCacheInvalidationError',
    writeState: 'committed',
    writeRetrySafe: false,
    causes: [
      expect.objectContaining({
        name: 'GroupMembershipCacheInvalidationError',
        causes: [cacheError],
      }),
    ],
  });
});

it('marks a write outcome unknown when both the write and cache invalidation fail', async () => {
  const writeError = new Error('write acknowledgement was lost');
  const cacheError = new Error('membership cache unavailable');
  const updateMany = jest.fn().mockRejectedValue(writeError);
  const cache = cacheStore();
  jest.mocked(cache.delete!).mockRejectedValue(cacheError);
  const methods = userGroupMethods({ updateMany, cache });

  await expect(methods.removeUserFromAllGroups('mongo-user-unknown-write')).rejects.toMatchObject({
    name: 'GroupMutationCacheInvalidationError',
    writeState: 'unknown',
    writeRetrySafe: false,
    causes: [
      writeError,
      expect.objectContaining({
        name: 'GroupMembershipCacheInvalidationError',
        causes: [cacheError],
      }),
    ],
  });
  expect(updateMany).toHaveBeenCalledTimes(1);
});

it('logs delayed cross-process cache invalidation failures', async () => {
  mockLogger.error.mockClear();
  const cacheError = new Error('delayed cache unavailable');
  const cache = Object.assign(cacheStore(), {
    crossProcess: true,
    staleEvictionDelayMs: 0,
  });
  jest.mocked(cache.delete!).mockResolvedValueOnce(true).mockRejectedValueOnce(cacheError);
  const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
  const methods = userGroupMethods({ updateMany, cache });

  await methods.removeUserFromAllGroups('mongo-user-delayed-cache-failure');
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(mockLogger.error).toHaveBeenCalledWith(
    'Delayed group membership cache invalidation failed',
    expect.anything(),
  );
  expect(mockLogger.error.mock.calls[0]?.[1]).toMatchObject({
    name: 'GroupMembershipCacheInvalidationError',
    causes: [cacheError],
  });
});

it('drains membership invalidations even when transaction commit has an uncertain outcome', async () => {
  const commitError = new Error('UnknownTransactionCommitResult');
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(() => true),
    commitTransaction: jest.fn().mockRejectedValue(commitError),
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;
  const invalidate = jest.fn().mockResolvedValue(undefined);

  await runAfterTransaction(session, invalidate);

  await expect(session.commitTransaction()).rejects.toBe(commitError);
  expect(invalidate).toHaveBeenCalledTimes(1);
});

it('retains the cache failure on the original uncertain commit error', async () => {
  const commitError = new Error('UnknownTransactionCommitResult');
  const cacheError = new Error('cache unavailable');
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(() => true),
    commitTransaction: jest.fn().mockRejectedValue(commitError),
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;
  const invalidate = jest.fn().mockRejectedValue(cacheError);

  await runAfterTransaction(session, invalidate);

  await expect(session.commitTransaction()).rejects.toBe(commitError);
  expect(commitError).toMatchObject({
    writeState: 'unknown',
    writeRetrySafe: false,
    cacheInvalidationErrors: [
      { name: 'GroupMembershipCacheInvalidationError', causes: [cacheError] },
    ],
  });
});

it('retries an unknown commit after cache invalidation fails, then retries invalidation', async () => {
  const unknownCommit = new MongoError('Commit result is unknown');
  unknownCommit.addErrorLabel(MongoErrorLabel.UnknownTransactionCommitResult);
  const hasErrorLabel = jest.spyOn(unknownCommit, 'hasErrorLabel');
  const cacheError = new Error('membership cache unavailable');
  let cachedMembership: string | undefined = 'pre-commit';
  const invalidate = jest
    .fn<Promise<void>, []>()
    .mockRejectedValueOnce(cacheError)
    .mockImplementationOnce(async () => {
      cachedMembership = undefined;
    });
  const driverCommit = jest
    .fn()
    .mockRejectedValueOnce(unknownCommit)
    .mockResolvedValueOnce(undefined);
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(() => true),
    startTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      this.transaction.state = 'TRANSACTION_IN_PROGRESS';
    }),
    transaction: { state: 'NO_TRANSACTION' },
    commitTransaction: driverCommit,
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;

  const result = await MongoClientSession.prototype.withTransaction.call(
    session,
    async (activeSession) => {
      await runAfterTransaction(activeSession, invalidate);
      return 'committed';
    },
  );

  expect(result).toBe('committed');
  expect(hasErrorLabel).toHaveBeenCalledWith(MongoErrorLabel.UnknownTransactionCommitResult);
  expect(unknownCommit.hasErrorLabel(MongoErrorLabel.UnknownTransactionCommitResult)).toBe(true);
  expect(unknownCommit).toMatchObject({
    writeState: 'unknown',
    writeRetrySafe: false,
    cacheInvalidationErrors: [
      { name: 'GroupMembershipCacheInvalidationError', causes: [cacheError] },
    ],
  });
  expect(driverCommit).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledTimes(2);
  expect(cachedMembership).toBeUndefined();
});

it('preserves retry labels when a non-extensible commit error cannot hold invalidation metadata', async () => {
  const unknownCommit = new MongoError('Commit result is unknown');
  unknownCommit.addErrorLabel(MongoErrorLabel.UnknownTransactionCommitResult);
  Object.preventExtensions(unknownCommit);
  const cacheError = new Error('membership cache unavailable');
  const invalidate = jest
    .fn<Promise<void>, []>()
    .mockRejectedValueOnce(cacheError)
    .mockResolvedValueOnce(undefined);
  const driverCommit = jest
    .fn()
    .mockRejectedValueOnce(unknownCommit)
    .mockResolvedValueOnce(undefined);
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(() => true),
    commitTransaction: driverCommit,
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;

  await runAfterTransaction(session, invalidate);

  const wrappedCommitError = await session.commitTransaction().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(wrappedCommitError).toMatchObject({
    name: 'GroupMutationCacheInvalidationError',
    writeState: 'unknown',
    causes: [
      unknownCommit,
      expect.objectContaining({
        name: 'GroupMembershipCacheInvalidationError',
        causes: [cacheError],
      }),
    ],
  });
  if (!(wrappedCommitError instanceof GroupMutationCacheInvalidationError)) {
    throw new Error('Expected a retry-aware wrapper for the non-extensible commit error');
  }
  expect(
    wrappedCommitError.hasErrorLabel(MongoErrorLabel.UnknownTransactionCommitResult),
  ).toBe(true);

  await session.commitTransaction();
  expect(driverCommit).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledTimes(2);
});

it('preserves a transient commit retry label when invalidation fails before callback retry', async () => {
  const transientCommitError = new MongoError('Retry the transaction after commit failure');
  transientCommitError.addErrorLabel(MongoErrorLabel.TransientTransactionError);
  const hasErrorLabel = jest.spyOn(transientCommitError, 'hasErrorLabel');
  const invalidate = jest
    .fn<Promise<void>, []>()
    .mockRejectedValueOnce(new Error('membership cache unavailable'))
    .mockResolvedValue(undefined);
  const callback = jest.fn(async (activeSession: ClientSession) => {
    await runAfterTransaction(activeSession, invalidate);
    return 'committed';
  });
  const driverCommit = jest.fn(function (this: { transaction: { state: string } }) {
    if (driverCommit.mock.calls.length === 1) {
      this.transaction.state = 'TRANSACTION_ABORTED';
      throw transientCommitError;
    }
    this.transaction.state = 'TRANSACTION_COMMITTED';
  });
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      return this.transaction.state === 'TRANSACTION_IN_PROGRESS';
    }),
    startTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      this.transaction.state = 'TRANSACTION_IN_PROGRESS';
    }),
    transaction: { state: 'NO_TRANSACTION' },
    commitTransaction: driverCommit,
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;

  const result = await MongoClientSession.prototype.withTransaction.call(session, callback);

  expect(result).toBe('committed');
  expect(hasErrorLabel).toHaveBeenCalledWith(MongoErrorLabel.TransientTransactionError);
  expect(transientCommitError.hasErrorLabel(MongoErrorLabel.TransientTransactionError)).toBe(true);
  expect(callback).toHaveBeenCalledTimes(2);
  expect(driverCommit).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledTimes(3);
});

it('clears queued invalidations when the session ends', async () => {
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(() => true),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;
  const invalidate = jest.fn().mockResolvedValue(undefined);

  await runAfterTransaction(session, invalidate);
  session.emit('ended', session);
  await session.commitTransaction();

  expect(invalidate).not.toHaveBeenCalled();
});

it('invalidates again when withTransaction retries an uncertain commit', async () => {
  const unknownCommit = new MongoError('Commit result is unknown');
  unknownCommit.addErrorLabel(MongoErrorLabel.UnknownTransactionCommitResult);
  let cachedMembership: string | undefined = 'pre-commit';
  const invalidate = jest.fn(async () => {
    cachedMembership = undefined;
    if (invalidate.mock.calls.length === 1) {
      /** Simulate a concurrent reader repopulating the stale value between commit attempts. */
      cachedMembership = 'stale-rewrite';
    }
  });
  const driverCommit = jest
    .fn()
    .mockRejectedValueOnce(unknownCommit)
    .mockResolvedValueOnce(undefined);
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(() => true),
    startTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      this.transaction.state = 'TRANSACTION_IN_PROGRESS';
    }),
    transaction: { state: 'NO_TRANSACTION' },
    commitTransaction: driverCommit,
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;

  const result = await MongoClientSession.prototype.withTransaction.call(
    session,
    async (activeSession) => {
      await runAfterTransaction(activeSession, invalidate);
      return 'committed';
    },
  );

  expect(result).toBe('committed');
  expect(driverCommit).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledTimes(2);
  expect(cachedMembership).toBeUndefined();
});

it('discards invalidations from an aborted transaction callback retry', async () => {
  const transientError = new MongoError('Retry the transaction callback');
  transientError.addErrorLabel(MongoErrorLabel.TransientTransactionError);
  const lifecycle: string[] = [];
  const firstAttemptInvalidation = jest.fn().mockResolvedValue(undefined);
  const successfulAttemptInvalidation = jest.fn(async () => {
    lifecycle.push('invalidate');
  });
  const callback = jest.fn(async (activeSession: ClientSession) => {
    lifecycle.push(`callback-${callback.mock.calls.length}`);
    if (callback.mock.calls.length === 1) {
      await runAfterTransaction(activeSession, firstAttemptInvalidation);
      throw transientError;
    }
    await runAfterTransaction(activeSession, successfulAttemptInvalidation);
    return 'committed';
  });
  const driverAbort = jest.fn(function (this: { transaction: { state: string } }) {
    this.transaction.state = 'TRANSACTION_ABORTED';
    lifecycle.push('abort');
  });
  const driverCommit = jest.fn(function (this: { transaction: { state: string } }) {
    this.transaction.state = 'TRANSACTION_COMMITTED';
    lifecycle.push('commit');
  });
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      return this.transaction.state === 'TRANSACTION_IN_PROGRESS';
    }),
    startTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      this.transaction.state = 'TRANSACTION_IN_PROGRESS';
    }),
    transaction: { state: 'NO_TRANSACTION' },
    commitTransaction: driverCommit,
    abortTransaction: driverAbort,
  }) as unknown as ClientSession;

  const result = await MongoClientSession.prototype.withTransaction.call(session, callback);

  expect(result).toBe('committed');
  expect(callback).toHaveBeenCalledTimes(2);
  expect(driverAbort).toHaveBeenCalledTimes(1);
  expect(driverCommit).toHaveBeenCalledTimes(1);
  expect(firstAttemptInvalidation).not.toHaveBeenCalled();
  expect(successfulAttemptInvalidation).toHaveBeenCalledTimes(1);
  expect(lifecycle).toEqual(['callback-1', 'abort', 'callback-2', 'commit', 'invalidate']);
});

it('preserves membership invalidation when a transient commit error retries the callback', async () => {
  const transientCommitError = new MongoError('Retry the transaction after commit failure');
  transientCommitError.addErrorLabel(MongoErrorLabel.TransientTransactionError);
  const firstAttemptInvalidation = jest.fn().mockResolvedValue(undefined);
  const successfulAttemptInvalidation = jest.fn().mockResolvedValue(undefined);
  let attempt = 0;
  const callback = jest.fn(async (activeSession: ClientSession) => {
    attempt += 1;
    const invalidation = attempt === 1 ? firstAttemptInvalidation : successfulAttemptInvalidation;
    await runAfterTransaction(activeSession, invalidation);
    return `attempt-${attempt}`;
  });
  const driverCommit = jest.fn(async function (this: { transaction: { state: string } }) {
    if (driverCommit.mock.calls.length === 1) {
      this.transaction.state = 'TRANSACTION_ABORTED';
      throw transientCommitError;
    }
    this.transaction.state = 'TRANSACTION_COMMITTED';
  });
  const driverAbort = jest.fn(async function (this: { transaction: { state: string } }) {
    this.transaction.state = 'TRANSACTION_ABORTED';
  });
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      return this.transaction.state === 'TRANSACTION_IN_PROGRESS';
    }),
    startTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      this.transaction.state = 'TRANSACTION_IN_PROGRESS';
    }),
    transaction: { state: 'NO_TRANSACTION' },
    commitTransaction: driverCommit,
    abortTransaction: driverAbort,
  }) as unknown as ClientSession;

  const result = await MongoClientSession.prototype.withTransaction.call(session, callback);

  expect(result).toBe('attempt-2');
  expect(callback).toHaveBeenCalledTimes(2);
  expect(driverCommit).toHaveBeenCalledTimes(2);
  expect(driverAbort).not.toHaveBeenCalled();
  expect(firstAttemptInvalidation).toHaveBeenCalledTimes(2);
  expect(successfulAttemptInvalidation).toHaveBeenCalledTimes(1);
});

it('retries only failed cache invalidations after commit without replaying successful side effects', async () => {
  const successfulInvalidator = jest.fn().mockResolvedValue(undefined);
  const retriedInvalidator = jest
    .fn<Promise<void>, []>()
    .mockRejectedValueOnce(new Error('membership cache temporarily unavailable'))
    .mockResolvedValueOnce(undefined);
  const callback = jest.fn(async (activeSession: ClientSession) => {
    await runAfterTransaction(activeSession, successfulInvalidator);
    await runAfterTransaction(activeSession, retriedInvalidator);
    return 'committed';
  });
  const driverCommit = jest.fn(async function (this: { transaction: { state: string } }) {
    this.transaction.state = 'TRANSACTION_COMMITTED';
  });
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      return this.transaction.state === 'TRANSACTION_IN_PROGRESS';
    }),
    startTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      this.transaction.state = 'TRANSACTION_IN_PROGRESS';
    }),
    transaction: { state: 'NO_TRANSACTION' },
    commitTransaction: driverCommit,
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;

  const result = await MongoClientSession.prototype.withTransaction.call(session, callback);
  expect(result).toBe('committed');
  expect(callback).toHaveBeenCalledTimes(1);
  expect(driverCommit).toHaveBeenCalledTimes(1);
  expect(successfulInvalidator).toHaveBeenCalledTimes(1);
  expect(retriedInvalidator).toHaveBeenCalledTimes(2);

  /** A later commit call finds no retained invalidation work after retry success. */
  await session.commitTransaction();
  expect(driverCommit).toHaveBeenCalledTimes(2);
  expect(successfulInvalidator).toHaveBeenCalledTimes(1);
  expect(retriedInvalidator).toHaveBeenCalledTimes(2);
});

it('surfaces persistent invalidation failure after a committed transaction and clears its queue', async () => {
  const firstCacheError = new Error('membership cache unavailable on first attempt');
  const secondCacheError = new Error('membership cache unavailable on retry');
  const invalidate = jest
    .fn<Promise<void>, []>()
    .mockRejectedValueOnce(firstCacheError)
    .mockRejectedValueOnce(secondCacheError);
  const callback = jest.fn(async (activeSession: ClientSession) => {
    await runAfterTransaction(activeSession, invalidate);
    return 'committed';
  });
  const driverCommit = jest.fn(async function (this: { transaction: { state: string } }) {
    this.transaction.state = 'TRANSACTION_COMMITTED';
  });
  const session = Object.assign(new EventEmitter(), {
    inTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      return this.transaction.state === 'TRANSACTION_IN_PROGRESS';
    }),
    startTransaction: jest.fn(function (this: { transaction: { state: string } }) {
      this.transaction.state = 'TRANSACTION_IN_PROGRESS';
    }),
    transaction: { state: 'NO_TRANSACTION' },
    commitTransaction: driverCommit,
    abortTransaction: jest.fn().mockResolvedValue(undefined),
  }) as unknown as ClientSession;

  let transactionError: unknown;
  try {
    await MongoClientSession.prototype.withTransaction.call(session, callback);
  } catch (error) {
    transactionError = error;
  }
  expect(transactionError).toBeInstanceOf(GroupMutationCacheInvalidationError);
  expect(transactionError).toMatchObject({
    writeState: 'committed',
    writeRetrySafe: false,
    causes: [
      expect.objectContaining({
        name: 'GroupMembershipCacheInvalidationError',
        causes: [firstCacheError],
      }),
      expect.objectContaining({
        name: 'GroupMembershipCacheInvalidationError',
        causes: [secondCacheError],
      }),
    ],
  });
  expect(callback).toHaveBeenCalledTimes(1);
  expect(driverCommit).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledTimes(2);

  /** Exhaustion drops the queue, so another commit cannot conceal or retry the failure. */
  await session.commitTransaction();
  expect(driverCommit).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledTimes(2);
});
