import { getTenantId, logger } from '@librechat/data-schemas';
import {
  Permissions,
  EndpointURLs,
  EModelEndpoint,
  PermissionTypes,
  isAgentsEndpoint,
} from 'librechat-data-provider';
import type { NextFunction, Request as ServerRequest, Response as ServerResponse } from 'express';
import type { IRole, IUser } from '@librechat/data-schemas';

export function skipAgentCheck(req?: ServerRequest): boolean {
  if (!req || !req?.body?.endpoint) {
    return false;
  }

  if (req.method !== 'POST') {
    return false;
  }

  if (!req.originalUrl?.includes(EndpointURLs[EModelEndpoint.agents])) {
    return false;
  }
  return !isAgentsEndpoint(req.body.endpoint);
}

export interface CheckAccessParams {
  user: IUser;
  req?: ServerRequest;
  permissionType: PermissionTypes;
  permissions: Permissions[];
  bodyProps?: Record<Permissions, string[]>;
  checkObject?: object;
  /** If skipCheck function is provided and returns true, skip permission checking */
  skipCheck?: (req?: ServerRequest) => boolean;
  getRoleByName: (roleName: string, fieldsToSelect?: string | string[]) => Promise<IRole | null>;
}

export type CheckAccessWithRequestCacheParams = Omit<
  CheckAccessParams,
  'bodyProps' | 'checkObject' | 'skipCheck'
>;

type RoleReader = CheckAccessParams['getRoleByName'];
type RequestPermissionCache = WeakMap<RoleReader, Map<string, Promise<boolean>>>;
type RequestRoleCache = WeakMap<RoleReader, Map<string, Promise<IRole | null>>>;

const requestPermissionCacheKey = '__librechatRequestPermissionCache';
const requestRoleCacheKey = '__librechatRequestRoleCache';

function getRequestRoleCache(
  req: ServerRequest | undefined,
  reader: RoleReader,
): Map<string, Promise<IRole | null>> | null {
  if (!req) {
    return null;
  }

  const reqWithCache = req as ServerRequest & {
    [requestRoleCacheKey]?: RequestRoleCache;
  };

  if (!reqWithCache[requestRoleCacheKey]) {
    Object.defineProperty(reqWithCache, requestRoleCacheKey, {
      value: new WeakMap<RoleReader, Map<string, Promise<IRole | null>>>(),
      enumerable: false,
    });
  }

  const readers = reqWithCache[requestRoleCacheKey];
  if (!readers) return null;
  let cache = readers.get(reader);
  if (!cache) {
    cache = new Map();
    readers.set(reader, cache);
  }
  return cache;
}

async function getRoleForAccess({
  req,
  user,
  getRoleByName,
}: {
  req?: ServerRequest;
  user: IUser;
  getRoleByName: CheckAccessParams['getRoleByName'];
}): Promise<IRole | null> {
  const cache = getRequestRoleCache(req, getRoleByName);
  if (!cache || !user.id || !user.role) {
    return user.role ? await getRoleByName(user.role) : null;
  }

  const cacheKey = JSON.stringify([
    getTenantId(),
    user.id,
    user.role,
    user.tenantId,
    user.provider,
    user.idOnTheSource,
  ]);
  let cachedRole = cache.get(cacheKey);
  if (!cachedRole) {
    try {
      cachedRole = Promise.resolve(getRoleByName(user.role));
    } catch (error) {
      cachedRole = Promise.reject(error);
    }
    cachedRole = cachedRole.catch((error) => {
      cache.delete(cacheKey);
      throw error;
    });
    cache.set(cacheKey, cachedRole);
  }

  return await cachedRole;
}

function getRequestPermissionCache(
  req: ServerRequest | undefined,
  reader: RoleReader,
): Map<string, Promise<boolean>> | null {
  if (!req) {
    return null;
  }

  const reqWithCache = req as ServerRequest & {
    [requestPermissionCacheKey]?: RequestPermissionCache;
  };

  if (!reqWithCache[requestPermissionCacheKey]) {
    Object.defineProperty(reqWithCache, requestPermissionCacheKey, {
      value: new WeakMap<RoleReader, Map<string, Promise<boolean>>>(),
      enumerable: false,
    });
  }

  const readers = reqWithCache[requestPermissionCacheKey];
  if (!readers) return null;
  let cache = readers.get(reader);
  if (!cache) {
    cache = new Map();
    readers.set(reader, cache);
  }
  return cache;
}

