import { isDeepStrictEqual } from 'node:util';
import { capabilityExecutionDescriptorSchema } from 'librechat-data-provider';
import type {
  CapabilityExecutionDescriptor,
  CapabilityRegistryEntry,
} from 'librechat-data-provider';
import type {
  CapabilityOperationAuthority,
  CapabilityWorkAuthority,
  CapabilityWorkExecutionAuthority,
} from './capabilityWork';
import type {
  CapabilityEmailReadAclAuthority,
  CapabilityWorkTransactionMethods,
} from './capabilityWorkTransaction';
import type { CapabilityRegistrationMethods } from './capabilityRegistry';
import {
  createCapabilityWorkTransactionMethods,
  initializeCapabilityWorkTransactionIndexes,
} from './capabilityWorkTransaction';
import { createCapabilityRegistryMethods } from './capabilityRegistry';

type TransactionOptions = Parameters<typeof createCapabilityWorkTransactionMethods>[1];

export type CapabilityWorkSessionRuntimeLimits = Pick<
  TransactionOptions,
  'maxRuns' | 'maxOperations' | 'maxAttempts' | 'cleanupReserve'
>;

/** Request-bound source authorities. No identity or evidence callback is process-global. */
export type CapabilityWorkSessionRequestAuthorities = {
  emailReadAclAuthority: CapabilityEmailReadAclAuthority;
  executionAuthority: CapabilityWorkExecutionAuthority;
};

export interface CapabilityWorkSessionRuntime {
  /** The single canonical Mongo registration table used by publication and dispatch readback. */
  readonly registry: CapabilityRegistrationMethods;
  /** Run once during API startup after Mongo connects; replica-set support is required. */
  initializeIndexes(): Promise<void>;
  /**
   * Source bootstrap for the Email read pilot only. Creates missing search/read registrations as
   * enabled; existing rows, including disabled rows, are preserved and returned unchanged.
   */
  ensureEmailReadPilotRegistrations(
    tenantId: string,
    descriptors: readonly CapabilityExecutionDescriptor[],
  ): Promise<CapabilityRegistryEntry[]>;
  /** A fresh method set captures only the current authenticated run's source authorities. */
  createRequestStore(
    authorities: CapabilityWorkSessionRequestAuthorities,
  ): Promise<CapabilityWorkTransactionMethods>;
}

function unavailableWorkAuthority(): CapabilityWorkAuthority {
  return {
    resolve: async () => ({
      ok: false,
      error: { code: 'CAPABILITY_WORK_BINDING_UNAVAILABLE' },
    }),
  };
}

function unavailableOperationAuthority(): CapabilityOperationAuthority {
  return {
    resolve: async () => ({
      ok: false,
      error: { code: 'CAPABILITY_WORK_BINDING_UNAVAILABLE' },
    }),
  };
}

/**
 * Creates a Mongo-backed composition for the current Email read WorkSession slice. Work and
 * operation bindings for enrolled Email runs are resolved from the persisted ledger inside the
 * transaction methods. Other source kinds remain fail-closed until they provide an explicit
 * persisted source authority. Callers must supply request-bound source ACL and evidence verifiers.
 */
