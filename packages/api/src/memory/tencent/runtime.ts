import { tencentMemorySchema } from 'librechat-data-provider';
import type {
  MemoryCoreMethods,
  MemoryCoreOwner,
  MemoryCoreCaptureRefs,
} from '@librechat/data-schemas';
import type { TencentMemoryConfig } from 'librechat-data-provider';
import type { TencentMemoryContext } from './context';
import type { MemoryCoreClient } from './client';
import { createMemoryNamespace, TencentMemoryError } from './scope';
import { retrieveTencentMemoryContext } from './context';
import { createTencentMemoryClient } from './client';

export interface MemoryCoreRuntimeIdentity {
  userId: string;
  tenantId?: string;
}

export type MemoryCoreCaptureResult =
  | { status: 'disabled' | 'ineligible' }
  | { status: 'queued'; captureId: string }
  | { status: 'unavailable'; code: string };

export interface TencentMemoryRuntime {
  reserveBudget: () => Promise<{ ok: true; tokens: number } | { ok: false; code: string }>;
  recall: (
    query: string,
    countTokens: (text: string) => number,
    options?: { includeProfile?: boolean; tokenLimit?: number },
  ) => Promise<TencentMemoryContext>;
  capture: (refs: MemoryCoreCaptureRefs) => Promise<MemoryCoreCaptureResult>;
  drain: () => Promise<{ delivered: number; failed: number }>;
}

export interface TencentMemoryRuntimeDependencies {
  config?: Partial<TencentMemoryConfig>;
  identity: MemoryCoreRuntimeIdentity;
  /** Stable server-owned generation identity, reused by approval resume. */
  turnId?: string;
  repository: MemoryCoreMethods;
  /** Reads current persisted user consent and permissions, including during retries. */
  authorize: (operation: 'read' | 'capture') => Promise<boolean>;
  resolveSecret: (reference: string) => string | undefined;
  fetch: typeof fetch;
  now?: () => Date;
  createClient?: typeof createTencentMemoryClient;
}

function errorCode(error: unknown): string {
  return error instanceof TencentMemoryError ? error.code : 'MEMORY_SERVICE_UNAVAILABLE';
}

function isKnownCaptureRejection(error: unknown): boolean {
  return (
    error instanceof TencentMemoryError &&
    [
      'MEMORY_CONFIG_INVALID',
      'MEMORY_CAPTURE_INVALID',
      'MEMORY_SERVICE_NOT_READY',
      'MEMORY_SERVICE_REJECTED',
    ].includes(error.code)
  );
}

