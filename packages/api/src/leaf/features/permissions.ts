import {
  Permissions,
  PermissionTypes,
  leafFeaturePermissionsSchema,
} from 'librechat-data-provider';
import type { LeafFeaturePermissionType, TLeafFeaturePermissions } from 'librechat-data-provider';
import type { Request, RequestHandler, Response } from 'express';
import type { IRole, IUser } from '@librechat/data-schemas';
import type { CheckAccessParams } from '../../middleware/access';
import { checkAccessWithRequestCache } from '../../middleware/access';
import { FoundationError } from '../foundation/types';

export type LeafFeature = LeafFeaturePermissionType;
export type LeafFeatureAction = 'READ' | 'CREATE' | 'UPDATE' | 'DELETE';
const actionPermissions: Record<
  LeafFeatureAction,
  Permissions.READ | Permissions.CREATE | Permissions.UPDATE | Permissions.DELETE
> = {
  READ: Permissions.READ,
  CREATE: Permissions.CREATE,
  UPDATE: Permissions.UPDATE,
  DELETE: Permissions.DELETE,
};
export interface LeafFeatureRequirement {
  feature: LeafFeature;
  actions: LeafFeatureAction[];
}
export interface LeafFeatureDependencies {
  getRoleByName?: CheckAccessParams['getRoleByName'];
  getRoleForRequest?: (req: Request, name: string) => Promise<IRole | null>;
}
type LeafFeatureRequest = Request & { user?: { id?: string; role?: string } };
export type LeafFeatureAuthorizer = (
  feature: LeafFeature,
  ...actions: LeafFeatureAction[]
) => Promise<void>;

export class LeafFeatureError extends FoundationError {
  constructor(
    code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

function roleLookupFailure(error: unknown): LeafFeatureError {
  if (error instanceof FoundationError && error.code === 'LEAF_ROLE_SCOPE_SESSION_INVALID') {
    return new LeafFeatureError('LEAF_ROLE_SCOPE_SESSION_INVALID', 401);
  }
  return new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503);
}

const requestRoles = new WeakMap<Request, Map<string, Promise<IRole>>>();
const authorizers = new WeakMap<Response, LeafFeatureAuthorizer>();

export function createLeafRequestAuth(requireAuth: RequestHandler): RequestHandler {
  const authenticated = new WeakMap<Request, object>();
  return (req, res, next) => {
    const leafRequest = req as LeafFeatureRequest;
    const user = leafRequest.user;
    if (user && authenticated.get(req) === user) return next();
    requireAuth(req, res, (error) => {
      if (error) return next(error);
      if (leafRequest.user) authenticated.set(req, leafRequest.user);
      next();
    });
  };
}

export function bindLeafFeatureAuthorizer(res: Response, authorize: LeafFeatureAuthorizer): void {
  authorizers.set(res, authorize);
}

export function getLeafFeatureAuthorizer(res: Response): LeafFeatureAuthorizer {
  return (
    authorizers.get(res) ??
    (async () => {
      throw new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503);
    })
  );
}

function requestRole(req: LeafFeatureRequest, deps: LeafFeatureDependencies): Promise<IRole> {
  const user = req.user;
  if (!user?.id || !user.role) throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
  const roleName = user.role;
  // Scoped lookups must revalidate the current session even on the same request.
  if (deps.getRoleForRequest) {
    return deps
      .getRoleForRequest(req, roleName)
      .then((role) => {
        if (!role) throw new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503);
        return role;
      })
      .catch((error: unknown) => {
        throw roleLookupFailure(error);
      });
  }
  let roles = requestRoles.get(req);
  if (!roles) {
    roles = new Map();
    requestRoles.set(req, roles);
  }
  const key = JSON.stringify([user.id, user.role]);
  let role = roles.get(key);
  if (!role) {
    role = (async () => {
      if (!deps.getRoleByName && !deps.getRoleForRequest)
        throw new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503);
      try {
        const read = deps.getRoleForRequest
          ? deps.getRoleForRequest(req, roleName)
          : deps.getRoleByName?.(roleName);
        if (!read) throw new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503);
        const result = await read;
        if (!result) throw new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503);
        return result;
      } catch (error) {
        throw roleLookupFailure(error);
      }
    })();
    roles.set(key, role);
  }
  return role;
}

