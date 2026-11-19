import { BrowserTransportSchedulerError } from './browserTransportScheduler';
import { browserCleanupDiagnosticCodes } from './browserCleanupDiagnostics';
import { CapabilityHubError } from './capabilityHub';

it('extracts only known error codes from nested terminal failures', () => {
  const error = new BrowserTransportSchedulerError(
    'BROWSER_TRANSPORT_CLEANUP_FAILED',
    new AggregateError([
      new CapabilityHubError('CAPABILITY_CLEANUP_FAILED'),
      new Error('private token or URL'),
    ]),
  );
  expect(browserCleanupDiagnosticCodes(error)).toEqual([
    'BROWSER_TRANSPORT_CLEANUP_FAILED',
    'CAPABILITY_CLEANUP_FAILED',
  ]);
  expect(browserCleanupDiagnosticCodes(new Error('private token or URL'))).toEqual(['UNKNOWN']);
});

it('retains the safe transport termination category without exposing response text', () => {
  const cause = Object.assign(new Error('private endpoint details'), {
    code: 'MCP_SESSION_TERMINATION_HTTP_404',
  });
  expect(
    browserCleanupDiagnosticCodes(
      new BrowserTransportSchedulerError('BROWSER_TRANSPORT_CLEANUP_FAILED', cause),
    ),
  ).toEqual(['BROWSER_TRANSPORT_CLEANUP_FAILED', 'MCP_SESSION_TERMINATION_HTTP_404']);
});
