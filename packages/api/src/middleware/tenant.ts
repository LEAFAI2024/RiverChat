import { randomUUID } from 'crypto';
import { unlink } from 'fs/promises';
import { isMainThread } from 'worker_threads';
import { tenantStorage, logger, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { TenantContext, NativeDataScope } from '@librechat/data-schemas';
import type { Response, NextFunction } from 'express';
import type { ServerRequest } from '~/types/http';
import { buildSafeRequestLogContext } from './auth';

type ContextUser = {
  tenantId?: string | null;
  id?: string;
  _id?: { toString: () => string };
  provider?: string | null;
  idOnTheSource?: string | null;
  createdAt?: Date | string;
} | null;

export type ContextRequest = {
  headers: ServerRequest['headers'];
  tenantId?: string;
  user?: ContextUser;
  id?: string;
  requestId?: string;
  method?: string;
  path?: string;
  originalUrl?: string;
  url?: string;
  baseUrl?: string;
  route?: {
    path?: string | RegExp | readonly (string | RegExp)[];
  };
};

const SYSTEM_TENANT_REJECTION_MESSAGE = 'System tenant is not allowed for request-scoped routes';

let _checkedThread = false;

let _strictMode: boolean | undefined;

function isStrict(): boolean {
  return (_strictMode ??= process.env.TENANT_ISOLATION_STRICT === 'true');
}

/** Resets the cached strict-mode flag. Exposed for test teardown only. */
export function _resetTenantMiddlewareStrictCache(): void {
  _strictMode = undefined;
}

function normalizeContextValue(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function getUserId(user: ContextUser): string | undefined {
  return normalizeContextValue(user?.id) ?? normalizeContextValue(user?._id?.toString());
}

interface NativeScopeBinding {
  readonly userId: string;
  readonly identityTenantId: string | undefined;
  readonly scope: NativeDataScope;
  readonly principalUnchanged: () => boolean;
}

const nativeScopeBindings = new WeakMap<object, NativeScopeBinding>();

/** Snapshot raw authenticated claims, including absence; normalized tenant values are insufficient. */
export function nativePrincipalGuard(req: RequestTenantSource): () => boolean {
  const user = req.user;
  const tenantPresent = Object.prototype.hasOwnProperty.call(user ?? {}, 'tenantId');
  const tenant = user?.tenantId;
  const requestTenantPresent = Object.prototype.hasOwnProperty.call(req, 'tenantId');
  const requestTenant = req.tenantId;
  const id = user?.id;
  const objectId = user?._id?.toString();
  const provider = user?.provider;
  const subject = user?.idOnTheSource;
  const createdAt = user?.createdAt instanceof Date ? user.createdAt.getTime() : user?.createdAt;
  return () =>
    req.user === user &&
    user?.id === id &&
    user?._id?.toString() === objectId &&
    user?.provider === provider &&
    user?.idOnTheSource === subject &&
    Object.is(
      user?.createdAt instanceof Date ? user.createdAt.getTime() : user?.createdAt,
      createdAt,
    ) &&
    Object.prototype.hasOwnProperty.call(user ?? {}, 'tenantId') === tenantPresent &&
    user?.tenantId === tenant &&
    Object.prototype.hasOwnProperty.call(req, 'tenantId') === requestTenantPresent &&
    req.tenantId === requestTenant;
}

/** Only server-side namespace authority calls this after authenticating the principal. */
export function bindNativeDataScope(req: ContextRequest, scope: NativeDataScope): void {
  const userId = getUserId(req.user ?? null);
  if (
    !userId ||
    (scope.kind === 'tenant' && (!scope.tenantId || scope.tenantId === SYSTEM_TENANT_ID))
  )
    throw new Error('NATIVE_NAMESPACE_BINDING_INVALID');
  const existing = nativeScopeBindings.get(req);
  const binding: NativeScopeBinding = Object.freeze({
    userId,
    identityTenantId: resolveRequestTenantId(req),
    scope: Object.freeze({ ...scope }),
    principalUnchanged: nativePrincipalGuard(req),
  });
  if (
    existing &&
    (!existing.principalUnchanged() ||
      existing.userId !== binding.userId ||
      existing.identityTenantId !== binding.identityTenantId ||
      !sameNativeScope(existing.scope, binding.scope))
  )
    throw new Error('NATIVE_NAMESPACE_BINDING_CONFLICT');
  nativeScopeBindings.set(req, binding);
}

function sameNativeScope(left?: NativeDataScope, right?: NativeDataScope): boolean {
  return (
    left?.kind === right?.kind &&
    (left?.kind !== 'tenant' || (right?.kind === 'tenant' && left.tenantId === right.tenantId))
  );
}

export function getBoundNativeDataScope(req: RequestTenantSource): NativeDataScope | undefined {
  const binding = nativeScopeBindings.get(req);
  if (!binding) return undefined;
  if (
    !binding.principalUnchanged() ||
    binding.userId !== getUserId(req.user ?? null) ||
    binding.identityTenantId !== resolveRequestTenantId(req)
  )
    throw new Error('NATIVE_NAMESPACE_PRINCIPAL_CHANGED');
  return binding.scope;
}

function hasTenantContext(context: TenantContext): boolean {
  return Boolean(
    context.tenantId ||
      context.userId ||
      context.requestId ||
      context.requestMethod ||
      context.requestPath,
  );
}

export function buildTenantContext(
  req: ContextRequest,
  tenantId: string | undefined = resolveRequestTenantId(req),
): TenantContext {
  const nativeDataScope = getBoundNativeDataScope(req);
  return {
    ...buildRequestContext(req),
    tenantId: normalizeContextValue(tenantId),
    userId: getUserId(req.user ?? null),
    ...(nativeDataScope ? { nativeDataScope } : {}),
  };
}

export function buildRequestContext(req: ContextRequest): TenantContext {
  const requestContext = buildSafeRequestLogContext(req);

  return {
    requestId: requestContext.request_id,
    requestMethod: requestContext.request_method,
    requestPath: requestContext.request_path,
  };
}

/**
 * Establishes safe, request-level correlation before authentication. It carries
 * no tenant or user identity, so strict tenant isolation remains fail-closed.
 */
export function requestContextMiddleware(
  req: ContextRequest,
  res: Response,
  next: NextFunction,
): void {
  const context = buildRequestContext(req);
  if (!context.requestId) {
    context.requestId = randomUUID();
  }
  req.requestId = context.requestId;
  res.setHeader('X-Request-Id', context.requestId);
  runWithTenantContext(context, next);
}

export function runWithTenantContext(context: TenantContext, next: NextFunction): void {
  if (!hasTenantContext(context)) {
    next();
    return;
  }
  return void tenantStorage.run(context, async () => {
    next();
  });
}

/**
 * Express middleware that propagates the authenticated user's `tenantId` into
 * the AsyncLocalStorage context used by the Mongoose tenant-isolation plugin
 * and request-scoped logging.
 *
 * **Placement**: Chained automatically by `requireJwtAuth` after successful
 * passport authentication (req.user is populated). Must NOT be registered at
 * global `app.use()` scope — `req.user` is undefined at that stage.
 *
 * Behaviour:
 * - Authenticated request with context → wraps downstream in `tenantStorage.run(context)`
 * - Authenticated request **without** `tenantId`:
 *   - Strict mode (`TENANT_ISOLATION_STRICT=true`) → responds 403
 *   - Non-strict (default) → passes through with user/request context only
 * - Unauthenticated request → propagates request context when available
 */
export function tenantContextMiddleware(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!_checkedThread) {
    _checkedThread = true;
    if (!isMainThread) {
      logger.error(
        '[tenantContextMiddleware] Running in a worker thread — ' +
          'ALS context will not propagate. This middleware must only run in the main Express process.',
      );
    }
  }

  const user = req.user;
  const context = buildTenantContext(req);
  const { tenantId } = context;

  if (tenantId === SYSTEM_TENANT_ID) {
    logger.warn('[tenantContextMiddleware] Rejected system tenant for request route', {
      path: req.path,
    });
    res.status(403).json({ error: SYSTEM_TENANT_REJECTION_MESSAGE });
    return;
  }

  if (!user) {
    runWithTenantContext(context, next);
    return;
  }

  if (!tenantId) {
    if (isStrict()) {
      res.status(403).json({ error: 'Tenant context required in strict isolation mode' });
      return;
    }
    runWithTenantContext(context, next);
    return;
  }

  runWithTenantContext(context, next);
}

export type RequestTenantSource = {
  tenantId?: string;
  user?: ContextUser;
};

export function resolveRequestTenantId(req: RequestTenantSource): string | undefined {
  return req.tenantId ?? req.user?.tenantId ?? undefined;
}

/** Native content and execution ownership use their verified namespace, never business identity as a fallback. */
export function resolveNativeRequestTenantId(req: RequestTenantSource): string | undefined {
  const scope = getBoundNativeDataScope(req);
  if (scope) return scope.kind === 'tenant' ? scope.tenantId : undefined;
  return resolveRequestTenantId(req);
}

/** Native file consumers also receive an owner projection outside an Express request. */
export function resolveNativeOwnerTenantId(
  owner: { id?: string; tenantId?: string } | undefined,
): string | undefined {
  const context = tenantStorage.getStore();
  const scope = context?.nativeDataScope;
  if (scope === undefined) return owner?.tenantId;
  if (!owner?.id || context?.userId !== owner.id || context.tenantId !== owner.tenantId)
    throw new Error('NATIVE_NAMESPACE_PRINCIPAL_CHANGED');
  return scope.kind === 'tenant' ? scope.tenantId : undefined;
}

/** An absent legacy job belongs only to an explicitly absent/native legacy caller, never a named tenant. */
export function isNativeGenerationJobOwnedByRequest(
  job: { metadata?: { userId?: string; tenantId?: string | null } } | null | undefined,
  req: RequestTenantSource,
): boolean {
  const userId = getUserId(req.user ?? null);
  return (
    userId !== undefined &&
    job?.metadata?.userId === userId &&
    job.metadata.tenantId === resolveNativeRequestTenantId(req)
  );
}

type UploadFile = {
  path?: string;
};

type UploadRequest = ServerRequest & {
  file?: UploadFile;
  files?: UploadFile[] | Record<string, UploadFile[]>;
};

function collectUploadPaths(req: UploadRequest): string[] {
  const paths = new Set<string>();
  if (req.file?.path) {
    paths.add(req.file.path);
  }
  const { files } = req;
  if (Array.isArray(files)) {
    files.forEach((file) => {
      if (file.path) {
        paths.add(file.path);
      }
    });
  } else if (files) {
    Object.values(files).forEach((uploads) => {
      uploads.forEach((file) => {
        if (file.path) {
          paths.add(file.path);
        }
      });
    });
  }
  return [...paths];
}

async function cleanupUploadedFiles(req: ServerRequest): Promise<void> {
  const paths = collectUploadPaths(req as UploadRequest);
  if (paths.length === 0) {
    return;
  }
  const results = await Promise.allSettled(paths.map((filepath) => unlink(filepath)));
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      logger.error('[restoreTenantContextFromReq] Failed to delete rejected upload:', {
        path: paths[index],
        error: result.reason,
      });
    }
  });
}

