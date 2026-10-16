let runtimeStore;

async function prepareUserCache() {
  const { getAuthUserDocCacheMode, waitForKeyvRedisClient } = require('@librechat/api');
  if (getAuthUserDocCacheMode() === 'off') return;
  let timer;
  try {
    await Promise.race([
      waitForKeyvRedisClient(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Auth cache readiness failed.')), 10000);
      }),
    ]);
    const { CacheKeys } = require('librechat-data-provider');
    runtimeStore = require('../api/cache/getLogStores')(CacheKeys.AUTH_USER_DOC);
    runtimeStore.throwOnErrors = true;
  } finally {
    clearTimeout(timer);
  }
}

async function invalidateUsers(ids, store = runtimeStore) {
  if (!store) {
    if (require('@librechat/api').getAuthUserDocCacheMode() === 'on') {
      throw new Error('Auth user cache was not prepared; mutation cannot report success.');
    }
    return;
  }
  try {
    // Keyv otherwise reports adapter failures as emitted errors plus undefined/false,
    // which can look like a missing reverse index or an already-absent entry.
    if ('throwOnErrors' in store) store.throwOnErrors = true;
    await invalidateUserEntries(ids, store);
  } catch {
    throw new Error(
      'Auth user cache invalidation failed. User changes may already be committed; inspect before retrying.',
    );
  }
}

async function invalidateUserEntries(ids, store) {
  const { AUTH_USER_DOC_BY_ID_PREFIX } = require('librechat-data-provider');
  for (const id of new Set(ids.map(String))) {
    const index = `${AUTH_USER_DOC_BY_ID_PREFIX}:${id}`;
    const keys = await store.get(index);
    if (
      keys !== undefined &&
      (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string'))
    ) {
      throw new Error('Invalid auth cache reverse index; invalidation failed.');
    }
    for (const key of keys ?? []) await store.delete(key);
    await store.delete(index);
  }
}

class UserDocumentUpdateError extends AggregateError {
  constructor({ mutationError, invalidationError, mutationResult }) {
    const errors = [mutationError, invalidationError].filter(Boolean);
    const databaseOperationOutcome = mutationError ? 'unknown' : 'resolved';
    let message;
    if (mutationError && invalidationError) {
      message =
        'User document mutation and auth cache invalidation both failed; database outcome is unknown. Inspect user state before retrying.';
    } else if (mutationError) {
      message =
        'User document mutation failed; database outcome is unknown. The affected auth cache invalidation was attempted.';
    } else {
      message =
        'User document mutation completed, but auth cache invalidation failed. Inspect user state before retrying.';
    }
    super(errors, message, { cause: mutationError ?? invalidationError });
    this.name = 'UserDocumentUpdateError';
    this.code = 'USER_DOCUMENT_UPDATE_INCOMPLETE';
    this.databaseOperationOutcome = databaseOperationOutcome;
    this.mutationError = mutationError;
    this.invalidationError = invalidationError;
    if (mutationResult !== undefined) this.mutationResult = mutationResult;
  }
}

async function updateUserDocuments(
  User,
  filter,
  update,
  { many = false, invalidate = invalidateUsers } = {},
) {
  const { runAsSystem } = require('@librechat/data-schemas');
  return runAsSystem(async () => {
    const users = await User.find(filter).select('_id').lean();
    if (!many && users.length !== 1)
      throw new Error('Expected exactly one user for maintenance update.');
    const ids = users.map((user) => user._id);
    const boundedFilter = { $and: [filter, { _id: { $in: ids } }] };
    let mutationResult;
    let mutationError;
    try {
      mutationResult = await (many
        ? User.updateMany(boundedFilter, update)
        : User.updateOne(boundedFilter, update));
    } catch (error) {
      mutationError = error;
    }

    let invalidationError;
    try {
      await invalidate(ids);
    } catch (error) {
      invalidationError = error;
    }

    if (mutationError || invalidationError) {
      if (mutationError && !invalidationError) throw new UserDocumentUpdateError({ mutationError });
      throw new UserDocumentUpdateError({ mutationError, invalidationError, mutationResult });
    }
    return mutationResult;
  });
}

module.exports = { prepareUserCache, invalidateUsers, updateUserDocuments };
