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
