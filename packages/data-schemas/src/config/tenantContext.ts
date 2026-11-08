import { AsyncLocalStorage } from 'async_hooks';

export type NativeDataScope =
  | { readonly kind: 'absent' }
  | { readonly kind: 'tenant'; readonly tenantId: string };

export interface TenantContext {
  /** Bound only by verified server authority; independent of the identity tenant. */
  nativeDataScope?: NativeDataScope;
  tenantId?: string;
  userId?: string;
  requestId?: string;
  requestMethod?: string;
  requestPath?: string;
  /** Set only after a LEAF conversation's Group scope is verified server-side. */
  leafGroupIds?: readonly string[];
}

/** Sentinel value for deliberate cross-tenant system operations */
export const SYSTEM_TENANT_ID = '__SYSTEM__';

/**
 * AsyncLocalStorage instance for propagating tenant context.
 * Callbacks passed to `tenantStorage.run()` must be `async` for the context to propagate
 * through Mongoose query execution. Sync callbacks returning a Mongoose thenable will lose context.
 */
export const tenantStorage: AsyncLocalStorage<TenantContext> =
  new AsyncLocalStorage<TenantContext>();

/** Returns the current tenant ID from async context, or undefined if none is set */
export function getTenantId(): string | undefined {
  return tenantStorage.getStore()?.tenantId;
}

/** Explicit native content authority; undefined preserves the existing tenant contract. */
export function getNativeDataScope(): NativeDataScope | undefined {
  return tenantStorage.getStore()?.nativeDataScope;
}

/** Absence is deliberate here; callers must not use `?? getTenantId()` on the result. */
export function getNativeTenantId(): string | undefined {
  const scope = getNativeDataScope();
  if (scope === undefined) return getTenantId();
  return scope.kind === 'absent' ? undefined : scope.tenantId;
}

/** Returns the current user ID from async context, or undefined if none is set */
export function getUserId(): string | undefined {
  return tenantStorage.getStore()?.userId;
}

/** Returns the current request ID from async context, or undefined if none is set */
export function getRequestId(): string | undefined {
  return tenantStorage.getStore()?.requestId;
}

/** Returns the safe request method from async context, or undefined if none is set */
export function getRequestMethod(): string | undefined {
  return tenantStorage.getStore()?.requestMethod;
}

/** Returns the safe request path from async context, or undefined if none is set */
export function getRequestPath(): string | undefined {
  return tenantStorage.getStore()?.requestPath;
}

/** Returns the verified LEAF Group scope for the current request, if present. */
export function getLeafGroupIds(): readonly string[] | undefined {
  return tenantStorage.getStore()?.leafGroupIds;
}

/**
 * Binds a verified conversation Group scope to the current authenticated request.
 * The caller must obtain these IDs from the server-owned conversation binding,
 * never directly from request input.
 */
export function bindLeafGroupIds(groupIds: readonly string[]): void {
  const current = tenantStorage.getStore();
  if (
    !current?.userId ||
    current.tenantId === SYSTEM_TENANT_ID ||
    (!current.tenantId && current.nativeDataScope?.kind !== 'absent')
  ) {
    throw new Error('LEAF_GROUP_SCOPE_REQUEST_CONTEXT_REQUIRED');
  }
  if (
    !Array.isArray(groupIds) ||
    groupIds.length === 0 ||
    groupIds.length > 500 ||
    new Set(groupIds).size !== groupIds.length ||
    groupIds.some((id) => !/^[1-9][0-9]*$/.test(id))
  ) {
    throw new Error('LEAF_GROUP_SCOPE_INVALID');
  }
  tenantStorage.enterWith({ ...current, leafGroupIds: [...groupIds] });
}

/**
 * Runs a function in an explicit cross-tenant system context (bypasses tenant filtering).
 * The callback MUST be async — sync callbacks returning Mongoose thenables will lose context.
 */
export function runAsSystem<T>(fn: () => Promise<T>): Promise<T> {
  const { requestId, userId, requestMethod, requestPath } = tenantStorage.getStore() ?? {};
  return tenantStorage.run(
    { tenantId: SYSTEM_TENANT_ID, requestId, userId, requestMethod, requestPath },
    fn,
  );
}

/**
 * Appends `:${tenantId}` to a cache key when a non-system tenant context is active.
 * Returns the base key unchanged when no ALS context is set or when running
 * inside `runAsSystem()` (SYSTEM_TENANT_ID context).
 */
export function scopedCacheKey(baseKey: string): string {
  const tenantId = getTenantId();
  if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
    return baseKey;
  }
  return `${baseKey}:${tenantId}`;
}
