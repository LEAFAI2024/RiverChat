import { CAPABILITY_ERROR_CODES } from './capabilityHub';

const safeCodes = new Set<string>([
  ...CAPABILITY_ERROR_CODES,
  'BROWSER_CLEANUP_UNAVAILABLE',
  'BROWSER_CLEANUP_UNVERIFIED',
  'BROWSER_CLEANUP_ABORTED',
  'BROWSER_CLEANUP_TRANSPORT_FAILED',
  ...[400, 401, 403, 404, 405, 409, 500, 502, 503, 504].map(
    (status) => `BROWSER_CLEANUP_HTTP_${status}`,
  ),
  'BROWSER_TRANSPORT_SCOPE_INVALID',
  'BROWSER_TRANSPORT_STATE_INVALID',
  'BROWSER_TRANSPORT_RUN_ENDED',
  'BROWSER_TRANSPORT_ISSUE_FAILED',
  'BROWSER_TRANSPORT_ISSUE_TIMEOUT',
  'BROWSER_TRANSPORT_INITIALIZE_TIMEOUT',
  'BROWSER_TRANSPORT_INITIALIZE_FAILED',
  'BROWSER_TRANSPORT_JTI_REUSED',
  'BROWSER_TRANSPORT_EXPIRY_INVALID',
  'BROWSER_TRANSPORT_DISPOSE_TIMEOUT',
  'BROWSER_TRANSPORT_DISPOSE_FAILED',
  'BROWSER_TRANSPORT_DRAIN_TIMEOUT',
  'BROWSER_TRANSPORT_CLEANUP_FAILED',
  'MCP_SESSION_TERMINATION_FAILED',
  'MCP_SESSION_TERMINATION_ABORTED',
  'MCP_SESSION_TERMINATION_TIMEOUT',
  'MCP_SESSION_TERMINATION_HTTP_401',
  'MCP_SESSION_TERMINATION_HTTP_403',
  'MCP_SESSION_TERMINATION_HTTP_404',
  'MCP_SESSION_TERMINATION_HTTP_405',
  'MCP_SESSION_TERMINATION_HTTP_500',
  'MCP_SESSION_TERMINATION_HTTP_503',
]);

/** Report only known codes from nested causes, never arbitrary error text or credentials. */
export function browserCleanupDiagnosticCodes(value: unknown): string[] {
  const codes = new Set<string>();
  const seen = new Set<unknown>();
  const pending: unknown[] = [value];
  while (pending.length > 0 && seen.size < 32) {
    const next = pending.pop();
    if (!(next instanceof Error) || seen.has(next)) continue;
    seen.add(next);
    const code = 'code' in next ? next.code : undefined;
    if (typeof code === 'string' && safeCodes.has(code)) codes.add(code);
    else if (next.name === 'AbortError') codes.add('ABORTED');
    else if (next.name === 'TimeoutError') codes.add('TIMED_OUT');
    if (next.cause) pending.push(next.cause);
    if (next instanceof AggregateError) pending.push(...next.errors.slice(0, 32));
  }
  return codes.size ? [...codes] : ['UNKNOWN'];
}
