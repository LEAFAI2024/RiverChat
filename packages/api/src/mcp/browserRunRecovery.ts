import { z } from 'zod';
import type {
  CapabilityExecutionContext,
  CapabilityHubPort,
  CapabilityOutcome,
} from './capabilityHub';
import type {
  CapabilityHubMCPComposition,
  BrowserRunCleanupRecovery,
} from './capabilityHubRuntime';
import type { CapabilityHubLocalSourceRegistration } from './capabilityHubLocalProvider';
import type { ParsedServerConfig } from '~/mcp/types';
import {
  isCapabilityHubBrowserConfig,
  selectCapabilityHubBinding,
  parseCleanupEvidence,
  isVerifiedCleanup,
} from './capabilityHubRuntime';
import {
  createCapabilitySourceIdentity,
  assertCapabilityBindingSource,
  CapabilityHubError,
} from './capabilityHub';
import { createBrowserRunLifecycleStop, createBrowserLifecycleStop } from './browserLifecycleStop';
import { createBrowserRunCleanupRecoveryReceipt } from './browserRunRecoveryReceipt';

const recoveryScope = z.object({
  runId: z.string().uuid(),
  requestId: z.string().uuid(),
  tenantId: z.string().min(1),
  actorId: z.string().min(1),
});
const cancellation = z.object({
  structuredContent: z.object({
    runCancellation: z.object({
      runId: z.string().uuid(),
      status: z.literal('cancelled_before_start'),
    }),
  }),
});
const activeSession = z.object({
  structuredContent: z.object({
    activeSession: z.object({ runId: z.string().uuid(), sessionId: z.string().uuid() }),
  }),
});
const closedSession = z.object({
  structuredContent: z.object({ runId: z.string().uuid(), sessionId: z.string().uuid() }),
});