function getRequestPermissionCacheKey({
  user,
  permissionType,
  permissions,
}: CheckAccessWithRequestCacheParams): string {
  return JSON.stringify([
    getTenantId(),
    permissionType,
    [...permissions].sort(),
    user.id,
    user.role,
    user.tenantId,
    user.provider,
    user.idOnTheSource,
  ]);
}

/**
 * Core function to check if a user has one or more required permissions
 * @param user - The user object
 * @param permissionType - The type of permission to check
 * @param permissions - The list of specific permissions to check
 * @param bodyProps - An optional object where keys are permissions and values are arrays of properties to check
 * @param checkObject - The object to check properties against
 * @param skipCheck - An optional function that takes the checkObject and returns true to skip permission checking
 * @returns Whether the user has the required permissions
 */
export const checkAccess = async ({
  req,
  user,
  permissionType,
  permissions,
  getRoleByName,
  bodyProps = {} as Record<Permissions, string[]>,
  checkObject = {},
  skipCheck,
}: CheckAccessParams): Promise<boolean> => {
  if (skipCheck && skipCheck(req)) {
    return true;
  }

  if (!user || !user.role) {
    return false;
  }

  const role = await getRoleForAccess({ req, user, getRoleByName });
  const permissionValue = role?.permissions?.[permissionType as keyof typeof role.permissions];
  if (role && role.permissions && permissionValue) {
    const hasAnyPermission = permissions.every((permission) => {
      if (permissionValue[permission as keyof typeof permissionValue]) {
        return true;
      }

      if (bodyProps[permission] && checkObject) {
        return bodyProps[permission].every((prop) =>
          Object.prototype.hasOwnProperty.call(checkObject, prop),
        );
      }

      return false;
    });

    return hasAnyPermission;
  }

  return false;
};

/**
 * Checks simple role permissions using a per-request promise cache.
 * Use this only for checks whose result is fully described by user, role, permission type, and permissions.
 */
export const checkAccessWithRequestCache = async (
  params: CheckAccessWithRequestCacheParams,
): Promise<boolean> => {
  if (!params.req || !params.user?.id || !params.user?.role) {
    return await checkAccess(params);
  }

  const cache = getRequestPermissionCache(params.req, params.getRoleByName);
  if (!cache) {
    return await checkAccess(params);
  }

  const cacheKey = getRequestPermissionCacheKey(params);
  let cachedCheck = cache.get(cacheKey);
  if (!cachedCheck) {
    cachedCheck = checkAccess(params).catch((error) => {
      cache.delete(cacheKey);
      throw error;
    });
    cache.set(cacheKey, cachedCheck);
  }

  return await cachedCheck;
};

/**
 * Middleware to check if a user has one or more required permissions, optionally based on `req.body` properties.
 * @param permissionType - The type of permission to check.
 * @param permissions - The list of specific permissions to check.
 * @param bodyProps - An optional object where keys are permissions and values are arrays of `req.body` properties to check.
 * @param skipCheck - An optional function that takes req.body and returns true to skip permission checking.
 * @param getRoleByName - A function to get the role by name.
 * @returns Express middleware function.
 */
export const generateCheckAccess = ({
  permissionType,
  permissions,
  bodyProps = {} as Record<Permissions, string[]>,
  skipCheck,
  getRoleByName,
}: {
  permissionType: PermissionTypes;
  permissions: Permissions[];
  bodyProps?: Record<Permissions, string[]>;
  skipCheck?: (req?: ServerRequest) => boolean;
  getRoleByName: (roleName: string, fieldsToSelect?: string | string[]) => Promise<IRole | null>;
}): ((req: ServerRequest, res: ServerResponse, next: NextFunction) => Promise<unknown>) => {
  return async (req, res, next) => {
    try {
      const hasAccess = await checkAccess({
        req,
        user: req.user as IUser,
        permissionType,
        permissions,
        bodyProps,
        checkObject: req.body,
        skipCheck,
        getRoleByName,
      });

      if (hasAccess) {
        return next();
      }

      logger.warn(
        `[${permissionType}] Forbidden: "${req.originalUrl}" - Insufficient permissions for User ${(req.user as IUser)?.id}: ${permissions.join(', ')}`,
      );
      return res.status(403).json({ message: 'Forbidden: Insufficient permissions' });
    } catch (error) {
      logger.error(error);
      return res.status(500).json({
        message: `Server error: ${error instanceof Error ? error.message : 'Unknown error'}`,
      });
    }
  };
};
