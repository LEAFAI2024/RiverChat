import Ajv from 'ajv';
import { z } from 'zod';
import Ajv2020 from 'ajv/dist/2020';
import {
  capabilityCatalogDescriptorSchema,
  capabilityCatalogQuerySchema,
  capabilityCatalogLookupSchema,
  capabilityModuleSchema,
} from 'librechat-data-provider';
import type {
  CapabilityCatalogDescriptor,
  CapabilityCatalogEntry,
  CapabilityCatalogPage,
  CapabilityModuleEntry,
} from 'librechat-data-provider';
import type { CapabilityCatalogKey, CapabilityCatalogMethods } from '@librechat/data-schemas';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
const sourceKey = z
  .object({ sourceKind: z.enum(['mcp', 'api']), sourceRef: id, name: id })
  .strict();
const publication = z
  .object({
    descriptor: capabilityCatalogDescriptorSchema,
    expectedVersion: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER - 1)
      .nullable(),
  })
  .strict();
const modulePublication = z
  .object({
    descriptor: capabilityModuleSchema,
    expectedVersion: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER - 1)
      .nullable(),
  })
  .strict();
type Context = { tenantId?: string; actorUserId: string };
const contextSchema: z.ZodType<Context> = z
  .object({ tenantId: id.optional(), actorUserId: id })
  .strict();
const draft7SchemaValidator = new Ajv({ strict: false, allErrors: false, validateSchema: true });
const draft2020SchemaValidator = new Ajv2020({
  strict: false,
  allErrors: false,
  validateSchema: true,
});
const draft7SchemaUri = 'http://json-schema.org/draft-07/schema#';
const draft2020SchemaUri = 'https://json-schema.org/draft/2020-12/schema';
function isSupportedJsonSchema(schema: Record<string, unknown>): boolean {
  const dialect = schema.$schema;
  if (dialect === undefined || dialect === draft2020SchemaUri) {
    return draft2020SchemaValidator.validateSchema(schema) === true;
  }
  if (dialect === draft7SchemaUri) {
    return draft7SchemaValidator.validateSchema(schema) === true;
  }
  return false;
}
type Failure = {
  ok: false;
  error: {
    code:
      | 'CAPABILITY_CATALOG_FORBIDDEN'
      | 'CAPABILITY_CATALOG_INPUT_INVALID'
      | 'CAPABILITY_CATALOG_SOURCE_UNAVAILABLE'
      | 'CAPABILITY_CATALOG_SOURCE_CHANGED'
      | 'CAPABILITY_CATALOG_VERSION_CONFLICT'
      | 'CAPABILITY_CATALOG_NOT_FOUND'
      | 'CAPABILITY_CATALOG_MODULE_NOT_FOUND';
  };
};
type Result<T> = { ok: true; value: T } | Failure;
const failed = (code: Failure['error']['code']): Failure => ({ ok: false, error: { code } });

