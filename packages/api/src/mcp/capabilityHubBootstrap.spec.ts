import { configSchema } from 'librechat-data-provider';
import {
  createCapabilityHubLocalBootstrap,
  resolveBrowserTransportSchedulerOptions,
} from './capabilityHubBootstrap';

describe('local Hub lease configuration', () => {
  it.each([undefined, 60_000, 3_600_000])(
    'accepts a bounded process interval %s',
    (browserRunLeaseMs) => {
      expect(() =>
        createCapabilityHubLocalBootstrap({
          app: { locals: {}, get: jest.fn() },
          appConfig: {
            config: {
              capabilityHub: {
                localTest: {
                  enabled: true,
                  maxOutcomeRecords: 20,
                  cleanupTimeoutMs: 1000,
                  sources: [],
                },
              },
            },
          },
          mode: 'test',
          browserRunLeaseMs,
        }),
      ).not.toThrow();
    },
  );
  it.each([0, 999, 3_600_001, Number.NaN])(
    'fails closed for invalid interval %s',
    (browserRunLeaseMs) => {
      expect(() =>
        createCapabilityHubLocalBootstrap({
          app: { locals: {}, get: jest.fn() },
          appConfig: {
            config: {
              capabilityHub: {
                localTest: {
                  enabled: true,
                  maxOutcomeRecords: 20,
                  cleanupTimeoutMs: 1000,
                  sources: [],
                },
              },
            },
          },
          mode: 'test',
          browserRunLeaseMs,
        }),
      ).toThrow('CAPABILITY_AUTHORITY_UNAVAILABLE');
    },
  );
});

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
