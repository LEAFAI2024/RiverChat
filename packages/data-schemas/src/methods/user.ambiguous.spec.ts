import mongoose from 'mongoose';
import {
  AUTH_USER_DOC_BY_ID_PREFIX,
  AUTH_USER_DOC_CACHE_GENERATION_KEY,
  CacheKeys,
} from 'librechat-data-provider';
import type { CacheStore } from '~/types';
import { createUserMethods, UserMutationStateUncertainError } from './user';

const originalCacheMode = process.env.AUTH_USER_CACHE_MODE;

function cacheStore(set: jest.Mock = jest.fn().mockResolvedValue(true)): CacheStore {
  return {
    get: jest.fn().mockResolvedValue(undefined),
    set,
    delete: jest.fn().mockResolvedValue(true),
  };
}

function userMethods(User: Record<string, jest.Mock>, cache: CacheStore) {
  const fakeMongoose = { models: { User } } as unknown as typeof mongoose;
  return createUserMethods(fakeMongoose, {
    getCache: (key) => (key === CacheKeys.AUTH_USER_DOC ? cache : undefined),
  });
}

beforeEach(() => {
  process.env.AUTH_USER_CACHE_MODE = 'on';
});

afterEach(() => {
  if (originalCacheMode === undefined) {
    delete process.env.AUTH_USER_CACHE_MODE;
  } else {
    process.env.AUTH_USER_CACHE_MODE = originalCacheMode;
  }
});

it('invalidates the exact user cache identity when an update result is ambiguous', async () => {
  const writeError = new Error('connection ended after the user update may have committed');
  const query = { lean: jest.fn().mockRejectedValue(writeError) };
  const User = { findOneAndUpdate: jest.fn(() => query) };
  const cache = cacheStore();
  const methods = userMethods(User, cache);

  await expect(methods.updateUser('user-1', { name: 'Updated' })).rejects.toMatchObject({
    code: 'USER_MUTATION_STATE_UNCERTAIN',
    message: 'The user document mutation outcome is uncertain.',
    mutationMayHaveCommitted: true,
    userId: 'user-1',
    cause: writeError,
  } satisfies Partial<UserMutationStateUncertainError>);

  expect(cache.set).toHaveBeenCalledWith(AUTH_USER_DOC_CACHE_GENERATION_KEY, expect.any(String));
  expect(cache.get).toHaveBeenCalledWith(`${AUTH_USER_DOC_BY_ID_PREFIX}:user-1`);
});

it('advances the global auth cache generation for an ambiguous bulk user mutation', async () => {
  const writeError = new Error('connection ended after the bulk update may have committed');
  const User = { updateMany: jest.fn().mockRejectedValue(writeError) };
  const cache = cacheStore();
  const methods = userMethods(User, cache);

  await expect(methods.resetTermsAcceptance()).rejects.toMatchObject({
    code: 'USER_MUTATION_STATE_UNCERTAIN',
    mutationMayHaveCommitted: true,
    userId: undefined,
    cause: writeError,
  } satisfies Partial<UserMutationStateUncertainError>);

  expect(cache.set).toHaveBeenCalledWith(AUTH_USER_DOC_CACHE_GENERATION_KEY, expect.any(String));
  expect(cache.get).not.toHaveBeenCalled();
});

it('preserves cache invalidation failure when a user write outcome is ambiguous', async () => {
  const writeError = new Error('connection ended after the user update may have committed');
  const cacheError = new Error('cache unavailable');
  const query = { lean: jest.fn().mockRejectedValue(writeError) };
  const User = { findOneAndUpdate: jest.fn(() => query) };
  const cache = cacheStore(jest.fn().mockRejectedValue(cacheError));
  const methods = userMethods(User, cache);

  await expect(methods.updateUser('user-3', { name: 'Updated' })).rejects.toMatchObject({
    code: 'USER_MUTATION_STATE_UNCERTAIN',
    message: 'The user document mutation outcome is uncertain.',
    userId: 'user-3',
    cause: writeError,
    cacheInvalidationCause: {
      code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
      invalidationCause: cacheError,
    },
  });
  expect(cache.delete).toHaveBeenCalledWith(AUTH_USER_DOC_CACHE_GENERATION_KEY);
});
