import { isDeepStrictEqual } from 'node:util';
import {
  capabilityExecutionDescriptorSchema,
  capabilityExecutionScopeSchema,
} from 'librechat-data-provider';
import type {
  CapabilityExecutionDescriptor,
  CapabilityRegistryEntry,
} from 'librechat-data-provider';
import type {
  CapabilityEmailSendAclAuthority,
  CapabilityEmailReadAclAuthority,
  CapabilityWhatsAppSendWorkEnrollmentInput,
  CapabilityWhatsAppSendPublicationAuthority,
  CapabilityWhatsAppSendAclAuthority,
  CapabilityWorkTransactionMethods,
} from './capabilityWorkTransaction';
import type {
  CapabilityOperationAuthority,
  CapabilityWorkAuthority,
  CapabilityWorkExecutionAuthority,
} from './capabilityWork';
import type { CapabilityRegistrationMethods } from './capabilityRegistry';
import {
  createCapabilityWorkTransactionMethods,
  initializeCapabilityWorkTransactionIndexes,
} from './capabilityWorkTransaction';
import {
  getNativeDataScope,
  getTenantId,
  getUserId,
  SYSTEM_TENANT_ID,
} from '../config/tenantContext';
import { createCapabilityRegistryMethods } from './capabilityRegistry';

type TransactionOptions = Parameters<typeof createCapabilityWorkTransactionMethods>[1];

export type CapabilityWorkSessionRuntimeLimits = Pick<
  TransactionOptions,
  'maxRuns' | 'maxOperations' | 'maxAttempts' | 'cleanupReserve'
>;

