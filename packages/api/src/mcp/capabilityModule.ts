import {
  capabilityExecutionDescriptorSchema,
  capabilityExecutionScopeSchema,
} from 'librechat-data-provider';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionScope,
  CapabilityRegistryEntry,
  CapabilityRegistryKey,
} from 'librechat-data-provider';
import type { WorkSessionAdapter } from './workSession';
import { sortCapabilityExecutionDescriptors } from './capabilityDescriptor';
import { matchesDescriptor } from './capabilityDescriptor';

export interface CapabilityModuleRegistrationStore {
  readRegistryEntry(
    tenantId: string,
    key: CapabilityRegistryKey,
  ): Promise<CapabilityRegistryEntry | null>;
  publishRegistration(input: {
    tenantId: string;
    descriptor: CapabilityExecutionDescriptor;
    enabled: boolean;
    expectedVersion: number | null;
  }): Promise<boolean>;
  getRegistration(
    tenantId: string,
    capabilityId: string,
    operation: string,
  ): Promise<Pick<CapabilityRegistryEntry, 'descriptor' | 'version'> | null>;
}

const validIdentity = (value: string): boolean =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !/\p{Cc}/u.test(value);

export interface CapabilityModuleContext {
  readonly tenantId: string;
  readonly requestId: string;
  readonly scope: CapabilityExecutionScope;
  /** Opaque server-owned request services; captured by adapters and never persisted or model-visible. */
  readonly requestServices: object;
}

export interface CapabilityModuleOperation {
  readonly descriptor: CapabilityExecutionDescriptor;
  /** Create request-scoped native authorization and dispatch closures. */
  createAdapter(context: CapabilityModuleContext): WorkSessionAdapter;
}

/** A server-loaded integration module. Its source identity must match every operation descriptor. */
export interface CapabilityModuleDefinition {
  readonly moduleId: string;
  readonly sourceKind: CapabilityExecutionDescriptor['sourceKind'];
  readonly sourceRef: string;
  readonly sourceRevision: string;
  readonly operations: readonly CapabilityModuleOperation[];
}

export type CapabilityModuleMountErrorCode =
  | 'CAPABILITY_MODULE_NOT_FOUND'
  | 'CAPABILITY_MODULE_REGISTRATION_UNAVAILABLE'
  | 'CAPABILITY_MODULE_REGISTRATION_MISMATCH'
  | 'CAPABILITY_MODULE_ADAPTER_MISMATCH';

export type CapabilityModuleMountResult =
  | {
      ok: true;
      moduleId: string;
      descriptors: CapabilityExecutionDescriptor[];
      adapters: WorkSessionAdapter[];
      registrationVersions: ReadonlyMap<string, number>;
    }
  | { ok: false; moduleId: string; error: { code: CapabilityModuleMountErrorCode } };

export type CapabilityModuleRegistrationResult =
  | {
      ok: true;
      moduleId: string;
      registrations: Array<Pick<CapabilityRegistryEntry, 'descriptor' | 'version' | 'enabled'>>;
    }
  | {
      ok: false;
      moduleId: string;
      error: {
        code:
          | 'CAPABILITY_MODULE_NOT_FOUND'
          | 'CAPABILITY_MODULE_SOURCE_CHANGED'
          | 'CAPABILITY_MODULE_REGISTRATION_UNAVAILABLE';
      };
    };

export type CapabilityModuleSummary = Pick<
  CapabilityModuleDefinition,
  'moduleId' | 'sourceKind' | 'sourceRef' | 'sourceRevision'
> & { descriptors: readonly CapabilityExecutionDescriptor[] };

export interface CapabilityModuleRegistry {
  /** Seeds missing tenant rows as disabled; registration never grants user enablement. */
  register(input: {
    moduleId: string;
    tenantId: string;
    registrations: Pick<
      CapabilityModuleRegistrationStore,
      'readRegistryEntry' | 'publishRegistration'
    >;
  }): Promise<CapabilityModuleRegistrationResult>;
  mount(input: {
    moduleId: string;
    tenantId: string;
    requestId: string;
    scope: CapabilityExecutionScope;
    requestServices: object;
    registrations: Pick<CapabilityModuleRegistrationStore, 'getRegistration'>;
  }): Promise<CapabilityModuleMountResult>;
  list(): readonly CapabilityModuleSummary[];
}

export { sortCapabilityExecutionDescriptors } from './capabilityDescriptor';

