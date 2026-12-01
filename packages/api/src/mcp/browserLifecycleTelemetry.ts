import { logger } from '@librechat/data-schemas';

export const browserLifecycleStages = [
  'run_created',
  'session_opened',
  'session_end_observed',
  'cleanup_started',
  'cleanup_verified',
  'cleanup_unverified',
  'cleanup_failed',
  'lifecycle_stop_started',
  'lifecycle_stop_responded',
  'lifecycle_stop_failed',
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
  'viewer_access_revoked',
  'viewer_access_revoke_failed',
] as const;

export type BrowserLifecycleStage = (typeof browserLifecycleStages)[number];
export type BrowserLifecycleCause =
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
  | 'BROWSER_SESSION_ENDED'
  | 'BROWSER_VIEWER_UNAVAILABLE'
  | 'BROWSER_ACCESS_REVOKED';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Emit only fixed lifecycle fields and server-generated opaque correlation values. */
export function logBrowserLifecycle(input: {
  correlationId: string;
  requestRef?: string;
  stage: BrowserLifecycleStage;
  durationMs?: number;
  cause?: BrowserLifecycleCause;
  code?: BrowserLifecycleCode;
  transportCorrelationId?: string;
  attemptCorrelationId?: string;
  ownerBound?: boolean;
  httpStatus?: number;
}): void {
  if (
    !UUID_PATTERN.test(input.correlationId) ||
    (input.requestRef != null && !UUID_PATTERN.test(input.requestRef)) ||
    (input.transportCorrelationId != null && !UUID_PATTERN.test(input.transportCorrelationId)) ||
    (input.attemptCorrelationId != null && !UUID_PATTERN.test(input.attemptCorrelationId))
  ) {
    return;
  }
  logger.info({
    message: {
      event: 'browser_lifecycle',
      schema_version: 1,
      correlation_id: input.correlationId,
      ...(input.requestRef && { request_ref: input.requestRef }),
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
      ...(Number.isInteger(input.httpStatus) &&
        input.httpStatus! >= 100 &&
        input.httpStatus! <= 599 && {
          http_status: input.httpStatus,
        }),
      ...(Number.isFinite(input.durationMs) && {
        duration_ms: Math.max(0, Math.round(input.durationMs!)),
      }),
    },
  });
}