/** Request/worker-scoped orchestration. Native source messages remain authoritative. */
export function createTencentMemoryRuntime(
  deps: TencentMemoryRuntimeDependencies,
): TencentMemoryRuntime {
  const now = deps.now ?? (() => new Date());
  const disabled = deps.config?.enabled !== true;
  const parsed = tencentMemorySchema.safeParse(deps.config ?? {});
  const config = parsed.success ? parsed.data : undefined;

  function connection() {
    if (!config?.enabled || !config.endpoint || !config.apiKey || !config.serviceId) {
      throw new TencentMemoryError('MEMORY_CONFIG_INVALID');
    }
    const apiKey = deps.resolveSecret(config.apiKey);
    if (!apiKey?.trim() || /\$\{/.test(apiKey))
      throw new TencentMemoryError('MEMORY_CONFIG_INVALID');
    return { ...config, endpoint: config.endpoint, apiKey, serviceId: config.serviceId };
  }

  function owner(): MemoryCoreOwner {
    if (!config?.serviceId || !deps.identity.userId?.trim()) {
      throw new TencentMemoryError('MEMORY_SCOPE_REQUIRED');
    }
    return { ...deps.identity, deploymentId: config.serviceId };
  }

  function namespace(generation: string) {
    const identity = owner();
    return createMemoryNamespace(
      {
        userId: identity.userId,
        // A missing native tenant is a supported single-tenant installation. Bind it
        // explicitly to the configured deployment, never to another tenant/global bucket.
        tenantId: JSON.stringify([identity.deploymentId, identity.tenantId ?? null]),
      },
      generation,
    );
  }

  function client(generation: string): MemoryCoreClient {
    return (deps.createClient ?? createTencentMemoryClient)({
      config: connection(),
      namespace: namespace(generation),
      fetch: deps.fetch,
    });
  }

  async function current(generation: string, operation: 'read' | 'capture'): Promise<boolean> {
    if (!(await deps.authorize(operation))) return false;
    const validation = await deps.repository.validateMemoryCoreScope({
      owner: owner(),
      generation,
      maxRecords: connection().sourceValidationLimit,
    });
    if (!validation.ok) throw new TencentMemoryError(`MEMORY_${validation.code}`);
    return true;
  }

  async function drain(): Promise<{ delivered: number; failed: number }> {
    if (disabled || !(await deps.authorize('capture'))) return { delivered: 0, failed: 0 };
    const options = connection();
    const identity = owner();
    const state = await deps.repository.getOrCreateMemoryCoreOwner(identity);
    const remote = client(state.generation);
    let delivered = 0;
    let failed = 0;
    for (let index = 0; index < options.captureBatchSize; index++) {
      if (!(await current(state.generation, 'capture'))) break;
      const capture = await deps.repository.claimMemoryCoreCapture({
        owner: identity,
        generation: state.generation,
        // Budget both upstream requests, source-lock wait, and source validation so a
        // second worker cannot reclaim this row while the first send is in flight.
        leaseMs: Math.max(options.captureLeaseMs, options.timeoutMs * 2 + 60_000),
        maxAttempts: options.captureMaxAttempts,
      });
      if (!capture) break;
      const leaseToken = capture.leaseToken;
      if (!leaseToken) throw new TencentMemoryError('MEMORY_CAPTURE_LEASE_INVALID');
      let stopBatch = false;
      let outcomeSettled = false;
      let captureOutcomeUnknown = false;
      let remoteCaptureStarted = false;
      const operationController = new AbortController();
      let renewalInFlight: Promise<boolean> | undefined;
      const leaseMs = Math.max(options.captureLeaseMs, options.timeoutMs * 2 + 60_000);
      const renewLease = () => {
        if (renewalInFlight) return;
        renewalInFlight = deps.repository
          .renewMemoryCoreCaptureLease({
            owner: identity,
            generation: state.generation,
            captureId: capture.id,
            leaseToken,
            leaseMs,
          })
          .then((renewed) => {
            if (!renewed) operationController.abort(new Error('MEMORY_CAPTURE_LEASE_LOST'));
            return renewed;
          })
          .catch(() => {
            operationController.abort(new Error('MEMORY_CAPTURE_LEASE_RENEWAL_FAILED'));
            return false;
          })
          .finally(() => {
            renewalInFlight = undefined;
          });
      };
      const leaseRenewalTimer = setInterval(renewLease, Math.max(1_000, Math.floor(leaseMs / 3)));
      try {
        await deps.repository.withMemoryCoreSourceLock({
          owner: identity,
          conversationId: capture.conversationId,
          operation: async (fence, signal) => {
            const abortForSourceLock = () =>
              operationController.abort(signal.reason ?? new Error('MEMORY_SOURCE_LOCK_LOST'));
            if (signal.aborted) abortForSourceLock();
            else signal.addEventListener('abort', abortForSourceLock, { once: true });
            const operationSignal = operationController.signal;
            try {
              const validation = await deps.repository.validateMemoryCoreCaptureSources({
                owner: identity,
                generation: state.generation,
                conversationId: capture.conversationId,
                userMessageId: capture.userMessageId,
                responseMessageId: capture.responseMessageId,
                expectedContentHash: capture.contentHash,
              });
              if (!validation.ok) {
                const code =
                  validation.code === 'SOURCE_PRIVATE_EMAIL'
                    ? 'MEMORY_SOURCE_PRIVATE_EMAIL_NOT_SENT'
                    : `MEMORY_${validation.code}`;
                throw new TencentMemoryError(code);
              }
              if (!(await current(state.generation, 'capture'))) {
                throw new TencentMemoryError('MEMORY_SOURCE_REVOKED');
              }
              // Complete the health gate before the durable sending transition. Once
              // sending is persisted, a crashed process is treated as ambiguous.
              await remote.ready();
              await fence();
              if (operationSignal.aborted) {
                throw operationSignal.reason ?? new Error('MEMORY_CAPTURE_LEASE_LOST');
              }
              const sending = await deps.repository.markMemoryCoreCaptureSending({
                owner: identity,
                generation: state.generation,
                captureId: capture.id,
                leaseToken,
              });
              if (!sending) {
                operationController.abort(new Error('MEMORY_CAPTURE_LEASE_LOST'));
                throw new Error('MEMORY_CAPTURE_LEASE_LOST');
              }
              remoteCaptureStarted = true;
              await remote.capture({
                conversationId: capture.conversationId,
                idempotencyKey: capture.idempotencyKey,
                messages: validation.sources.messages.map((message) => ({
                  role: message.role,
                  content: message.text,
                  timestamp: message.createdAt.toISOString(),
                })),
                signal: operationSignal,
              });
              if (!(await current(state.generation, 'capture'))) {
                throw new TencentMemoryError('MEMORY_SCOPE_REVOKED');
              }
              const settled = await deps.repository.settleMemoryCoreCapture({
                owner: identity,
                generation: state.generation,
                captureId: capture.id,
                leaseToken,
                outcome: { state: 'delivered' },
              });
              if (settled) {
                outcomeSettled = true;
                delivered++;
              }
            } catch (error) {
              // If the source fence was lost during network I/O, the remote service
              // may have accepted the request before abort propagated. Never blindly
              // retry an ambiguous external write; leave it for reconciliation.
              const outcomeUnknown =
                remoteCaptureStarted &&
                (operationSignal.aborted || !isKnownCaptureRejection(error));
              captureOutcomeUnknown = outcomeUnknown;
              const code = outcomeUnknown ? 'MEMORY_CAPTURE_OUTCOME_UNKNOWN' : errorCode(error);
              const settled = await deps.repository.settleMemoryCoreCapture({
                owner: identity,
                generation: state.generation,
                captureId: capture.id,
                leaseToken,
                outcome: {
                  state: outcomeUnknown ? 'unknown' : 'failed',
                  errorCode: code,
                  ...(outcomeUnknown ||
                  /^MEMORY_(?:SOURCE_|SCOPE_REVOKED|STALE_GENERATION)/.test(code)
                    ? {}
                    : { retryAt: new Date(now().getTime() + options.captureRetryMs) }),
                },
              });
              if (settled) {
                outcomeSettled = true;
                failed++;
              }
              stopBatch =
                operationSignal.aborted ||
                outcomeUnknown ||
                (/^MEMORY_(?:SOURCE_|SCOPE_REVOKED|STALE_GENERATION)/.test(code) &&
                  code !== 'MEMORY_SOURCE_PRIVATE_EMAIL_NOT_SENT');
            } finally {
              signal.removeEventListener('abort', abortForSourceLock);
            }
          },
        });
      } catch (error) {
        if (!outcomeSettled) {
          const code = captureOutcomeUnknown ? 'MEMORY_CAPTURE_OUTCOME_UNKNOWN' : errorCode(error);
          const settled = await deps.repository.settleMemoryCoreCapture({
            owner: identity,
            generation: state.generation,
            captureId: capture.id,
            leaseToken,
            outcome: {
              state: captureOutcomeUnknown ? 'unknown' : 'failed',
              errorCode: code,
              ...(captureOutcomeUnknown
                ? {}
                : { retryAt: new Date(now().getTime() + options.captureRetryMs) }),
            },
          });
          if (settled) failed++;
        }
        stopBatch = true;
      } finally {
        clearInterval(leaseRenewalTimer);
        if (renewalInFlight) await renewalInFlight;
      }
      if (stopBatch) break;
    }
    return { delivered, failed };
  }

  return {
    drain,
    async reserveBudget() {
      if (disabled) return { ok: false, code: 'MEMORY_DISABLED' };
      if (!deps.turnId) {
        return { ok: false, code: 'MEMORY_TURN_IDENTITY_UNAVAILABLE' };
      }
      try {
        if (!(await deps.authorize('read'))) {
          return { ok: false, code: 'MEMORY_ACCESS_DENIED' };
        }
        const options = connection();
        return await deps.repository.reserveMemoryCoreBudget({
          owner: owner(),
          turnId: deps.turnId,
          maxCalls: options.maxCallsPerTurn,
          tokenLimit: options.contextTokenLimit,
        });
      } catch (error) {
        return { ok: false, code: errorCode(error) };
      }
    },
    async recall(query, countTokens, requested) {
      if (disabled) return { status: 'disabled', content: '', entries: [] };
      try {
        if (!(await deps.authorize('read')))
          return { status: 'disabled', content: '', entries: [] };
        const options = connection();
        const state = await deps.repository.getOrCreateMemoryCoreOwner(owner());
        return await retrieveTencentMemoryContext(query, {
          namespace: namespace(state.generation),
          client: client(state.generation),
          tokenLimit: Math.min(
            options.contextTokenLimit,
            requested?.tokenLimit ?? options.contextTokenLimit,
          ),
          includeProfile: requested?.includeProfile === true,
          countTokens,
          isCurrent: () => current(state.generation, 'read'),
        });
      } catch (error) {
        return { status: 'unavailable', content: '', entries: [], code: errorCode(error) };
      }
    },
    async capture(refs) {
      if (disabled) return { status: 'disabled' };
      try {
        if (!(await deps.authorize('capture'))) return { status: 'disabled' };
        connection();
        const state = await deps.repository.getOrCreateMemoryCoreOwner(owner());
        const capture = await deps.repository.enqueueMemoryCoreCapture({
          owner: owner(),
          generation: state.generation,
          ...refs,
        });
        if (!capture) return { status: 'ineligible' };
        return { status: 'queued', captureId: capture.id };
      } catch (error) {
        return { status: 'unavailable', code: errorCode(error) };
      }
    },
  };
}
