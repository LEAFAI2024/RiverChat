import { logger } from '@librechat/data-schemas';

export const browserLifecycleStages = [
  'run_created',
  'session_opened',
  'session_end_observed',
  'lease_renewal_armed',
  'lease_renewal_started',
  'lease_renewal_authorized',
  'lease_renewal_denied',
  'lease_renewal_grant_issued',
  'lease_renewal_engine_acknowledged',
  'lease_renewal_engine_ack_invalid',
  'lease_renewal_engine_ack_missing',
  'lease_renewal_commit_failed',
  'lease_renewal_committed',
  'lease_renewal_succeeded',
  'lease_renewal_failed',
  'cleanup_started',
  'cleanup_verified',
  'cleanup_unverified',
  'cleanup_failed',
  'transport_grant_issued',
  'transport_initialize_started',
  'transport_initialized',
  'transport_initialize_failed',
  'transport_dispose_started',
  'transport_disposed',
  'transport_dispose_failed',
  'viewer_exchange_started',
  'viewer_exchange_succeeded',
  'viewer_exchange_failed',
  'viewer_request_closed',
] as const;

export type BrowserLifecycleStage = (typeof browserLifecycleStages)[number];
export type BrowserLifecycleCause =
  | 'lease_expired'
  | 'owner_close_requested'
  | 'scope_revoked'
  | 'engine_session_closed_observed'
  | 'initialization_failed'
  | 'client_closed_before_response'
  | 'unknown';
export type BrowserLifecycleCode =
  | 'BROWSER_CLEANUP_FAILED'
  | 'BROWSER_CLEANUP_NOT_VERIFIED'
  | 'BROWSER_TRANSPORT_INITIALIZE_FAILED'
  | 'BROWSER_TRANSPORT_DISPOSE_FAILED'
  | 'BROWSER_LEASE_RENEWAL_FAILED'
  | 'BROWSER_SESSION_ENDED'
  | 'BROWSER_VIEWER_UNAVAILABLE';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Emit only fixed lifecycle fields and server-generated opaque correlation values. */
export function logBrowserLifecycle(input: {
  correlationId: string;
  stage: BrowserLifecycleStage;
  durationMs?: number;
  cause?: BrowserLifecycleCause;
  code?: BrowserLifecycleCode;
  transportCorrelationId?: string;
  attemptCorrelationId?: string;
  ownerBound?: boolean;
}): void {
  if (
    !UUID_PATTERN.test(input.correlationId) ||
    (input.transportCorrelationId != null && !UUID_PATTERN.test(input.transportCorrelationId)) ||
    (input.attemptCorrelationId != null && !UUID_PATTERN.test(input.attemptCorrelationId))
  ) {
    return;
  }
  logger.info(
    `[browser-lifecycle] ${JSON.stringify({
      schema_version: 1,
      correlation_id: input.correlationId,
      ...(input.transportCorrelationId && {
        transport_correlation_id: input.transportCorrelationId,
      }),
      ...(input.attemptCorrelationId && {
        attempt_correlation_id: input.attemptCorrelationId,
      }),
      stage: input.stage,
      owner_bound: input.ownerBound ?? true,
      ...(input.cause && { cause: input.cause }),
      ...(input.code && { code: input.code }),
      ...(Number.isFinite(input.durationMs) && {
        duration_ms: Math.max(0, Math.round(input.durationMs!)),
      }),
    })}`,
  );
}