const operationKey = (descriptor: CapabilityExecutionDescriptor) =>
  JSON.stringify([descriptor.capabilityId, descriptor.operation]);

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function normalizeModule(module: CapabilityModuleDefinition): CapabilityModuleDefinition {
  if (
    !validIdentity(module.moduleId) ||
    !['mcp', 'api', 'local'].includes(module.sourceKind) ||
    !validIdentity(module.sourceRef) ||
    !validIdentity(module.sourceRevision) ||
    !Array.isArray(module.operations) ||
    module.operations.length === 0
  )
    throw new Error('CAPABILITY_MODULE_DEFINITION_INVALID');

  const operationKeys = new Set<string>();
  const toolNames = new Set<string>();
  const operations = module.operations
    .map((operation) => {
      const descriptor = capabilityExecutionDescriptorSchema.parse(operation.descriptor);
      if (
        descriptor.sourceKind !== module.sourceKind ||
        descriptor.sourceRef !== module.sourceRef ||
        descriptor.sourceRevision !== module.sourceRevision ||
        typeof operation.createAdapter !== 'function'
      )
        throw new Error('CAPABILITY_MODULE_DEFINITION_INVALID');
      const key = operationKey(descriptor);
      if (operationKeys.has(key) || toolNames.has(descriptor.toolName))
        throw new Error('CAPABILITY_MODULE_DUPLICATE_OPERATION');
      operationKeys.add(key);
      toolNames.add(descriptor.toolName);
      return Object.freeze({
        descriptor: Object.freeze(structuredClone(descriptor)),
        createAdapter: operation.createAdapter,
      });
    })
    .sort(
      (left, right) =>
        compareText(left.descriptor.toolName, right.descriptor.toolName) ||
        compareText(left.descriptor.capabilityId, right.descriptor.capabilityId) ||
        compareText(left.descriptor.operation, right.descriptor.operation),
    );

  return Object.freeze({
    moduleId: module.moduleId,
    sourceKind: module.sourceKind,
    sourceRef: module.sourceRef,
    sourceRevision: module.sourceRevision,
    operations: Object.freeze(operations),
  });
}

/**
 * Build a server-owned module mount table. Mounts are tenant/request scoped and only expose
 * adapters after the persistent registry returns an exact enabled descriptor readback.
 */