export function createLeafFeatureAuthorizer(
  req: Request,
  deps: LeafFeatureDependencies,
): LeafFeatureAuthorizer {
  const leafRequest = req as LeafFeatureRequest;
  return async (feature, ...actions) => {
    const user = leafRequest.user;
    if (!user) throw new LeafFeatureError('LEAF_AUTH_REQUIRED', 401);
    if (
      feature === PermissionTypes.LEAF_EMAIL &&
      (actions.length === 0 || actions.some((action) => action !== 'READ'))
    )
      throw new LeafFeatureError('LEAF_FEATURE_NOT_AVAILABLE', 403);
    const role = await requestRole(leafRequest, deps);
    const permissions: Array<Permissions.USE | (typeof actionPermissions)[LeafFeatureAction]> = [
      Permissions.USE,
      ...actions.map((action) => actionPermissions[action]),
    ];
    const blocks = role.permissions as Partial<Record<LeafFeature, TLeafFeaturePermissions>>;
    const parsed = leafFeaturePermissionsSchema.safeParse(blocks?.[feature]);
    if (!parsed.success || permissions.some((permission) => parsed.data[permission] !== true))
      throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
    const allowed = await checkAccessWithRequestCache({
      req: leafRequest,
      user: user as IUser,
      permissionType: feature,
      permissions,
      getRoleByName: async () => role,
    });
    if (!allowed) throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
  };
}

export function leafFeatureAction(method: string, path: string): LeafFeatureAction {
  const route = path.toLowerCase().replace(/\/$/, '');
  // These entry routes require Email read access; their handlers separately enforce
  // owner, Project, CSRF and (for send) the one-use human-reviewed grant.
  if (
    (method === 'POST' &&
      [
        '/email/private/drafts/manual/review',
        '/email/private/drafts/manual/send',
        '/email/private/drafts/preview/review',
      ].includes(route)) ||
    (method === 'PATCH' && /^\/email\/private\/mailboxes\/[a-f0-9]{24}\/review-mode$/.test(route))
  )
    return 'READ';
  if (method === 'GET' || method === 'HEAD') return 'READ';
  if (method === 'PATCH' || method === 'PUT') return 'UPDATE';
  if (method === 'DELETE') return 'DELETE';
  if (method !== 'POST') throw new LeafFeatureError('LEAF_FEATURE_METHOD_DENIED', 403);
  if (
    route === '/email/private/source-references' ||
    route === '/email/private/source-detail' ||
    route === '/email/private/source-attachments' ||
    route === '/email/private/drafts/manual/receipts'
  )
    return 'READ';
  if (/(?:^|\/)(?:read|search|preview|forward-preview)$/.test(route)) return 'READ';
  if (/\/messages\/[^/]+\/media$/.test(route)) return 'READ';
  if (
    /(?:^|\/)(?:connect|disconnect|sync|start|session|close)$/.test(route) ||
    route === '/work/sync/captured-orders'
  )
    return 'UPDATE';
  return 'CREATE';
}

