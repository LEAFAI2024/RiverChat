import { createHash, randomUUID } from 'crypto';
import { logger } from '@librechat/data-schemas';
import {
  AUTH_USER_DOC_BY_ID_PREFIX,
  AUTH_USER_DOC_CACHE_GENERATION_KEY,
  CacheKeys,
} from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import { cacheConfig } from '~/cache/cacheConfig';

const AUTH_USER_DOC_CACHE_VERSION = 3;
export const AUTH_USER_DOC_CACHE_TTL_MS = 5000;

export type AuthUserDocCacheMode = 'off' | 'on';

export interface AuthUserDocCacheStore {
  get: <T = unknown>(key: string) => Promise<T | undefined>;
  set: (key: string, value: unknown, ttl?: number) => Promise<unknown>;
  delete: (key: string) => Promise<unknown>;
  throwOnErrors?: boolean;
}

export interface AuthUserDocCacheKeyInput {
  strategy: string;
  subject?: string;
  issuer?: string;
  tenantId?: string;
  userId?: string;
  scope?: string;
}

interface CachedAuthUserDoc {
  version: number;
  generation: string;
  cachedAt: number;
  user: CachedAuthUser;
}

type CachedAuthUser = Omit<Partial<IUser>, '_id'> & {
  _id?: string;
  id?: string;
};

type UserIdInput = {
  _id?: string | { toString(): string };
  id?: string;
};

let warnedAuthUserDocCacheRequiresRedis = false;
let warnedAuthUserDocCacheGenerationUnavailable = false;

export function getAuthUserDocCacheTtlMs(): number {
  return AUTH_USER_DOC_CACHE_TTL_MS;
}

function isAuthUserDocCacheRedisBacked(): boolean {
  return (
    cacheConfig.USE_REDIS &&
    !cacheConfig.FORCED_IN_MEMORY_CACHE_NAMESPACES?.includes(CacheKeys.AUTH_USER_DOC)
  );
}

export function getAuthUserDocCacheMode(): AuthUserDocCacheMode {
  if (process.env.AUTH_USER_CACHE_MODE !== 'on') {
    return 'off';
  }
  if (!isAuthUserDocCacheRedisBacked()) {
    if (!warnedAuthUserDocCacheRequiresRedis) {
      warnedAuthUserDocCacheRequiresRedis = true;
      logger.warn(
        '[authUserDocCache] User request burst caching requires Redis; disabling auth user cache',
      );
    }
    return 'off';
  }
  return 'on';
}

function normalizeKeyPart(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\/+$/, '');
}

function normalizeExactKeyPart(value: string | undefined): string {
  return (value ?? '').trim();
}

export function buildAuthUserDocCacheKey(input: AuthUserDocCacheKeyInput): string | undefined {
  const strategy = input.strategy.trim();
  const subject = input.subject?.trim();
  if (!strategy || !subject) {
    return undefined;
  }

  const digest = createHash('sha256')
    .update(
      [
        normalizeKeyPart(strategy),
        subject,
        normalizeKeyPart(input.issuer),
        normalizeExactKeyPart(input.tenantId),
        normalizeExactKeyPart(input.userId),
        normalizeKeyPart(input.scope),
      ].join('\0'),
    )
    .digest('base64url');

  return `auth-user-doc:v${AUTH_USER_DOC_CACHE_VERSION}:${digest}`;
}

function getUserId(user: UserIdInput): string | undefined {
  const id = user._id ?? user.id;
  if (id == null) {
    return undefined;
  }
  return typeof id === 'string' ? id : id.toString();
}

export function buildAuthUserDocReverseIndexKey(userId: string): string {
  return `${AUTH_USER_DOC_BY_ID_PREFIX}:${userId}`;
}

function requireAuthUserDocCacheErrors(store: AuthUserDocCacheStore): void {
  if (typeof store.throwOnErrors === 'boolean') {
    store.throwOnErrors = true;
  }
}

