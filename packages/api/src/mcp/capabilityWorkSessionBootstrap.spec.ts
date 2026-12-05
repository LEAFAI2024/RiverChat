import mongoose from 'mongoose';
import { createCapabilityWorkSessionRuntime } from '@librechat/data-schemas';
import type { CapabilityWorkSessionRuntimeLimits } from './capabilityWorkSessionBootstrap';
import { createCapabilityWorkSessionBootstrap } from './capabilityWorkSessionBootstrap';

function setup(execution: { enabled?: boolean; maxOperationsPerWork?: number }) {
  const app = { locals: {} };
  const createRuntime = jest.fn((limits: CapabilityWorkSessionRuntimeLimits) =>
    createCapabilityWorkSessionRuntime(mongoose, limits),
  );
  const start = () =>
    createCapabilityWorkSessionBootstrap({
      app,
      appConfig: { config: { capabilityHub: { execution } } },
      createRuntime,
      createEmailReadEvidence: () => {
        throw new Error('Email evidence is created per request');
      },
    });
  return { app, createRuntime, start };
}

it('constructs the startup runtime from a raw enabled-only configuration', () => {
  const { app, createRuntime, start } = setup({ enabled: true });
  start();
  expect(createRuntime).toHaveBeenCalledWith({
    maxRuns: 128,
    maxOperations: 128,
    maxAttempts: 1000,
    cleanupReserve: 16,
  });
  expect(app.locals).toHaveProperty('capabilityHubWorkSessionRuntime');
});

it('does not construct the runtime when disabled', async () => {
  const { app, createRuntime, start } = setup({});
  await start().initialize();
  expect(createRuntime).not.toHaveBeenCalled();
  expect(app.locals).not.toHaveProperty('capabilityHubWorkSessionRuntime');
});

it('preserves valid explicit limits and rejects invalid explicit limits', () => {
  const configured = setup({ enabled: true, maxOperationsPerWork: 64 });
  configured.start();
  expect(configured.createRuntime).toHaveBeenCalledWith(
    expect.objectContaining({ maxOperations: 64 }),
  );
  const invalid = setup({ enabled: true, maxOperationsPerWork: 0 });
  expect(invalid.start).toThrow('CAPABILITY_WORK_CONFIG_INVALID');
  expect(invalid.createRuntime).not.toHaveBeenCalled();
});
