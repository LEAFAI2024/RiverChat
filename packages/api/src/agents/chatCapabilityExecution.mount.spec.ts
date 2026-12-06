import type {
  CapabilityExecutionDiagnosticEvent,
  CapabilityExecutionDiagnosticReporter,
} from '../actionGovernance/capabilityExecutionDiagnostic';
import { whatsappCapabilityModuleIdentity } from '../leaf/whatsapp/capabilityModule';
import { createAgentChatCapabilityExecution } from './chatCapabilityExecution';
import { bindNativeDataScope } from '../middleware/tenant';

jest.mock('./emailCapabilityExecution', () => ({
  createAgentEmailCapabilityExecution: jest.fn(async () => undefined),
  resolveAgentChatToolNames: jest.requireActual('./emailCapabilityExecution')
    .resolveAgentChatToolNames,
}));

function request() {
  const value = {
    headers: {},
    requestId: 'request-a',
    tenantId: 'tenant-a',
    user: { id: 'user-a', tenantId: 'tenant-a' },
  };
  bindNativeDataScope(value, { kind: 'tenant', tenantId: 'tenant-a' });
  return value;
}

function source() {
  return {
    identity: whatsappCapabilityModuleIdentity,
    createServices: jest.fn(
      (_maxResultChars: number, reportDiagnostic: CapabilityExecutionDiagnosticReporter) => ({
        authorizePublication: jest.fn(),
        authorizeGroup: jest.fn(),
        invoke: jest.fn(),
        withDispatchContext: jest.fn(),
        readEvidence: jest.fn(),
        reportDiagnostic,
        maxResultChars: 128,
      }),
    ),
    whatsAppSendAclAuthority: { resolve: jest.fn() },
    executionAuthority: { resolve: jest.fn() },
  };
}

type ChatRuntime = NonNullable<Parameters<typeof createAgentChatCapabilityExecution>[0]['runtime']>;

function runtime(registration: unknown, mountRegistration: unknown) {
  return {
    ensureWhatsAppSendPilotRegistration: jest.fn(async () => registration),
    registry: {
      getRegistration: jest.fn(async () => mountRegistration),
      readRegistryEntry: jest.fn(),
      publishRegistration: jest.fn(),
      listRegistrations: jest.fn(),
    },
    createRequestStore: jest.fn(async () => {
      throw new Error('STORE_NOT_REACHED_BEFORE_MOUNT_ASSERTION');
    }),
    initializeIndexes: jest.fn(),
    ensureEmailReadPilotRegistrations: jest.fn(),
  } as unknown as ChatRuntime;
}

function input(report: CapabilityExecutionDiagnosticReporter, capabilityRuntime: ChatRuntime) {
  const services = source();
  return {
    enabled: true,
    whatsAppSendPilotTenantId: 'tenant-a',
    request: request(),
    runId: 'run-a',
    conversationId: 'conversation-a',
    agents: [{ id: 'agent-a', tools: ['leaf_company_whatsapp_send'] }],
    runtime: capabilityRuntime,
    responseLocals: {
      leafCapabilityDiagnosticReporter: report,
      leafWhatsAppCapabilityMaxResultChars: 128,
      leafWhatsAppCapabilityRequestServices: services,
    },
  };
}

describe('WhatsApp module mount diagnostics', () => {
  const descriptor = whatsappCapabilityModuleIdentity.descriptor;
  const registration = { descriptor, version: 1, enabled: true };

  it('records an allowed module_mount before continuing to adapter selection', async () => {
    const report = jest.fn((_event: CapabilityExecutionDiagnosticEvent) => undefined);
    const capabilityRuntime = runtime(registration, registration);

    await expect(
      createAgentChatCapabilityExecution(input(report, capabilityRuntime)),
    ).rejects.toThrow('STORE_NOT_REACHED_BEFORE_MOUNT_ASSERTION');

    expect(report).toHaveBeenCalledWith({ stage: 'module_mount', outcome: 'allowed' });
    expect(report).not.toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'module_mount', outcome: 'denied' }),
    );
  });

  it('records a denied module_mount when exact registration readback is missing', async () => {
    const report = jest.fn((_event: CapabilityExecutionDiagnosticEvent) => undefined);
    const capabilityRuntime = runtime(registration, null);

    await expect(
      createAgentChatCapabilityExecution(input(report, capabilityRuntime)),
    ).rejects.toThrow('CAPABILITY_AUTHORITY_UNAVAILABLE');

    expect(report).toHaveBeenCalledWith({
      stage: 'module_mount',
      outcome: 'denied',
      reason: 'module_mount_failed',
    });
    expect(capabilityRuntime.createRequestStore).not.toHaveBeenCalled();
  });
});