export function createCapabilityWorkSessionRuntime(
  mongoose: typeof import('mongoose'),
  limits: CapabilityWorkSessionRuntimeLimits,
): CapabilityWorkSessionRuntime {
  const registry = createCapabilityRegistryMethods(mongoose);
  let indexInitialization: Promise<void> | undefined;
  const emailReadPilot = new Map<string, { operation: string; revision: string; toolName: string }>(
    [
      [
        'rc.email.message.search',
        { operation: 'search', revision: '4', toolName: 'leaf_private_email_search' },
      ],
      [
        'rc.email.message.read',
        { operation: 'read', revision: '3', toolName: 'leaf_private_email_message_read' },
      ],
    ] as const,
  );

  async function initializeIndexes(): Promise<void> {
    if (!indexInitialization) {
      const pending = Promise.all([
        registry.initializeIndexes(),
        initializeCapabilityWorkTransactionIndexes(mongoose),
      ]).then(() => undefined);
      indexInitialization = pending;
      try {
        await pending;
      } catch (error) {
        if (indexInitialization === pending) indexInitialization = undefined;
        throw error;
      }
      return;
    }
    await indexInitialization;
  }

  return {
    registry,
    initializeIndexes,
    async ensureEmailReadPilotRegistrations(tenantId, inputDescriptors) {
      if (!Array.isArray(inputDescriptors) || inputDescriptors.length !== emailReadPilot.size)
        throw new Error('CAPABILITY_EMAIL_READ_REGISTRATION_MISMATCH');

      const descriptors: CapabilityExecutionDescriptor[] = [];
      for (const input of inputDescriptors) {
        const parsed = capabilityExecutionDescriptorSchema.safeParse(input);
        if (!parsed.success) throw new Error('CAPABILITY_EMAIL_READ_REGISTRATION_MISMATCH');
        descriptors.push(parsed.data);
      }
      const seen = new Set<string>();
      for (const descriptor of descriptors) {
        const expected = emailReadPilot.get(descriptor.capabilityId);
        if (
          !expected ||
          seen.has(descriptor.capabilityId) ||
          descriptor.operation !== expected.operation ||
          descriptor.revision !== expected.revision ||
          descriptor.toolName !== expected.toolName ||
          descriptor.effect !== 'read' ||
          descriptor.executionRole !== 'normal' ||
          descriptor.sourceKind !== 'local' ||
          descriptor.sourceRef !== 'private-email:local' ||
          descriptor.sourceRevision !== 'email-capability-worksession-v2'
        )
          throw new Error('CAPABILITY_EMAIL_READ_REGISTRATION_MISMATCH');
        seen.add(descriptor.capabilityId);
      }

      await initializeIndexes();
      const entries: CapabilityRegistryEntry[] = [];
      for (const descriptor of descriptors) {
        const key = { capabilityId: descriptor.capabilityId, operation: descriptor.operation };
        const current = await registry.readRegistryEntry(tenantId, key);
        if (current === null) {
          await registry.publishRegistration({
            tenantId,
            descriptor,
            enabled: true,
            expectedVersion: null,
          });
        }

        // A concurrent writer may win the initial insert. Read back and validate its exact row;
        // never update an existing disabled or mismatched registration.
        const entry = await registry.readRegistryEntry(tenantId, key);
        if (!entry) throw new Error('CAPABILITY_EMAIL_READ_REGISTRATION_UNAVAILABLE');
        const registeredDescriptor = capabilityExecutionDescriptorSchema.safeParse(
          entry.descriptor,
        );
        if (
          !registeredDescriptor.success ||
          !isDeepStrictEqual(registeredDescriptor.data, descriptor)
        )
          throw new Error('CAPABILITY_EMAIL_READ_REGISTRATION_MISMATCH');
        entries.push(entry);
      }
      return entries;
    },
    async createRequestStore(authorities) {
      if (
        !authorities?.emailReadAclAuthority ||
        typeof authorities.emailReadAclAuthority.resolve !== 'function' ||
        !authorities.executionAuthority ||
        typeof authorities.executionAuthority.authorizeDispatch !== 'function' ||
        typeof authorities.executionAuthority.resolveOutcome !== 'function' ||
        typeof authorities.executionAuthority.resolveRawCompletion !== 'function'
      )
        throw new Error('CAPABILITY_WORK_AUTHORITY_UNAVAILABLE');
      await initializeIndexes();
      const store = createCapabilityWorkTransactionMethods(mongoose, {
        ...limits,
        ensureIndexes: initializeIndexes,
        // Email work/step identities are persisted and resolved by this transaction store.
        // These denials prevent the generic provider from inventing another source authority.
        authority: unavailableWorkAuthority(),
        operationAuthority: unavailableOperationAuthority(),
        executionAuthority: authorities.executionAuthority,
        emailReadAclAuthority: authorities.emailReadAclAuthority,
      });
      // The index initializer is memoized by the connected Mongo Db; this only marks this
      // request-scoped method set ready and performs no per-request index creation.
      await store.initializeIndexes();
      return store;
    },
  };
}