export async function captureAuthUserDocCacheGeneration(
  store: AuthUserDocCacheStore,
): Promise<string | undefined> {
  try {
    requireAuthUserDocCacheErrors(store);
    const generation = await store.get<unknown>(AUTH_USER_DOC_CACHE_GENERATION_KEY);
    if (generation === undefined) {
      if (!warnedAuthUserDocCacheGenerationUnavailable) {
        warnedAuthUserDocCacheGenerationUnavailable = true;
        logger.warn('[authUserDocCache] Cache generation is missing; falling back to user lookup');
      }
      return undefined;
    }
    if (typeof generation !== 'string' || generation.length === 0) {
      throw new Error('Auth user document cache generation has an invalid value.');
    }
    return generation;
  } catch (error) {
    logger.warn('[authUserDocCache] Cache generation unavailable; falling back to user lookup', {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

function sanitizeUserForCache(user: Partial<IUser>): CachedAuthUser {
  const id = getUserId(user);
  const { _id: _ignored, ...rest } = user;
  const sanitized: CachedAuthUser = { ...rest };
  if (id) {
    sanitized._id = id;
    sanitized.id = id;
  }

  delete sanitized.password;
  delete sanitized.refreshToken;
  delete sanitized.totpSecret;
  delete sanitized.pendingTotpSecret;
  delete sanitized.backupCodes;
  delete sanitized.pendingBackupCodes;
  delete sanitized.federatedTokens;
  delete sanitized.openidTokens;

  return sanitized;
}

async function rememberUserCacheKey(
  store: AuthUserDocCacheStore,
  userId: string,
  cacheKey: string,
  ttlMs: number,
): Promise<void> {
  const indexKey = buildAuthUserDocReverseIndexKey(userId);
  const existing = await store.get<string[]>(indexKey);
  const keys = Array.isArray(existing) ? existing.filter((value) => value !== cacheKey) : [];
  keys.push(cacheKey);
  await store.set(indexKey, keys.slice(-20), ttlMs);
}

export async function getCachedAuthUserDoc(
  store: AuthUserDocCacheStore,
  cacheKey: string,
  expectedGeneration: string | undefined,
): Promise<CachedAuthUser | undefined> {
  if (expectedGeneration === undefined) {
    return undefined;
  }
  try {
    const beforeRead = await captureAuthUserDocCacheGeneration(store);
    if (beforeRead === undefined || beforeRead !== expectedGeneration) {
      return undefined;
    }
    const cached = await store.get<CachedAuthUserDoc>(cacheKey);
    if (
      !cached ||
      cached.version !== AUTH_USER_DOC_CACHE_VERSION ||
      cached.generation !== expectedGeneration ||
      !cached.user
    ) {
      return undefined;
    }
    const afterRead = await captureAuthUserDocCacheGeneration(store);
    if (afterRead === undefined || afterRead !== expectedGeneration) {
      return undefined;
    }
    return cached.user;
  } catch (error) {
    logger.warn('[authUserDocCache] Cache read failed; falling back to user lookup', {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

export async function setCachedAuthUserDoc(
  store: AuthUserDocCacheStore,
  cacheKey: string,
  user: Partial<IUser>,
  expectedGeneration: string | undefined,
): Promise<void> {
  if (expectedGeneration === undefined) {
    return;
  }
  try {
    const currentGeneration = await captureAuthUserDocCacheGeneration(store);
    if (currentGeneration === undefined || currentGeneration !== expectedGeneration) {
      return;
    }
    const sanitized = sanitizeUserForCache(user);
    await store.set(
      cacheKey,
      {
        version: AUTH_USER_DOC_CACHE_VERSION,
        generation: expectedGeneration,
        cachedAt: Date.now(),
        user: sanitized,
      } satisfies CachedAuthUserDoc,
      AUTH_USER_DOC_CACHE_TTL_MS,
    );
    const userId = getUserId(sanitized);
    if (userId) {
      await rememberUserCacheKey(store, userId, cacheKey, AUTH_USER_DOC_CACHE_TTL_MS);
    }
  } catch (error) {
    logger.warn('[authUserDocCache] Cache write failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function invalidateCachedAuthUserDoc(
  store: AuthUserDocCacheStore | undefined,
  input: { userId?: string; cacheKey?: string },
): Promise<void> {
  if (!store) {
    return;
  }
  let generationAdvanced = false;
  try {
    requireAuthUserDocCacheErrors(store);
    const generation = randomUUID();
    const generationWritten = await store.set(AUTH_USER_DOC_CACHE_GENERATION_KEY, generation);
    if (generationWritten !== true) {
      throw new Error('Auth user document cache generation could not be advanced.');
    }
    generationAdvanced = true;

    const keys = new Set<string>();
    if (input.cacheKey) {
      keys.add(input.cacheKey);
    }
    if (input.userId) {
      const indexKey = buildAuthUserDocReverseIndexKey(input.userId);
      const indexed = await store.get<string[]>(indexKey);
      if (Array.isArray(indexed)) {
        for (const key of indexed) {
          keys.add(key);
        }
      }
      await store.delete(indexKey);
    }
    await Promise.all([...keys].map((key) => store.delete(key)));
  } catch (error) {
    let disableError: unknown;
    if (!generationAdvanced) {
      process.env.AUTH_USER_CACHE_MODE = 'off';
      try {
        const deleted = await store.delete(AUTH_USER_DOC_CACHE_GENERATION_KEY);
        if (
          deleted !== true &&
          (await store.get(AUTH_USER_DOC_CACHE_GENERATION_KEY)) !== undefined
        ) {
          throw new Error('Auth user document cache generation remained after disable attempt.');
        }
      } catch (failure) {
        disableError = failure;
      }
    }
    logger.warn(
      generationAdvanced
        ? '[authUserDocCache] Cache cleanup failed after generation advanced'
        : '[authUserDocCache] Cache invalidation failed; auth cache disabled',
      {
        error: error instanceof Error ? error.message : String(error),
        disableError: disableError instanceof Error ? disableError.message : disableError,
      },
    );
  }
}
