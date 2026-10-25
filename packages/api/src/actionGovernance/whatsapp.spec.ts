import { actionGovernanceConfigSchema } from 'librechat-data-provider';
import type { WhatsAppActionRun, WhatsAppActionGenerationPort } from './whatsapp';
import type { WhatsAppExecutionIdentity } from './execution';
import {
  assertWhatsAppActionRunReady,
  createWhatsAppActionGovernance,
  markWhatsAppActionRun,
} from './whatsapp';

const identity: WhatsAppExecutionIdentity = {
  tenantId: 'tenant',
  nativeTenantId: 'tenant',
  generationTenantId: 'tenant',
  userId: 'owner',
  conversationId: 'conversation',
  assistantMessageId: 'response',
  runEpoch: 1000,
  toolCallId: 'call',
  toolName: 'leaf_company_whatsapp_messages',
  agentId: 'agent',
};
function setup() {
  const job: WhatsAppActionRun = {
    streamId: identity.conversationId,
    conversationId: identity.conversationId,
    userId: identity.userId,
    tenantId: identity.tenantId,
    responseMessageId: identity.assistantMessageId,
    createdAt: identity.runEpoch,
    status: 'running',
  };
  const generation: WhatsAppActionGenerationPort = {
    getJobStore: () => ({ getJob: async () => job }),
    updateMetadata: jest.fn(async (_id, metadata) => {
      Object.assign(job, metadata);
    }),
  };
  const terminal = jest.fn(async () => undefined);
  return { job, generation, terminal };
}
it('verifies the raw persisted marker and generation identity before permitting execution', async () => {
  const { job, generation, terminal } = setup();
  await markWhatsAppActionRun(generation, identity, terminal);
  expect(job.whatsAppActionRun).toBe(true);
  expect(terminal).not.toHaveBeenCalled();
});

it('checks current generation before dispatch without another marker or SQL dependency', async () => {
  const { job, generation } = setup();
  job.whatsAppActionRun = true;
  await expect(assertWhatsAppActionRunReady(generation, identity)).resolves.toBeUndefined();
  expect(generation.updateMetadata).not.toHaveBeenCalled();
  job.status = 'aborted';
  await expect(assertWhatsAppActionRunReady(generation, identity)).rejects.toMatchObject({
    code: 'WHATSAPP_ACTION_CANCELLED',
  });
  job.status = 'running';
  job.createdAt++;
  await expect(assertWhatsAppActionRunReady(generation, identity)).rejects.toMatchObject({
    code: 'WHATSAPP_ACTION_GENERATION_MISMATCH',
  });
});
it.each(['userId', 'tenantId', 'conversationId', 'responseMessageId'] as const)(
  'rejects a different %s before writing',
  async (field) => {
    const { job, generation, terminal } = setup();
    job[field] = 'different';
    await expect(markWhatsAppActionRun(generation, identity, terminal)).rejects.toMatchObject({
      code: 'WHATSAPP_ACTION_GENERATION_MISMATCH',
    });
    expect(generation.updateMetadata).not.toHaveBeenCalled();
  },
);
it('does not mistake an unacknowledged marker write for durable admission', async () => {
  const { generation, terminal } = setup();
  jest.mocked(generation.updateMetadata).mockImplementation(async () => undefined);
  await expect(markWhatsAppActionRun(generation, identity, terminal)).rejects.toMatchObject({
    code: 'WHATSAPP_ACTION_GENERATION_MISMATCH',
  });
});
it('finishes late-terminal audit before refusing the cancelled generation', async () => {
  const { job, generation, terminal } = setup();
  jest.mocked(generation.updateMetadata).mockImplementation(async (_id, metadata) => {
    Object.assign(job, metadata);
    job.status = 'aborted';
  });
  await expect(markWhatsAppActionRun(generation, identity, terminal)).rejects.toMatchObject({
    code: 'WHATSAPP_ACTION_CANCELLED',
  });
  expect(terminal).toHaveBeenCalledWith(job);
});
it('surfaces a late-terminal audit outage instead of certifying cancellation as recorded', async () => {
  const { job, generation, terminal } = setup();
  job.status = 'aborted';
  terminal.mockRejectedValueOnce(new Error('synthetic audit outage'));
  await expect(markWhatsAppActionRun(generation, identity, terminal)).rejects.toThrow(
    'synthetic audit outage',
  );
});

it('retries a failed database initialization without duplicating the delivery timer', async () => {
  const { generation } = setup();
  const unavailable = async (): Promise<never> => {
    throw new Error('unexpected store call');
  };
  const config = actionGovernanceConfigSchema.parse({ whatsAppActions: { enabled: true } });
  const query = jest.fn(async () => ({ rows: [], rowCount: 0 }));
  const connect = jest.fn(async () => ({ query, release: jest.fn() }));
  connect.mockRejectedValueOnce(new Error('synthetic database unavailable'));
  const failures: string[] = [];
  let reportFailure!: () => void;
  const failed = new Promise<void>((resolve) => {
    reportFailure = resolve;
  });
  const interval = jest.spyOn(global, 'setInterval');
  const clear = jest.spyOn(global, 'clearInterval');
  const runtime = createWhatsAppActionGovernance({
    tenantId: 'tenant',
    pool: { connect },
    generation,
    ready: Promise.resolve(),
    dependencies: {
      loadConfig: async () => ({ config: { actionGovernance: config } }),
      store: {
        appendActionLogEvent: unavailable,
        listActionLogEvents: unavailable,
        listActionPolicies: unavailable,
        getActionPoliciesForScopes: unavailable,
        saveActionPolicy: unavailable,
        listActionPolicyVersions: unavailable,
      },
    },
    reportFailure: (code) => {
      failures.push(code);
      reportFailure();
    },
  });
  try {
    await failed;
    expect(failures).toEqual(['WHATSAPP_ACTION_INITIALIZATION_FAILED']);
    expect(interval).not.toHaveBeenCalled();
    await Promise.all([runtime.ensureReady(), runtime.ensureReady()]);
    await runtime.ensureReady();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(interval).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.close();
    expect(clear).toHaveBeenCalledTimes(1);
    interval.mockRestore();
    clear.mockRestore();
  }
});
