import { configSchema } from 'librechat-data-provider';
import { resolveBrowserTransportSchedulerOptions } from './capabilityHubBootstrap';

describe('resolveBrowserTransportSchedulerOptions', () => {
  it('uses schema defaults when sparse YAML omits browserTransport', () => {
    expect(resolveBrowserTransportSchedulerOptions(undefined)).toEqual(
      configSchema.shape.capabilityHub.parse({}).browserTransport,
    );
  });

  it('fills omitted browserTransport settings while preserving configured values', () => {
    const defaults = configSchema.shape.capabilityHub.parse({}).browserTransport;
    const configured = { createTimeoutMs: 8_000 };

    expect(resolveBrowserTransportSchedulerOptions(configured)).toEqual({
      ...defaults,
      ...configured,
    });
  });

  it('preserves a complete browserTransport configuration', () => {
    const configured = {
      maximumLifetimeMs: 60_000,
      renewBeforeMs: 5_000,
      createTimeoutMs: 8_000,
      drainTimeoutMs: 12_000,
      cleanupTimeoutMs: 15_000,
    };

    expect(resolveBrowserTransportSchedulerOptions(configured)).toEqual(configured);
  });
});
