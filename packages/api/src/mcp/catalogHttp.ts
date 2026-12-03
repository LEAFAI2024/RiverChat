import { z } from 'zod';
import type {
  CapabilityCatalogEntry,
  CapabilityCatalogPage,
  CapabilityModuleEntry,
} from 'librechat-data-provider';
import type { RequestHandler } from 'express';
import type { RequestTenantSource } from '../middleware/tenant';
import type { CapabilityCatalogOptions } from './catalog';
import { nativePrincipalGuard } from '../middleware/tenant';
import { createCapabilityCatalogService } from './catalog';

type Request = Parameters<RequestHandler>[0];
type Context = { tenantId?: string; actorUserId: string };
type Outcome<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' } };
type ServiceResult =
  | {
      ok: true;
      value:
        | CapabilityCatalogEntry
        | CapabilityCatalogEntry[]
        | CapabilityCatalogPage
        | CapabilityModuleEntry
        | CapabilityModuleEntry[];
    }
  | {
      ok: false;
      error: { code: string };
    };
export interface CapabilityCatalogHttpOptions
  extends Omit<CapabilityCatalogOptions<Context>, 'authorize'> {
  /** Must verify JWT identity, authorize the action and establish matching DB scope before invoking execute. */
  withRequestContext<T>(
    request: Request,
    action: 'read' | 'manage',
    execute: (context: Context) => Promise<T>,
  ): Promise<Outcome<T>>;
  currentScope(): { tenantId?: string; userId?: string } | undefined;
  reportUnavailable(): void;
}
const listQuery = z
  .object({
    limit: z
      .string()
      .regex(/^[1-9]\d{0,2}$/)
      .transform(Number),
    category: z.string().optional(),
    moduleId: z.string().optional(),
    keyword: z.string().optional(),
    after: z.string().optional(),
  })
  .strict();
const statuses: Record<string, number> = {
  CAPABILITY_CATALOG_FORBIDDEN: 403,
  CAPABILITY_CATALOG_INPUT_INVALID: 400,
  CAPABILITY_CATALOG_SOURCE_UNAVAILABLE: 503,
  CAPABILITY_CATALOG_SOURCE_CHANGED: 409,
  CAPABILITY_CATALOG_VERSION_CONFLICT: 409,
  CAPABILITY_CATALOG_NOT_FOUND: 404,
  CAPABILITY_CATALOG_MODULE_NOT_FOUND: 404,
};

/** Mount behind the application's existing JWT middleware with real request/source authority. */
export function createCapabilityCatalogHttpHandlers(options: CapabilityCatalogHttpOptions): {
  list: RequestHandler;
  read: RequestHandler;
  lookup: RequestHandler;
  publish: RequestHandler;
  publishModule: RequestHandler;
  readModule: RequestHandler;
  listModules: RequestHandler;
} {
  const handler =
    (
      action:
        | 'list'
        | 'read'
        | 'lookup'
        | 'publish'
        | 'publishModule'
        | 'readModule'
        | 'listModules',
    ): RequestHandler =>
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const request = req as Request & { user?: { id?: string } };
      const principal = request.user;
      const originalUser = principal?.id;
      if (
        typeof originalUser !== 'string' ||
        originalUser.length !== 24 ||
        !/^[a-f\d]{24}$/i.test(originalUser)
      ) {
        res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' });
        return;
      }
      const unchanged = nativePrincipalGuard(req as RequestTenantSource);
      let parsed: { success: true; data: unknown } | { success: false } = {
        success: true,
        data: action === 'read' || action === 'readModule' ? req.query : req.body,
      };
      if (action === 'list') parsed = listQuery.safeParse(req.query);
      else if (action === 'listModules') parsed = z.object({}).strict().safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ code: 'CAPABILITY_CATALOG_INPUT_INVALID' });
        return;
      }
      try {
        const result = await options.withRequestContext<ServiceResult>(
          req,
          action === 'list' || action === 'lookup' ? 'read' : 'manage',
          async (context) => {
            if (
              context.actorUserId !== originalUser ||
              !unchanged() ||
              request.user?.id !== originalUser
            )
              return {
                ok: false as const,
                error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' as const },
              };
            const bound = Object.freeze({ ...context });
            const check = () => {
              const scope = options.currentScope();
              if (
                !unchanged() ||
                request.user?.id !== originalUser ||
                !scope ||
                scope.userId !== originalUser ||
                scope.tenantId !== bound.tenantId
              )
                throw new Error('CAPABILITY_CATALOG_SCOPE_INVALID');
            };
            check();
            const service = createCapabilityCatalogService<Context>({
              ...options,
              selectAvailable: async (candidate) => {
                const selection = await options.selectAvailable(candidate);
                check();
                return selection;
              },
              authorizeSource: async (candidate, descriptor) => {
                const source = await options.authorizeSource(candidate, descriptor);
                check();
                return source;
              },
              authorize: async (candidate) =>
                candidate === bound
                  ? { ok: true, value: bound }
                  : { ok: false, error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' } },
            });
            const response =
              action === 'listModules'
                ? await service.listModules(bound)
                : await service[action](bound, parsed.data);
            check();
            return response;
          },
        );
        const value = result.ok ? result.value : result;
        if (!value.ok) {
          const code = Object.prototype.hasOwnProperty.call(statuses, value.error.code)
            ? value.error.code
            : 'CAPABILITY_CATALOG_SOURCE_UNAVAILABLE';
          res.status(statuses[code]).json({ code });
          return;
        }
        res.status(200).json(value.value);
      } catch {
        options.reportUnavailable();
        res.status(503).json({ code: 'CAPABILITY_CATALOG_SOURCE_UNAVAILABLE' });
      }
    };
  return {
    list: handler('list'),
    read: handler('read'),
    lookup: handler('lookup'),
    publish: handler('publish'),
    publishModule: handler('publishModule'),
    readModule: handler('readModule'),
    listModules: handler('listModules'),
  };
}