export function leafRouteRequirements(method: string, path: string): LeafFeatureRequirement[] {
  const route = path.toLowerCase().replace(/\/$/, '') || '/';
  if (method === 'POST' && route === '/contacts/personal/duplicate-check')
    return [{ feature: PermissionTypes.LEAF_CONTACTS, actions: ['READ'] }];
  if (
    (method === 'POST' && route === '/email/private/connect') ||
    (method === 'POST' && route === '/email/private/session-tickets') ||
    (method === 'GET' && route === '/email/private/mailboxes')
  ) {
    return [{ feature: PermissionTypes.LEAF_EMAIL, actions: ['READ'] }];
  }
  if (method === 'POST' && /^\/voice\/admission\/[^/]+\/close$/.test(route)) return [];
  let feature: LeafFeature;
  if (/^\/work-orders(?:\/|$)|^\/work\/orders(?:\/|$)|^\/work\/sync\/captured-orders$/.test(route))
    feature = PermissionTypes.LEAF_WORK_ORDERS;
  else if (/^\/work(?:\/|$)/.test(route)) feature = PermissionTypes.LEAF_TASKS;
  else if (/^\/whatsapp(?:\/|$)/.test(route)) feature = PermissionTypes.LEAF_WHATSAPP;
  else if (/^\/contacts(?:\/|$)/.test(route)) feature = PermissionTypes.LEAF_CONTACTS;
  else if (/^\/matters(?:\/|$)/.test(route)) feature = PermissionTypes.LEAF_MATTER;
  else if (/^\/calendar(?:\/|$)/.test(route)) feature = PermissionTypes.LEAF_CALENDAR;
  else if (/^\/email(?:\/|$)/.test(route)) feature = PermissionTypes.LEAF_EMAIL;
  else if (/^\/voice(?:\/|$)/.test(route)) feature = PermissionTypes.LEAF_VOICE;
  else return [];
  if (
    feature === PermissionTypes.LEAF_MATTER &&
    (!['GET', 'HEAD'].includes(method) ||
      !/^\/matters\/(?:project|personal)(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/.test(
        route,
      ))
  )
    throw new LeafFeatureError('LEAF_FEATURE_METHOD_DENIED', 403);
  const requirements: LeafFeatureRequirement[] = [
    { feature, actions: [leafFeatureAction(method, route)] },
  ];
  if (feature === PermissionTypes.LEAF_WHATSAPP && /\/contacts(?:\/|$)/.test(route))
    requirements.push({ feature: PermissionTypes.LEAF_CONTACTS, actions: ['READ'] });
  if (/^\/work\/orders(?:\/|$)|^\/work\/sync\/captured-orders$/.test(route))
    requirements.push({ feature: PermissionTypes.LEAF_TASKS, actions: ['READ'] });
  return requirements;
}

export async function authorizeLeafRemoteTool(
  authorize: LeafFeatureAuthorizer,
  remote: string,
): Promise<void> {
  if (remote === 'create_facility_booking' || remote === 'update_facility_booking') return;
  const requirements: Record<string, LeafFeatureRequirement> = {
    get_ai_tasks: { feature: PermissionTypes.LEAF_TASKS, actions: ['READ'] },
    get_ai_task_details: { feature: PermissionTypes.LEAF_TASKS, actions: ['READ'] },
    update_ai_task: { feature: PermissionTypes.LEAF_TASKS, actions: ['UPDATE'] },
    update_ai_subtask: { feature: PermissionTypes.LEAF_TASKS, actions: ['UPDATE'] },
    get_users_by_group: { feature: PermissionTypes.LEAF_CONTACTS, actions: ['READ'] },
    get_main_category: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['READ'] },
    get_feedback_category: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['READ'] },
    create_category: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['CREATE'] },
    update_category: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['UPDATE'] },
    get_vendors_by_group: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['READ'] },
    get_vendor_users_by_vendor: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['READ'] },
    get_work_orders: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['READ'] },
    create_work_order: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['CREATE'] },
    update_work_order: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['UPDATE'] },
    get_work_order_assignees: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['READ'] },
    assign_work_order_assignees: { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['UPDATE'] },
  };
  const requirement = requirements[remote];
  if (!requirement) throw new LeafFeatureError('LEAF_TOOL_FEATURE_POLICY_REQUIRED', 403);
  await authorize(requirement.feature, ...requirement.actions);
}

export function createLeafFeatureMiddleware(
  deps: LeafFeatureDependencies,
  feature: LeafFeature,
): RequestHandler {
  return async (req, res, next) => {
    try {
      await createLeafFeatureAuthorizer(req, deps)(
        feature,
        leafFeatureAction(req.method, req.path),
      );
      next();
    } catch (error) {
      sendLeafFeatureError(res, error);
    }
  };
}

export function createLeafFeatureRouteGate(
  requireAuth: RequestHandler,
  deps: LeafFeatureDependencies,
): RequestHandler {
  return (req, res, next) => {
    let requirements: LeafFeatureRequirement[];
    try {
      requirements = leafRouteRequirements(req.method, req.path);
    } catch (error) {
      sendLeafFeatureError(res, error);
      return;
    }
    if (requirements.length === 0) return next();
    requireAuth(req, res, (error) => {
      if (error) return next(error);
      const authorize = createLeafFeatureAuthorizer(req, deps);
      void Promise.all(requirements.map(({ feature, actions }) => authorize(feature, ...actions)))
        .then(() => next())
        .catch((failure) => sendLeafFeatureError(res, failure));
    });
  };
}

export function sendLeafFeatureError(res: Response, error: unknown): void {
  const failure =
    error instanceof LeafFeatureError
      ? error
      : new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503);
  res.status(failure.status).json({
    success: false,
    error_code: failure.code,
    code: failure.code,
    write_allowed: false,
  });
}