/** Close-only recovery after API state loss. Never reconstruct an active Browser runtime. */
export function createBrowserRunRecovery(input: {
  composition: CapabilityHubMCPComposition;
  sources: ReadonlyArray<CapabilityHubLocalSourceRegistration & { serverName: string }>;
  resolveServerConfig: (serverName: string) => Promise<ParsedServerConfig | undefined>;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
  /** Server-only signer for the session returned by an owner-bound Engine run-stop. */
  issueSessionCleanup?: CapabilityHubPort['recoverBrowserSessionCleanup'];
}): BrowserRunCleanupRecovery {
  const { composition } = input;
  const sources = input.sources.map((source) => ({
    ...source,
    sourceIdentity: { ...source.sourceIdentity },
    bindings: source.bindings.map((binding) => ({
      ...binding,
      sourceIdentity: { ...binding.sourceIdentity },
    })),
  }));
  const allowedDomains = input.allowedDomains?.slice();
  const allowedAddresses = input.allowedAddresses?.slice();
  return async (owner) => {
    owner.signal.throwIfAborted();
    if (!recoveryScope.safeParse(owner).success || !composition.port.recoverBrowserRunCleanup)
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    // Disabling new Browser operations must not prevent cleanup of an existing owner session.
    const matches = sources.filter((source) => source.tenantId === owner.tenantId);
    if (matches.length !== 1) throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    const source = matches[0];
    const serverName = source.serverName;
    const resolvedConfig = await input.resolveServerConfig(serverName);
    if (!resolvedConfig || !isCapabilityHubBrowserConfig(resolvedConfig))
      throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    const config = Object.freeze({ ...resolvedConfig });
    const context: CapabilityExecutionContext = {
      requestId: owner.requestId,
      tenantId: owner.tenantId,
      actor: { kind: 'user', id: owner.actorId },
      runId: owner.runId,
      source: 'browser_ui',
      sessionLifetime: 'until_closed',
    };
    const signal = AbortSignal.any([owner.signal, composition.createCleanupSignal('completed')]);
    const control = { signal };
    const binding = selectCapabilityHubBinding(source.bindings, 'browser_close');
    if (!binding) throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    if (binding.sourceRef !== source.sourceRef || binding.sourceRevision !== source.sourceRevision)
      throw new CapabilityHubError('CAPABILITY_REVISION_MISMATCH');
    assertCapabilityBindingSource(
      binding,
      createCapabilitySourceIdentity({
        serverName,
        config,
        sourceRevision: source.sourceRevision,
        ownerId: source.sourceIdentity.ownerId,
      }),
    );
    const issued = await composition.port.recoverBrowserRunCleanup(
      context,
      {
        sourceRef: binding.sourceRef,
        sourceRevision: binding.sourceRevision,
      },
      control,
    );
    if (
      issued.cleanupRequired !== true ||
      !issued.cleanupRunLifecycleGrant ||
      !issued.cleanupAuthorizationId
    )
      throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
    const baseOutcome: CapabilityOutcome = {
      sourceRef: binding.sourceRef,
      authorizationId: issued.cleanupAuthorizationId,
      capabilityId: binding.id,
      action: 'close',
      decision: 'allow',
      outcome: 'cleanup_failure',
      safeCode: 'CAPABILITY_CLEANUP_FAILED',
    };
    let result: unknown;
    try {
      assertCapabilityBindingSource(
        binding,
        createCapabilitySourceIdentity({
          serverName,
          config,
          sourceRevision: source.sourceRevision,
          ownerId: source.sourceIdentity.ownerId,
        }),
      );
      result = await createBrowserRunLifecycleStop({
        config,
        runId: owner.runId,
        diagnosticId: owner.requestId,
        allowedDomains,
        allowedAddresses,
        includeActiveSession: input.issueSessionCleanup != null,
      })(issued.cleanupRunLifecycleGrant, signal);
      const active = activeSession.safeParse(result);
      if (active.success) {
        if (
          active.data.structuredContent.activeSession.runId !== owner.runId ||
          !input.issueSessionCleanup
        )
          throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        const sessionId = active.data.structuredContent.activeSession.sessionId;
        const sessionGrant = await input.issueSessionCleanup(
          context,
          {
            sourceRef: binding.sourceRef,
            sourceRevision: binding.sourceRevision,
            sessionId,
            cleanupAuthorizationId: issued.cleanupAuthorizationId,
          },
          control,
        );
        result = await createBrowserLifecycleStop({
          config,
          runId: owner.runId,
          sessionId,
          diagnosticId: owner.requestId,
          allowedDomains,
          allowedAddresses,
        })(sessionGrant.grant, signal);
      }
    } catch (cause) {
      await composition.port.recordOutcome(context, baseOutcome, control);
      throw cause;
    }
    const cleanup = parseCleanupEvidence(result);
    const cancelled = cancellation.safeParse(result);
    const verifiedCancellation =
      cancelled.success && cancelled.data.structuredContent.runCancellation.runId === owner.runId;
    const closed = closedSession.safeParse(result);
    const verifiedClose =
      isVerifiedCleanup(cleanup) &&
      closed.success &&
      closed.data.structuredContent.runId === owner.runId;
    if (verifiedCancellation) {
      await composition.port.recordOutcome(
        context,
        {
          ...baseOutcome,
          outcome: 'success',
          safeCode: undefined,
          runCancellation: { runId: owner.runId, status: 'cancelled_before_start' },
        },
        control,
      );
      return createBrowserRunCleanupRecoveryReceipt({
        status: 'cancelled_before_start',
        runId: owner.runId,
        tenantId: owner.tenantId,
        actorId: owner.actorId,
        sourceRef: binding.sourceRef,
        sourceRevision: binding.sourceRevision,
      });
    }
    if (!verifiedClose || !cleanup || !closed.success) {
      await composition.port.recordOutcome(context, baseOutcome, control);
      throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
    }
    await composition.port.recordOutcome(
      context,
      {
        ...baseOutcome,
        outcome: 'success',
        safeCode: undefined,
        cleanup,
      },
      control,
    );
    return createBrowserRunCleanupRecoveryReceipt({
      status: 'closed',
      runId: owner.runId,
      tenantId: owner.tenantId,
      actorId: owner.actorId,
      sourceRef: binding.sourceRef,
      sourceRevision: binding.sourceRevision,
      sessionId: closed.data.structuredContent.sessionId,
      cleanup,
    });
  };
}
