import { logger } from '@librechat/data-schemas';
import { logBrowserLifecycle } from './browserLifecycleTelemetry';

afterEach(() => jest.restoreAllMocks());

it.each([200, 403, 503, NaN, 999])(
  'retains only valid HTTP status metadata for cleanup attempts (%s)',
  (httpStatus) => {
    const info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    logBrowserLifecycle({
      correlationId: 'a8f3a11a-64a2-4cc3-935c-502171f21d08',
      requestRef: 'a3bd74cc-40a5-4ddf-b397-30c7f1758b42',
      stage: 'lifecycle_stop_responded',
      httpStatus,
    });
    const message = (info.mock.calls[0][0] as { message: Record<string, unknown> }).message;
    if (httpStatus >= 100 && httpStatus <= 599) expect(message.http_status).toBe(httpStatus);
    else expect(message).not.toHaveProperty('http_status');
    expect(message).not.toHaveProperty('cleanup_verified');
  },
);

it('logs only opaque IDs and fixed lifecycle metadata', () => {
  const info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
  logBrowserLifecycle({
    correlationId: 'a8f3a11a-64a2-4cc3-935c-502171f21d08',
    requestRef: 'a3bd74cc-40a5-4ddf-b397-30c7f1758b42',
    transportCorrelationId: 'ce0a8e3f-9448-49aa-8187-564a50c33580',
    stage: 'transport_disposed',
    durationMs: 12.7,
    ownerBound: true,
  });

  expect(info).toHaveBeenCalledTimes(1);
  expect(info.mock.calls[0][0]).toEqual({
    message: expect.objectContaining({ event: 'browser_lifecycle', stage: 'transport_disposed' }),
  });
  const message = JSON.stringify(info.mock.calls[0][0]);
  expect(message).toContain('"request_ref":"a3bd74cc-40a5-4ddf-b397-30c7f1758b42"');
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

  logBrowserLifecycle({
    correlationId: 'a8f3a11a-64a2-4cc3-935c-502171f21d08',
    requestRef: 'not-a-server-request-id',
    stage: 'cleanup_started',
  });
  expect(info).not.toHaveBeenCalled();
});
