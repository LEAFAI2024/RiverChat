import { z } from 'zod';

const identity: z.ZodType<string> = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));

export interface CapabilityModule {
  moduleId: string;
  name: string;
  description: string;
  enabled: boolean;
  revision: string;
}
export interface CapabilityCatalogDescriptor {
  moduleId: string;
  sourceKind: 'mcp' | 'api';
  sourceRef: string;
  name: string;
  callRef: string;
  category: string;
  keywords: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  enabled: boolean;
  revision: string;
}
export interface CapabilityCatalogQuery {
  moduleId?: string;
  category?: string;
  keyword?: string;
  after?: string;
  limit: number;
}
export interface CapabilityCatalogKey {
  sourceKind: 'mcp' | 'api';
  sourceRef: string;
  name: string;
}

/** Metadata supplied by the authenticated capability source. */
export const capabilityModuleIdSchema: z.ZodType<string> = identity;
export const capabilityModuleSchema: z.ZodType<CapabilityModule> = z
  .object({
    moduleId: identity,
    name: identity,
    description: z.string().trim().min(1).max(1024),
    enabled: z.boolean(),
    revision: identity,
  })
  .strict();

export const capabilityCatalogDescriptorSchema: z.ZodType<CapabilityCatalogDescriptor> = z
  .object({
    moduleId: identity,
    sourceKind: z.enum(['mcp', 'api']),
    sourceRef: identity,
    name: identity,
    callRef: identity,
    category: identity,
    keywords: z.array(identity).max(32),
    description: z.string().trim().min(1).max(1024),
    inputSchema: z.record(z.unknown()),
    outputSchema: z.record(z.unknown()).optional(),
    enabled: z.boolean(),
    revision: identity,
  })
  .strict();

export const capabilityCatalogQuerySchema: z.ZodType<CapabilityCatalogQuery> = z
  .object({
    moduleId: identity.optional(),
    category: identity.optional(),
    keyword: identity.optional(),
    after: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    limit: z.number().int().min(1).max(100),
  })
  .strict();

export const capabilityCatalogKeySchema: z.ZodType<CapabilityCatalogKey> = z
  .object({
    sourceKind: z.enum(['mcp', 'api']),
    sourceRef: identity,
    name: identity,
  })
  .strict();
export const capabilityCatalogLookupSchema: z.ZodType<{ keys: CapabilityCatalogKey[] }> = z
  .object({
    keys: z.array(capabilityCatalogKeySchema).min(1).max(100),
  })
  .strict();

export interface CapabilityCatalogEntry {
  descriptor: CapabilityCatalogDescriptor;
  version: number;
}
export interface CapabilityCatalogPage {
  entries: CapabilityCatalogEntry[];
  next: string | null;
}
export interface CapabilityModuleEntry {
  module: CapabilityModule;
  version: number;
}
