import { z } from 'zod';
import type {
  CapabilityHubMCPComposition,
  BrowserRunCleanupRecovery,
} from './capabilityHubRuntime';
import type { CapabilityHubLocalSourceRegistration } from './capabilityHubLocalProvider';
import type { CapabilityExecutionContext, CapabilityOutcome } from './capabilityHub';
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
import { createBrowserRunLifecycleStop } from './browserLifecycleStop';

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

/** Close-only recovery after API state loss. Never reconstruct an active Browser runtime. */
export function createBrowserRunRecovery(input: {
  composition: CapabilityHubMCPComposition;
  sources: ReadonlyArray<CapabilityHubLocalSourceRegistration & { serverName: string }>;
  resolveServerConfig: (serverName: string) => Promise<ParsedServerConfig | undefined>;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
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
      })(issued.cleanupRunLifecycleGrant, signal);
    } catch (cause) {
      await composition.port.recordOutcome(context, baseOutcome, control);
      throw cause;
    }
    const cleanup = parseCleanupEvidence(result);
    const cancelled = cancellation.safeParse(result);
    const verifiedCancellation =
      cancelled.success && cancelled.data.structuredContent.runCancellation.runId === owner.runId;
    if (!isVerifiedCleanup(cleanup) && !verifiedCancellation) {
      await composition.port.recordOutcome(context, baseOutcome, control);
      throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
    }
    await composition.port.recordOutcome(
      context,
      {
        ...baseOutcome,
        outcome: 'success',
        safeCode: undefined,
        ...(verifiedCancellation
          ? { runCancellation: { runId: owner.runId, status: 'cancelled_before_start' } }
          : { cleanup }),
      },
      control,
    );
  };
}
