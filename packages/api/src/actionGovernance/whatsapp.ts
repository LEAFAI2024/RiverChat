import { actionGovernanceConfigSchema } from 'librechat-data-provider';
import { WhatsAppActionOutbox, readWhatsAppReviewMode } from '@librechat/data-schemas';
import type { WhatsAppActionOutboxPool } from '@librechat/data-schemas';
import type { ActionGovernanceConfig } from 'librechat-data-provider';
import type { WhatsAppActionRun, WhatsAppActionGenerationPort } from './generation';
import type { ActionGovernanceDependencies } from './runtime';
import type { WhatsAppExecutionIdentity } from './execution';
import { readActionPlanMetadata, recoverWhatsAppActionPlans } from './recovery';
import { FoundationError } from '../leaf/foundation/types';
import { WhatsAppActionExecution } from './execution';
import { ActionDelivery } from './delivery';

export type { WhatsAppActionRun, WhatsAppActionGenerationPort } from './generation';

/** Reads trusted generation metadata to separate a live user-directed send from automation. */
export async function isBackgroundWhatsAppRun(
  generation: WhatsAppActionGenerationPort,
  identity: WhatsAppExecutionIdentity,
): Promise<boolean> {
  const job = await generation.getJobStore().getJob(identity.conversationId);
  if (
    !job ||
    job.streamId !== identity.conversationId ||
    job.createdAt !== identity.runEpoch ||
    job.userId !== identity.userId ||
    job.tenantId !== identity.generationTenantId ||
    job.conversationId !== identity.conversationId ||
    job.responseMessageId !== identity.assistantMessageId
  )
    throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
  return (
    job.scheduleId != null ||
    job.agentEventDeliveryKey != null ||
    job.agentEventInvocationKey != null ||
    job.agentEventDetachedActionProducerRequired === true
  );
}

/** No SQL access: safe to invoke while the assigned sender holds its transaction client. */
export async function assertWhatsAppActionRunReady(
  generation: WhatsAppActionGenerationPort,
  identity: WhatsAppExecutionIdentity,
): Promise<void> {
  const job = await generation.getJobStore().getJob(identity.conversationId);
  if (
    !job ||
    job.streamId !== identity.conversationId ||
    job.createdAt !== identity.runEpoch ||
    job.userId !== identity.userId ||
    job.tenantId !== identity.generationTenantId ||
    job.conversationId !== identity.conversationId ||
    job.responseMessageId !== identity.assistantMessageId ||
    job.whatsAppActionRun !== true
  )
    throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
  if (!['running', 'requires_action'].includes(job.status))
    throw new FoundationError('WHATSAPP_ACTION_CANCELLED');
}

/** Verifies the raw epoch-fenced write; a late marker must finish its audit before returning. */
export async function markWhatsAppActionRun(
  generation: WhatsAppActionGenerationPort,
  identity: WhatsAppExecutionIdentity,
  terminalHandler: (job: WhatsAppActionRun) => Promise<void>,
): Promise<void> {
  const read = () => generation.getJobStore().getJob(identity.conversationId);
  const validate = (job: WhatsAppActionRun | null) => {
    if (
      !job ||
      job.streamId !== identity.conversationId ||
      job.createdAt !== identity.runEpoch ||
      job.userId !== identity.userId ||
      job.tenantId !== identity.generationTenantId ||
      job.conversationId !== identity.conversationId ||
      job.responseMessageId !== identity.assistantMessageId
    )
      throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
    return job;
  };
  validate(await read());
  await generation.updateMetadata(
    identity.conversationId,
    { whatsAppActionRun: true },
    identity.runEpoch,
  );
  const current = validate(await read());
  if (current.whatsAppActionRun !== true)
    throw new FoundationError('WHATSAPP_ACTION_GENERATION_MISMATCH');
  if (!['running', 'requires_action'].includes(current.status)) {
    await terminalHandler(current);
    throw new FoundationError('WHATSAPP_ACTION_CANCELLED');
  }
}

export interface WhatsAppActionGovernance {
  execution: WhatsAppActionExecution;
  settings: () => Promise<ActionGovernanceConfig['whatsAppActions']>;
  ensureReady: () => Promise<void>;
  markRun: (identity: WhatsAppExecutionIdentity) => Promise<void>;
  assertRunReady: (identity: WhatsAppExecutionIdentity) => Promise<void>;
  isBackgroundRun: (identity: WhatsAppExecutionIdentity) => Promise<boolean>;
  terminalHandler: (job: WhatsAppActionRun) => Promise<void>;
  close: () => Promise<void>;
}

