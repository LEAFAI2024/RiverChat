import { z } from 'zod';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import {
  capabilityExecutionDescriptorSchema,
  capabilityRegistryKeySchema,
  capabilityRegistryListSchema,
} from 'librechat-data-provider';
import type { RequestHandler } from 'express';
import type { CapabilityRegistryMethods } from '@librechat/data-schemas';
import type { RequestTenantSource } from '../middleware/tenant';
import { nativePrincipalGuard } from '../middleware/tenant';

type Request = Parameters<RequestHandler>[0];
type RegistryStore = CapabilityRegistryMethods;
type AdministrationAccess = { userId: string; ownerUserId: string; isOwner: boolean };
type RequestScope = { tenantId?: string; userId?: string };

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
const listQuery = z
  .object({
    limit: z.string().regex(/^[1-9]\d{0,3}$/).transform(Number),
    after: z.string().optional(),
    sourceRef: id.optional(),
    enabled: z.enum(['true', 'false']).optional(),
  })
  .strict();
const enabledInput = capabilityRegistryKeySchema
  .extend({
    enabled: z.boolean(),
    expectedVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1),
    expectedDescriptor: capabilityExecutionDescriptorSchema,
  })
  .strict();

export interface CapabilityRegistryAdminRouterOptions {
  requireJwtAuth: RequestHandler;
  currentScope(): RequestScope | undefined;
  readAdministrationAccess(userId: string): Promise<AdministrationAccess>;
  resolveRegistry(request: Request): RegistryStore | undefined;
  reportUnavailable(): void;
}

function requestId(request: Request): string {
  const candidate = (request as Request & { requestId?: unknown; id?: unknown }).requestId ??
    (request as Request & { id?: unknown }).id;
  return typeof candidate === 'string' && candidate.length > 0 && candidate.length <= 256
    ? candidate
    : randomUUID();
}

/** Tenant-owner-only read and CAS enable/disable access to the canonical Hub registry. */
export function createCapabilityRegistryAdminRouter(
  options: CapabilityRegistryAdminRouterOptions,
): ReturnType<typeof Router> {
  if (
    !options ||
    typeof options.requireJwtAuth !== 'function' ||
    typeof options.currentScope !== 'function' ||
    typeof options.readAdministrationAccess !== 'function' ||
    typeof options.resolveRegistry !== 'function' ||
    typeof options.reportUnavailable !== 'function'
  )
    throw new Error('CAPABILITY_REGISTRY_UNAVAILABLE');

  const router = Router();
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(options.requireJwtAuth);

  const withOwner = async (
    request: Request,
    response: Parameters<RequestHandler>[1],
    action: (input: {
      tenantId: string;
      userId: string;
      store: RegistryStore;
      requestId: string;
      check(): void;
    }) => Promise<void>,
  ): Promise<void> => {
    const actor = (request as Request & { user?: { id?: unknown } }).user?.id;
    const scope = options.currentScope();
    const unchanged = nativePrincipalGuard(request as RequestTenantSource);
    if (
      typeof actor !== 'string' ||
      actor.length !== 24 ||
      !/^[a-f\d]{24}$/i.test(actor) ||
      !scope ||
      typeof scope.tenantId !== 'string' ||
      scope.tenantId === SYSTEM_TENANT_ID ||
      scope.userId !== actor ||
      !unchanged()
    ) {
      response.status(403).json({ code: 'CAPABILITY_REGISTRY_FORBIDDEN' });
      return;
    }

    const context = Object.freeze({ tenantId: scope.tenantId, userId: actor });
    const check = () => {
      const current = options.currentScope();
      if (
        !unchanged() ||
        (request as Request & { user?: { id?: unknown } }).user?.id !== context.userId ||
        !current ||
        current.tenantId !== context.tenantId ||
        current.userId !== context.userId
      )
        throw new Error('CAPABILITY_REGISTRY_FORBIDDEN');
    };

    try {
      const access = await options.readAdministrationAccess(actor);
      check();
      if (
        access.isOwner !== true ||
        access.userId !== actor ||
        access.ownerUserId !== actor
      ) {
        response.status(403).json({ code: 'CAPABILITY_REGISTRY_FORBIDDEN' });
        return;
      }
      const store = options.resolveRegistry(request);
      if (!store) {
        response.status(503).json({ code: 'CAPABILITY_REGISTRY_UNAVAILABLE' });
        return;
      }
      check();
      await action({
        tenantId: context.tenantId,
        userId: actor,
        store,
        requestId: requestId(request),
        check,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'CAPABILITY_REGISTRY_FORBIDDEN') {
        if (!response.headersSent) response.status(403).json({ code: 'CAPABILITY_REGISTRY_FORBIDDEN' });
        return;
      }
      options.reportUnavailable();
      if (!response.headersSent)
        response.status(503).json({ code: 'CAPABILITY_REGISTRY_UNAVAILABLE' });
    }
  };

  router.get('/', async (request, response) => {
    const parsed = listQuery.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ code: 'CAPABILITY_REGISTRY_INPUT_INVALID' });
      return;
    }
    const input = capabilityRegistryListSchema.safeParse({
      limit: parsed.data.limit,
      ...(parsed.data.after === undefined ? {} : { after: parsed.data.after }),
      ...(parsed.data.sourceRef === undefined ? {} : { sourceRef: parsed.data.sourceRef }),
      ...(parsed.data.enabled === undefined ? {} : { enabled: parsed.data.enabled === 'true' }),
    });
    if (!input.success) {
      response.status(400).json({ code: 'CAPABILITY_REGISTRY_INPUT_INVALID' });
      return;
    }
    await withOwner(request, response, async ({ tenantId, store, check }) => {
      const result = await store.listRegistryEntries(tenantId, input.data);
      check();
      response.status(200).json(result);
    });
  });

  router.get('/entry', async (request, response) => {
    const key = capabilityRegistryKeySchema.safeParse(request.query);
    if (!key.success) {
      response.status(400).json({ code: 'CAPABILITY_REGISTRY_INPUT_INVALID' });
      return;
    }
    await withOwner(request, response, async ({ tenantId, store, check }) => {
      const entry = await store.readRegistryEntry(tenantId, key.data);
      check();
      if (!entry) {
        response.status(404).json({ code: 'CAPABILITY_REGISTRY_NOT_FOUND' });
        return;
      }
      response.status(200).json(entry);
    });
  });

  router.patch('/entry', async (request, response) => {
    const input = enabledInput.safeParse(request.body);
    if (!input.success) {
      response.status(400).json({ code: 'CAPABILITY_REGISTRY_INPUT_INVALID' });
      return;
    }
    await withOwner(request, response, async ({ tenantId, userId, store, requestId: idValue, check }) => {
      const result = await store.setRegistryEntryEnabled(tenantId, {
        capabilityId: input.data.capabilityId,
        operation: input.data.operation,
        enabled: input.data.enabled,
        expectedVersion: input.data.expectedVersion,
        expectedDescriptor: input.data.expectedDescriptor,
        actorUserId: userId,
        requestId: idValue,
      });
      check();
      if (!result.ok) {
        response.status(409).json({ code: result.error.code });
        return;
      }
      response.status(200).json(result.value);
    });
  });

  router.all('*', (_request, response) => {
    response.status(405).json({ code: 'METHOD_NOT_ALLOWED' });
  });
  return router;
}
