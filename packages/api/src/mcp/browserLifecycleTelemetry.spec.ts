import { logger } from '@librechat/data-schemas';
import { logBrowserLifecycle } from './browserLifecycleTelemetry';

afterEach(() => jest.restoreAllMocks());

it('logs only opaque IDs and fixed lifecycle metadata', () => {
  const info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
  logBrowserLifecycle({
    correlationId: 'a8f3a11a-64a2-4cc3-935c-502171f21d08',
    transportCorrelationId: 'ce0a8e3f-9448-49aa-8187-564a50c33580',
    stage: 'transport_disposed',
    durationMs: 12.7,
    ownerBound: true,
  });

  expect(info).toHaveBeenCalledTimes(1);
  const message = String(info.mock.calls[0][0]);
  expect(message).toContain('"stage":"transport_disposed"');
  expect(message).toContain('"duration_ms":13');
  expect(message).not.toContain('tenant');
  expect(message).not.toContain('actor');

  info.mockClear();
  logBrowserLifecycle({
    correlationId: 'private-user-id-canary',
    stage: 'cleanup_started',
  } as Parameters<typeof logBrowserLifecycle>[0]);
  expect(info).not.toHaveBeenCalled();
});