/** One request-bound source ACL authority plus shared source evidence; no callback is global. */
export type CapabilityWorkSessionRequestAuthorities =
  | {
      emailReadAclAuthority: CapabilityEmailReadAclAuthority;
      emailSendAclAuthority?: never;
      whatsAppSendAclAuthority?: never;
      executionAuthority: CapabilityWorkExecutionAuthority;
    }
  | {
      emailReadAclAuthority?: never;
      emailSendAclAuthority: CapabilityEmailSendAclAuthority;
      whatsAppSendAclAuthority?: never;
      executionAuthority: CapabilityWorkExecutionAuthority;
    }
  | {
      emailReadAclAuthority?: never;
      emailSendAclAuthority?: never;
      whatsAppSendAclAuthority: CapabilityWhatsAppSendAclAuthority;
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
  /** Source-authorized opt-in bootstrap; only missing exact WA send rows are created enabled. */
  ensureWhatsAppSendPilotRegistration(
    input: CapabilityWhatsAppSendWorkEnrollmentInput & {
      publicationAuthority: CapabilityWhatsAppSendPublicationAuthority;
    },
  ): Promise<CapabilityRegistryEntry>;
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
 * Creates a Mongo-backed composition for Email read/send and WhatsApp send WorkSession slices. Work
 * and operation bindings for enrolled runs are resolved from the persisted ledger inside the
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
  const whatsAppSendPilot = {
    capabilityId: 'rc.whatsapp.message.send',
    revision: '1',
    operation: 'send',
    effect: 'write',
    executionRole: 'normal',
    sourceKind: 'api',
    sourceRef: 'whatsapp_assigned_company_line',
    sourceRevision: 'whatsapp-assigned-line-worksession-v2',
    toolName: 'leaf_company_whatsapp_send',
  } as const;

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
    async ensureWhatsAppSendPilotRegistration(input) {
      const parsedScope = capabilityExecutionScopeSchema.safeParse({
        tenantId: input.tenantId,
        userId: input.userId,
        nativeDataScope: input.nativeDataScope,
        conversationId: input.conversationId,
        runId: input.runId,
      });
      const descriptorResult = capabilityExecutionDescriptorSchema.safeParse(input.descriptor);
      if (
        !parsedScope.success ||
        !descriptorResult.success ||
        !Array.isArray(input.agentIds) ||
        input.agentIds.length < 1 ||
        input.agentIds.length > 128
      )
        throw new Error('CAPABILITY_WHATSAPP_SEND_REGISTRATION_MISMATCH');
      const descriptor = descriptorResult.data;
      if (
        descriptor.capabilityId !== whatsAppSendPilot.capabilityId ||
        descriptor.revision !== whatsAppSendPilot.revision ||
        descriptor.operation !== whatsAppSendPilot.operation ||
        descriptor.effect !== whatsAppSendPilot.effect ||
        descriptor.executionRole !== whatsAppSendPilot.executionRole ||
        descriptor.sourceKind !== whatsAppSendPilot.sourceKind ||
        descriptor.sourceRef !== whatsAppSendPilot.sourceRef ||
        descriptor.sourceRevision !== whatsAppSendPilot.sourceRevision ||
        descriptor.toolName !== whatsAppSendPilot.toolName
      )
        throw new Error('CAPABILITY_WHATSAPP_SEND_REGISTRATION_MISMATCH');
      const scope = parsedScope.data;
      if (
        scope.tenantId === SYSTEM_TENANT_ID ||
        scope.tenantId !== getTenantId() ||
        scope.userId !== getUserId() ||
        !isDeepStrictEqual(scope.nativeDataScope, getNativeDataScope())
      )
        throw new Error('CAPABILITY_EXECUTION_SCOPE_INVALID');
      const agentIds = input.agentIds
        .map((agentId) => capabilityExecutionScopeSchema.shape.userId.parse(agentId))
        .sort((a, b) => {
          if (a < b) return -1;
          if (a > b) return 1;
          return 0;
        });
      if (new Set(agentIds).size !== agentIds.length)
        throw new Error('CAPABILITY_WHATSAPP_SEND_REGISTRATION_MISMATCH');
      if (typeof input.publicationAuthority?.authorizePublication !== 'function')
        throw new Error('CAPABILITY_WORK_AUTHORITY_UNAVAILABLE');
      const authorization = await input.publicationAuthority.authorizePublication({
        scope,
        agentIds,
        descriptor,
      });
      if (!authorization.ok) throw new Error(authorization.error.code);
      if (authorization.value !== true) throw new Error('CAPABILITY_DISPATCH_DENIED');

      await initializeIndexes();
      const key = { capabilityId: descriptor.capabilityId, operation: descriptor.operation };
      const current = await registry.readRegistryEntry(scope.tenantId, key);
      if (current === null) {
        await registry.publishRegistration({
          tenantId: scope.tenantId,
          descriptor,
          enabled: true,
          expectedVersion: null,
        });
      }
      const entry = await registry.readRegistryEntry(scope.tenantId, key);
      if (!entry || !isDeepStrictEqual(entry.descriptor, descriptor))
        throw new Error('CAPABILITY_WHATSAPP_SEND_REGISTRATION_MISMATCH');
      // An existing disabled row is deliberately preserved and returned as disabled. Callers
      // must require enabled=true before mount/enrollment.
      return entry;
    },
    async createRequestStore(authorities) {
      const hasEmailReadAuthority =
        typeof authorities?.emailReadAclAuthority?.resolve === 'function';
      const hasEmailSendAuthority =
        typeof authorities?.emailSendAclAuthority?.resolve === 'function';
      const hasWhatsAppSendAuthority =
        typeof authorities?.whatsAppSendAclAuthority?.resolve === 'function';
      const authorityCount =
        Number(hasEmailReadAuthority) +
        Number(hasEmailSendAuthority) +
        Number(hasWhatsAppSendAuthority);
      if (
        authorityCount !== 1 ||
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
        emailSendAclAuthority: authorities.emailSendAclAuthority,
        whatsAppSendAclAuthority: authorities.whatsAppSendAclAuthority,
      });
      // The index initializer is memoized by the connected Mongo Db; this only marks this
      // request-scoped method set ready and performs no per-request index creation.
      await store.initializeIndexes();
      return store;
    },
  };
}
