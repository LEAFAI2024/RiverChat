import type { CapabilityRegistryEntry } from 'librechat-data-provider';
import type { CapabilityModuleRegistrationStore } from '../../mcp/capabilityModule';
import type { WhatsAppCapabilityRequestServices } from './capabilityModule';
import {
  createWhatsAppCapabilityModuleDefinition,
  whatsappCapabilityModuleIdentity,
} from './capabilityModule';
import { createCapabilityModuleRegistry } from '../../mcp/capabilityModule';

const scope = {
  tenantId: 'identity-tenant',
  userId: 'user-a',
  runId: 'run-a',
  conversationId: 'conversation-a',
  nativeDataScope: { kind: 'tenant' as const, tenantId: 'native-tenant' },
};

function requestServices(): WhatsAppCapabilityRequestServices {
  return {
    authorizePublication: jest.fn(async () => null),
    authorizeGroup: jest.fn(async () => null),
    invoke: jest.fn(async () => ({ status: 'sent' as const, actionId: 'action-a' })),
    withDispatchContext: jest.fn(async ({ run }) => run()),
    readEvidence: jest.fn(async () => undefined),
    maxResultChars: 1000,
  };
}

function subject() {
  const definition = createWhatsAppCapabilityModuleDefinition(whatsappCapabilityModuleIdentity);
  const operation = definition.operations[0];
  const createAdapter = jest.fn(operation.createAdapter);
  const registry = createCapabilityModuleRegistry([
    { ...definition, operations: [{ ...operation, createAdapter }] },
  ]);
  return { definition, createAdapter, registry };
}

function registrationEntry(
  overrides: Partial<CapabilityRegistryEntry> = {},
): CapabilityRegistryEntry {
  return {
    descriptor: whatsappCapabilityModuleIdentity.descriptor,
    version: 1,
    enabled: true,
    ...overrides,
  };
}

describe('WhatsApp Capability Hub module registration and mount', () => {
  test('registers only a missing canonical send descriptor and leaves it disabled', async () => {
    const { registry, definition } = subject();
    let entry: CapabilityRegistryEntry | null = null;
    const registrations: Pick<
      CapabilityModuleRegistrationStore,
      'readRegistryEntry' | 'publishRegistration'
    > = {
      readRegistryEntry: jest.fn(async (_tenantId, _key) => entry),
      publishRegistration: jest.fn(async ({ descriptor, enabled }) => {
        entry = { descriptor, enabled, version: 1 };
        return true;
      }),
    };

    const result = await registry.register({
      moduleId: definition.moduleId,
      tenantId: scope.tenantId,
      registrations,
    });

    expect(result).toMatchObject({
      ok: true,
      moduleId: definition.moduleId,
      registrations: [
        {
          descriptor: whatsappCapabilityModuleIdentity.descriptor,
          version: 1,
          enabled: false,
        },
      ],
    });
    expect(registrations.publishRegistration).toHaveBeenCalledTimes(1);
    expect(registrations.publishRegistration).toHaveBeenCalledWith({
      tenantId: scope.tenantId,
      descriptor: whatsappCapabilityModuleIdentity.descriptor,
      enabled: false,
      expectedVersion: null,
    });
  });

  test('does not overwrite a registry row whose canonical descriptor changed', async () => {
    const { registry, definition } = subject();
    const changedDescriptor = {
      ...whatsappCapabilityModuleIdentity.descriptor,
      sourceRevision: 'other-source-revision',
    };
    const registrations: Pick<
      CapabilityModuleRegistrationStore,
      'readRegistryEntry' | 'publishRegistration'
    > = {
      readRegistryEntry: jest.fn(async () => registrationEntry({ descriptor: changedDescriptor })),
      publishRegistration: jest.fn(async () => true),
    };

    await expect(
      registry.register({
        moduleId: definition.moduleId,
        tenantId: scope.tenantId,
        registrations,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'CAPABILITY_MODULE_SOURCE_CHANGED' },
    });
    expect(registrations.publishRegistration).not.toHaveBeenCalled();
  });

  test('does not select or construct the WA adapter without exact registration readback', async () => {
    const { registry, definition, createAdapter } = subject();
    const registrations: Pick<CapabilityModuleRegistrationStore, 'getRegistration'> = {
      getRegistration: jest.fn(async () => null),
    };

    await expect(
      registry.mount({
        moduleId: definition.moduleId,
        tenantId: scope.tenantId,
        requestId: 'request-a',
        scope,
        requestServices: requestServices(),
        registrations,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'CAPABILITY_MODULE_REGISTRATION_UNAVAILABLE' },
    });
    expect(createAdapter).not.toHaveBeenCalled();
  });

  test('does not construct the WA adapter when readback has a different source revision', async () => {
    const { registry, definition, createAdapter } = subject();
    const registrations: Pick<CapabilityModuleRegistrationStore, 'getRegistration'> = {
      getRegistration: jest.fn(async () => ({
        descriptor: {
          ...whatsappCapabilityModuleIdentity.descriptor,
          sourceRevision: 'other-source-revision',
        },
        version: 3,
      })),
    };

    await expect(
      registry.mount({
        moduleId: definition.moduleId,
        tenantId: scope.tenantId,
        requestId: 'request-a',
        scope,
        requestServices: requestServices(),
        registrations,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'CAPABILITY_MODULE_REGISTRATION_MISMATCH' },
    });
    expect(createAdapter).not.toHaveBeenCalled();
  });

  test('selects a request-scoped WA adapter only after exact canonical readback', async () => {
    const { registry, definition, createAdapter } = subject();
    const registrations: Pick<CapabilityModuleRegistrationStore, 'getRegistration'> = {
      getRegistration: jest.fn(async () => ({
        descriptor: whatsappCapabilityModuleIdentity.descriptor,
        version: 7,
      })),
    };
    const services = requestServices();

    const result = await registry.mount({
      moduleId: definition.moduleId,
      tenantId: scope.tenantId,
      requestId: 'request-a',
      scope,
      requestServices: services,
      registrations,
    });

    expect(result).toMatchObject({
      ok: true,
      moduleId: definition.moduleId,
      descriptors: [whatsappCapabilityModuleIdentity.descriptor],
      registrationVersions: new Map([['["rc.whatsapp.message.send","send"]', 7]]),
    });
    expect(createAdapter).toHaveBeenCalledTimes(1);
    expect(createAdapter).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: scope.tenantId,
        requestId: 'request-a',
        scope,
        requestServices: services,
      }),
    );
  });
});