async function rejectRequestWithUploadCleanup(
  req: ServerRequest,
  res: Response,
  message: string,
): Promise<void> {
  await cleanupUploadedFiles(req);
  res.status(403).json({ error: message });
}

function rejectRequestWithUploadCleanupInContext(
  context: TenantContext,
  req: ServerRequest,
  res: Response,
  message: string,
): Promise<void> {
  const rejectRequest = () => rejectRequestWithUploadCleanup(req, res, message);
  if (!hasTenantContext(context)) {
    return rejectRequest();
  }
  return tenantStorage.run(context, rejectRequest);
}

/**
 * Re-enters tenant ALS from the server-resolved request tenant.
 *
 * Use this after middleware that may cross async stream boundaries (for example
 * multipart parsers) and before tenant-isolated model calls. The tenant source
 * is restricted to authenticated/resolved request fields, never form data.
 */
export function restoreTenantContextFromReq(
  req: ServerRequest,
  res: Response,
  next: NextFunction,
): void | Promise<void> {
  const tenantId = resolveRequestTenantId(req as RequestTenantSource);
  const context = buildTenantContext(req, tenantId);
  const resolvedTenantId = context.tenantId;

  if (!resolvedTenantId) {
    if (isStrict()) {
      return rejectRequestWithUploadCleanupInContext(
        context,
        req,
        res,
        'Tenant context required in strict isolation mode',
      );
    }
    runWithTenantContext(context, next);
    return;
  }

  if (resolvedTenantId === SYSTEM_TENANT_ID) {
    logger.warn('[restoreTenantContextFromReq] Rejected system tenant for request route', {
      path: req.path,
    });
    return rejectRequestWithUploadCleanup(req, res, SYSTEM_TENANT_REJECTION_MESSAGE);
  }

  const currentContext = tenantStorage.getStore();
  if (
    currentContext?.tenantId === context.tenantId &&
    currentContext?.userId === context.userId &&
    currentContext?.requestId === context.requestId &&
    sameNativeScope(currentContext?.nativeDataScope, context.nativeDataScope)
  ) {
    next();
    return;
  }

  return runWithTenantContext(context, next);
}