/** Owns only governance persistence and delivery. It cannot send or resume a WhatsApp message. */
export function createWhatsAppActionGovernance(options: {
  tenantId: string;
  pool: WhatsAppActionOutboxPool;
  dependencies: ActionGovernanceDependencies;
  generation: WhatsAppActionGenerationPort;
  ready: Promise<void>;
  reportFailure: (code: string) => void;
}): WhatsAppActionGovernance {
  const outbox = new WhatsAppActionOutbox(options.pool);
  const settings = async () =>
    actionGovernanceConfigSchema.parse(
      (await options.dependencies.loadConfig({ baseOnly: true })).config?.actionGovernance ?? {},
    ).whatsAppActions;
  const execution = new WhatsAppActionExecution({
    outbox,
    policies: options.dependencies.store,
    reviewMode: async (scope) => {
      const client = await options.pool.connect();
      try {
        return await readWhatsAppReviewMode(client, scope);
      } finally {
        client.release();
      }
    },
    lockReviewMode: (client, scope) => readWhatsAppReviewMode(client, scope, true),
    // An absent request scorer stays unscorable; never invent factor values.
    score: options.dependencies.assessWhatsAppAction ?? (async () => undefined),
    reportReviewDiagnostic: (reason) =>
      options.reportFailure(`WHATSAPP_ACTION_REVIEW_CHANGED_${reason.toUpperCase()}`),
    now: () => new Date().toISOString(),
  });
  const delivery = new ActionDelivery({
    outbox,
    append: (input) => options.dependencies.store.appendActionLogEvent(input),
    options: async () => {
      const config = await settings();
      return {
        batchSize: config.outboxBatchSize,
        leaseMs: config.outboxLeaseMs,
        retryDelayMs: config.outboxRetryDelayMs,
      };
    },
    reportFailure: options.reportFailure,
  });
  let initialization: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let recovery: Promise<void> | undefined;
  let recoveryCursor: string | undefined;
  let lastRecovery = 0;
  let stopped = false;
  const ensureStorage = async () => {
    if (stopped) throw new FoundationError('WHATSAPP_ACTION_STOPPED');
    initialization ??= options.ready.then(async () => {
      await outbox.bootstrap();
      const config = await settings();
      if (stopped) return;
      timer = setInterval(() => {
        void reconcile().catch(() => options.reportFailure('WHATSAPP_ACTION_LOG_DELIVERY_FAILED'));
      }, config.outboxFlushIntervalMs);
      timer.unref();
    });
    const current = initialization;
    try {
      await current;
    } catch (error) {
      if (initialization === current) initialization = undefined;
      throw error;
    }
  };
  const ensureReady = async () => {
    if (!(await settings()).enabled) throw new FoundationError('WHATSAPP_ACTION_DISABLED');
    await ensureStorage();
  };
  const terminalHandler = async (job: WhatsAppActionRun) => {
    if (job.whatsAppActionRun !== true) return;
    await ensureStorage();
    if (
      !job.conversationId ||
      !job.responseMessageId ||
      !['complete', 'error', 'aborted'].includes(job.status)
    )
      throw new FoundationError('WHATSAPP_ACTION_TERMINAL_INVALID');
    const events = await outbox.listRun({
      tenantId: options.tenantId,
      userId: job.userId,
      conversationId: job.conversationId,
      assistantMessageId: job.responseMessageId,
      runEpoch: job.createdAt,
    });
    for (const event of events.filter((item) => item.eventType === 'action_planned')) {
      if (!event.toolName || !event.executionEvidence)
        throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
      const parsed = readActionPlanMetadata(event.executionEvidence);
      if (!parsed.ok) {
        options.reportFailure(parsed.error.code);
        continue;
      }
      const evidence = parsed.value;
      if (
        evidence.agentId !== event.actorId ||
        evidence.generationTenantId !== (job.tenantId ?? null)
      )
        throw new FoundationError('WHATSAPP_ACTION_PLAN_INVALID');
      const plan = await execution.loadDurablePlan({
        tenantId: options.tenantId,
        nativeTenantId: evidence.nativeTenantId ?? undefined,
        generationTenantId: evidence.generationTenantId ?? undefined,
        userId: job.userId,
        conversationId: job.conversationId,
        assistantMessageId: job.responseMessageId,
        runEpoch: job.createdAt,
        toolCallId: evidence.toolCallId,
        toolName: event.toolName,
      });
      await execution.stopAction(
        plan,
        `Generation ended: ${job.status}`,
        job.status === 'aborted' ? 'cancelled' : 'blocked',
      );
    }
    await delivery.drain();
  };
  const recoverPlans = async () => {
    const config = await settings();
    if (recoveryCursor === undefined && Date.now() - lastRecovery < config.outboxRecoveryIntervalMs)
      return;
    const rows = await outbox.listUnfinishedPlans({
      tenantId: options.tenantId,
      afterId: recoveryCursor,
      limit: config.outboxBatchSize,
    });
    const recovered = await recoverWhatsAppActionPlans({
      tenantId: options.tenantId,
      plans: rows,
      generation: options.generation,
      settle: async (identity, reason, outcome) => {
        const plan = await execution.loadDurablePlan(identity);
        await execution.stopAction(plan, reason, outcome);
      },
    });
    if (recovered.unverified.length > 0)
      options.reportFailure('WHATSAPP_ACTION_PLAN_SCOPE_UNVERIFIED');
    if (rows.length > 0) recoveryCursor = rows[rows.length - 1].id;
    if (rows.length < config.outboxBatchSize) {
      recoveryCursor = undefined;
      lastRecovery = Date.now();
    }
  };
  const reconcile = (): Promise<void> => {
    if (recovery) return recovery;
    recovery = (async () => {
      await recoverPlans();
      await delivery.drain();
    })();
    const current = recovery;
    void current.then(
      () => {
        if (recovery === current) recovery = undefined;
      },
      () => {
        if (recovery === current) recovery = undefined;
      },
    );
    return current;
  };
  const markRun = async (identity: WhatsAppExecutionIdentity) => {
    await ensureReady();
    await markWhatsAppActionRun(options.generation, identity, terminalHandler);
  };
  const startup = options.ready.then(async () => {
    if ((await settings()).enabled) await ensureReady();
  });
  void startup.catch(() => options.reportFailure('WHATSAPP_ACTION_INITIALIZATION_FAILED'));
  return {
    execution,
    settings,
    ensureReady,
    markRun,
    assertRunReady: (identity: WhatsAppExecutionIdentity) =>
      assertWhatsAppActionRunReady(options.generation, identity),
    isBackgroundRun: (identity: WhatsAppExecutionIdentity) =>
      isBackgroundWhatsAppRun(options.generation, identity),
    terminalHandler,
    close: async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      await startup.catch(() => undefined);
      await initialization?.catch(() => undefined);
      await recovery?.catch(() => undefined);
      await delivery.close();
    },
  };
}