export function createCapabilityModuleRegistry(
  definitions: readonly CapabilityModuleDefinition[],
): CapabilityModuleRegistry {
  if (!Array.isArray(definitions) || definitions.length === 0)
    throw new Error('CAPABILITY_MODULE_DEFINITION_INVALID');

  const modules = new Map<string, CapabilityModuleDefinition>();
  const globalOperations = new Set<string>();
  const globalToolNames = new Set<string>();
  for (const input of definitions) {
    const module = normalizeModule(input);
    if (modules.has(module.moduleId)) throw new Error('CAPABILITY_MODULE_DUPLICATE_ID');
    for (const operation of module.operations) {
      const key = operationKey(operation.descriptor);
      if (globalOperations.has(key) || globalToolNames.has(operation.descriptor.toolName))
        throw new Error('CAPABILITY_MODULE_DUPLICATE_OPERATION');
      globalOperations.add(key);
      globalToolNames.add(operation.descriptor.toolName);
    }
    modules.set(module.moduleId, module);
  }

  return Object.freeze({
    list() {
      return Object.freeze(
        [...modules.values()]
          .sort((left, right) => compareText(left.moduleId, right.moduleId))
          .map(({ moduleId, sourceKind, sourceRef, sourceRevision, operations }) =>
            Object.freeze({
              moduleId,
              sourceKind,
              sourceRef,
              sourceRevision,
              descriptors: Object.freeze(
                sortCapabilityExecutionDescriptors(operations.map(({ descriptor }) => descriptor)),
              ),
            }),
          ),
      );
    },
    async register(input: {
      moduleId: string;
      tenantId: string;
      registrations: Pick<
        CapabilityModuleRegistrationStore,
        'readRegistryEntry' | 'publishRegistration'
      >;
    }): Promise<CapabilityModuleRegistrationResult> {
      const module = modules.get(input.moduleId);
      if (!module)
        return {
          ok: false,
          moduleId: input.moduleId,
          error: { code: 'CAPABILITY_MODULE_NOT_FOUND' },
        };
      if (!validIdentity(input.tenantId)) throw new Error('CAPABILITY_MODULE_CONTEXT_INVALID');

      const current = await Promise.all(
        module.operations.map(async ({ descriptor }) => ({
          descriptor,
          entry: await input.registrations.readRegistryEntry(input.tenantId, {
            capabilityId: descriptor.capabilityId,
            operation: descriptor.operation,
          }),
        })),
      );
      if (
        current.some(
          ({ descriptor, entry }) =>
            entry !== null && !matchesDescriptor(entry.descriptor, descriptor),
        )
      )
        return {
          ok: false,
          moduleId: module.moduleId,
          error: { code: 'CAPABILITY_MODULE_SOURCE_CHANGED' },
        };

      for (const { descriptor, entry } of current) {
        if (entry !== null) continue;
        await input.registrations.publishRegistration({
          tenantId: input.tenantId,
          descriptor,
          enabled: false,
          expectedVersion: null,
        });
      }

      const readback = await Promise.all(
        module.operations.map(async ({ descriptor }) =>
          input.registrations.readRegistryEntry(input.tenantId, {
            capabilityId: descriptor.capabilityId,
            operation: descriptor.operation,
          }),
        ),
      );
      if (readback.some((entry) => entry === null))
        return {
          ok: false,
          moduleId: module.moduleId,
          error: { code: 'CAPABILITY_MODULE_REGISTRATION_UNAVAILABLE' },
        };
      if (
        readback.some(
          (entry, index) =>
            entry !== null &&
            !matchesDescriptor(entry.descriptor, module.operations[index].descriptor),
        )
      )
        return {
          ok: false,
          moduleId: module.moduleId,
          error: { code: 'CAPABILITY_MODULE_SOURCE_CHANGED' },
        };

      return {
        ok: true,
        moduleId: module.moduleId,
        registrations: readback.map((entry) => ({
          descriptor: structuredClone(entry!.descriptor),
          version: entry!.version,
          enabled: entry!.enabled,
        })),
      };
    },
    async mount(input: {
      moduleId: string;
      tenantId: string;
      requestId: string;
      scope: CapabilityExecutionScope;
      requestServices: object;
      registrations: Pick<CapabilityModuleRegistrationStore, 'getRegistration'>;
    }): Promise<CapabilityModuleMountResult> {
      const module = modules.get(input.moduleId);
      if (!module)
        return {
          ok: false,
          moduleId: input.moduleId,
          error: { code: 'CAPABILITY_MODULE_NOT_FOUND' },
        };
      if (!validIdentity(input.requestId) || !validIdentity(input.tenantId))
        throw new Error('CAPABILITY_MODULE_CONTEXT_INVALID');
      const scope = capabilityExecutionScopeSchema.parse(input.scope);
      if (
        input.tenantId !== scope.tenantId ||
        input.requestServices === null ||
        typeof input.requestServices !== 'object' ||
        Array.isArray(input.requestServices)
      )
        throw new Error('CAPABILITY_MODULE_CONTEXT_INVALID');

      const versions = new Map<string, number>();
      const registrations = await Promise.all(
        module.operations.map(async (operation) => {
          const expected = operation.descriptor;
          const registration = await input.registrations.getRegistration(
            input.tenantId,
            expected.capabilityId,
            expected.operation,
          );
          return { operation, registration };
        }),
      );
      for (const { operation, registration } of registrations) {
        const expected = operation.descriptor;
        if (!registration)
          return {
            ok: false,
            moduleId: module.moduleId,
            error: { code: 'CAPABILITY_MODULE_REGISTRATION_UNAVAILABLE' },
          };
        if (!matchesDescriptor(registration.descriptor, expected))
          return {
            ok: false,
            moduleId: module.moduleId,
            error: { code: 'CAPABILITY_MODULE_REGISTRATION_MISMATCH' },
          };
        versions.set(operationKey(expected), registration.version);
      }

      const context: CapabilityModuleContext = Object.freeze({
        tenantId: input.tenantId,
        requestId: input.requestId,
        scope: Object.freeze(structuredClone(scope)),
        requestServices: input.requestServices,
      });
      const adapters = module.operations.map(({ descriptor, createAdapter }) => {
        const adapter = createAdapter(context);
        if (!matchesDescriptor(adapter.descriptor, descriptor))
          throw new Error('CAPABILITY_MODULE_ADAPTER_MISMATCH');
        return {
          descriptor,
          parse: adapter.parse.bind(adapter),
          authorize: adapter.authorize.bind(adapter),
          execute: adapter.execute.bind(adapter),
        };
      });

      return {
        ok: true,
        moduleId: module.moduleId,
        descriptors: sortCapabilityExecutionDescriptors(
          module.operations.map(({ descriptor }) => descriptor),
        ),
        adapters,
        registrationVersions: versions,
      };
    },
  });
}
