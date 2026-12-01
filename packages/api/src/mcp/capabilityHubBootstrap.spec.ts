import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { configSchema } from 'librechat-data-provider';
import type { AddressInfo } from 'node:net';
import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import {
  createCapabilityHubLocalBootstrap,
  resolveBrowserTransportSchedulerOptions,
} from './capabilityHubBootstrap';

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

describe('Browser recovery startup wiring', () => {
  async function fixture(enabled: boolean, allowPrivateAddress: boolean) {
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      const runId = request.url?.split('/')[3];
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ status: 'cancelled_before_start', run_id: runId }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = `localhost:${(server.address() as AddressInfo).port}`;
    const app = { locals: {} as Record<string, unknown>, get: jest.fn() };
    const bootstrap = createCapabilityHubLocalBootstrap({
      app,
      mode: 'test',
      appConfig: {
        mcpSettings: { allowedAddresses: allowPrivateAddress ? [address] : [] },
        config: {
          capabilityHub: {
            localTest: {
              enabled: true,
              maxOutcomeRecords: 20,
              cleanupTimeoutMs: 5_000,
              sources: [
                {
                  tenantId: 'fixture-tenant',
                  serverName: 'fixture-browser',
                  sourceRef: `rcs_${'a'.repeat(32)}`,
                  sourceRevision: 'fixture-v1',
                  enabled,
                  manifest: {
                    sourceRevision: 'fixture-v1',
                    tools: [
                      {
                        name: 'browser_open',
                        description: 'Synthetic fixture',
                        inputSchema: { type: 'object' },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    });
    try {
      await bootstrap.initialize(async () => ({
        type: 'streamable-http',
        source: 'yaml',
        startup: false,
        url: `http://${address}/mcp`,
      }));
    } catch (error) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      throw error;
    }
    return {
      app,
      server,
      requests: () => requests,
      composition: app.locals.capabilityHubMCPComposition as CapabilityHubMCPComposition,
    };
  }

  it('wires server allowlists into owner recovery and accepts only a terminal receipt', async () => {
    const f = await fixture(true, true);
    try {
      expect(typeof f.composition.recoverBrowserRunCleanup).toBe('function');
      await f.composition.recoverBrowserRunCleanup?.({
        tenantId: 'fixture-tenant',
        actorId: 'fixture-owner',
        requestId: randomUUID(),
        runId: randomUUID(),
        signal: new AbortController().signal,
      });
      expect(f.requests()).toBe(1);
    } finally {
      await new Promise<void>((resolve) => f.server.close(() => resolve()));
    }
  });

  it('retains a disabled source for owner cleanup without publishing its model tools', async () => {
    const f = await fixture(false, true);
    try {
      expect(f.composition.listBrowserServers?.('fixture-tenant')).toEqual([]);
      await f.composition.recoverBrowserRunCleanup?.({
        tenantId: 'fixture-tenant',
        actorId: 'fixture-owner',
        requestId: randomUUID(),
        runId: randomUUID(),
        signal: new AbortController().signal,
      });
      expect(f.requests()).toBe(1);
    } finally {
      await new Promise<void>((resolve) => f.server.close(() => resolve()));
    }
  });

  it('does not bypass SSRF protection when the startup allowlist is absent', async () => {
    const f = await fixture(true, false);
    try {
      const recover = f.composition.recoverBrowserRunCleanup;
      if (!recover) throw new Error('Recovery callback required');
      await expect(
        recover({
          tenantId: 'fixture-tenant',
          actorId: 'fixture-owner',
          requestId: randomUUID(),
          runId: randomUUID(),
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow();
      expect(f.requests()).toBe(0);
    } finally {
      await new Promise<void>((resolve) => f.server.close(() => resolve()));
    }
  });
});