/** The host verifies the authenticated caller and that they may manage the submitted source. */
export interface CapabilityCatalogOptions<Request> {
  store: CapabilityCatalogMethods;
  authorize(request: Request, action: 'read' | 'manage'): Promise<Result<Context>>;
  selectAvailable(context: Readonly<Context>): Promise<Result<readonly CapabilityCatalogKey[]>>;
  authorizeSource(
    context: Readonly<Context>,
    descriptor: Readonly<CapabilityCatalogDescriptor>,
  ): Promise<Result<true>>;
}
export interface CapabilityCatalogService<Request> {
  publishModule(request: Request, input: unknown): Promise<Result<CapabilityModuleEntry>>;
  readModule(request: Request, input: unknown): Promise<Result<CapabilityModuleEntry>>;
  listModules(request: Request): Promise<Result<CapabilityModuleEntry[]>>;
  read(request: Request, input: unknown): Promise<Result<CapabilityCatalogEntry>>;
  list(request: Request, input: unknown): Promise<Result<CapabilityCatalogPage>>;
  lookup(request: Request, input: unknown): Promise<Result<CapabilityCatalogEntry[]>>;
  publish(request: Request, input: unknown): Promise<Result<CapabilityCatalogEntry>>;
}
export function createCapabilityCatalogService<Request>(
  options: CapabilityCatalogOptions<Request>,
): CapabilityCatalogService<Request> {
  return {
    async publishModule(request: Request, input: unknown): Promise<Result<CapabilityModuleEntry>> {
      const actor = await options.authorize(request, 'manage');
      if (!actor.ok) return actor;
      const context = contextSchema.parse(actor.value);
      const parsed = modulePublication.safeParse(input);
      if (!parsed.success) return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      return options.store.publishModule(
        context.tenantId,
        context.actorUserId,
        parsed.data.descriptor,
        parsed.data.expectedVersion,
      );
    },
    async readModule(request: Request, input: unknown): Promise<Result<CapabilityModuleEntry>> {
      const actor = await options.authorize(request, 'manage');
      if (!actor.ok) return actor;
      const context = contextSchema.parse(actor.value);
      const parsed = z.object({ moduleId: id }).strict().safeParse(input);
      if (!parsed.success) return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      const found = await options.store.readModule(
        context.tenantId,
        context.actorUserId,
        parsed.data.moduleId,
      );
      return found ? { ok: true, value: found } : failed('CAPABILITY_CATALOG_MODULE_NOT_FOUND');
    },
    async listModules(request: Request): Promise<Result<CapabilityModuleEntry[]>> {
      const actor = await options.authorize(request, 'manage');
      if (!actor.ok) return actor;
      const context = contextSchema.parse(actor.value);
      return {
        ok: true,
        value: await options.store.listModules(context.tenantId, context.actorUserId),
      };
    },
    async read(request: Request, input: unknown): Promise<Result<CapabilityCatalogEntry>> {
      const actor = await options.authorize(request, 'manage');
      if (!actor.ok) return actor;
      const context = contextSchema.parse(actor.value);
      const key = sourceKey.safeParse(input);
      if (!key.success) return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      const found = await options.store.read(context.tenantId, context.actorUserId, key.data);
      return found ? { ok: true, value: found } : failed('CAPABILITY_CATALOG_NOT_FOUND');
    },
    async list(request: Request, input: unknown): Promise<Result<CapabilityCatalogPage>> {
      const actor = await options.authorize(request, 'read');
      if (!actor.ok) return actor;
      const context = contextSchema.parse(actor.value);
      const query = capabilityCatalogQuerySchema.safeParse(input);
      if (!query.success) return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      const selected = await options.selectAvailable(Object.freeze(context));
      if (!selected.ok) return selected;
      return {
        ok: true,
        value: await options.store.list(
          context.tenantId,
          context.actorUserId,
          query.data,
          selected.value,
        ),
      };
    },
    async lookup(request: Request, input: unknown): Promise<Result<CapabilityCatalogEntry[]>> {
      const actor = await options.authorize(request, 'read');
      if (!actor.ok) return actor;
      const context = contextSchema.parse(actor.value);
      const query = capabilityCatalogLookupSchema.safeParse(input);
      if (!query.success) return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      const selected = await options.selectAvailable(Object.freeze(context));
      if (!selected.ok) return selected;
      const allowed = new Set(
        selected.value.map((key) => JSON.stringify([key.sourceKind, key.sourceRef, key.name])),
      );
      const keys = query.data.keys.filter((key) =>
        allowed.has(JSON.stringify([key.sourceKind, key.sourceRef, key.name])),
      );
      return {
        ok: true,
        value: await options.store.readMany(context.tenantId, context.actorUserId, keys),
      };
    },
    async publish(request: Request, input: unknown): Promise<Result<CapabilityCatalogEntry>> {
      const actor = await options.authorize(request, 'manage');
      if (!actor.ok) return actor;
      const context = Object.freeze(contextSchema.parse(actor.value));
      const parsed = publication.safeParse(input);
      if (!parsed.success) return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      const { descriptor, expectedVersion } = parsed.data;
      if (Buffer.byteLength(JSON.stringify(descriptor), 'utf8') > 65_536)
        return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      try {
        if (
          !isSupportedJsonSchema(descriptor.inputSchema) ||
          (descriptor.outputSchema !== undefined && !isSupportedJsonSchema(descriptor.outputSchema))
        )
          return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      } catch {
        return failed('CAPABILITY_CATALOG_INPUT_INVALID');
      }
      const source = await options.authorizeSource(
        context,
        Object.freeze(structuredClone(descriptor)),
      );
      if (!source.ok) return source;
      if (source.value !== true) return failed('CAPABILITY_CATALOG_FORBIDDEN');
      const result = await options.store.publish(
        context.tenantId,
        context.actorUserId,
        descriptor,
        expectedVersion,
      );
      return result;
    },
  };
}
