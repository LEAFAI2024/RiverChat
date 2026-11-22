import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { Redis } from 'ioredis';
import { InMemoryEventTransport } from '../implementations/InMemoryEventTransport';
import { composeActionTerminalHandler } from '../../actionGovernance/terminal';
import { GenerationJobManagerClass } from '../GenerationJobManager';
import { RedisJobStore } from '../implementations/RedisJobStore';

// Real Redis commands over docker exec keep this synthetic server entirely off host ports.
const container = process.env.WHATSAPP_TERMINAL_REDIS_CONTAINER;
const isolated = container ? describe : describe.skip;
function command(name: string, args: unknown[]): unknown {
  if (!container || !/^wa-terminal-redis-[a-f0-9]{12}$/.test(container))
    throw new Error('ISOLATED_REDIS_REQUIRED');
  const values = args.flatMap((value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).flatMap(([key, item]) => [key, String(item)])
      : [String(value)],
  );
  const result: unknown = JSON.parse(
    execFileSync('docker', ['exec', container, 'redis-cli', '--json', name, ...values], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    }),
  );
  if (result && typeof result === 'object' && 'error' in result)
    throw new Error('SYNTHETIC_REDIS_COMMAND_FAILED');
  return result;
}
function transport(): Redis {
  return new Proxy(
    {},
    {
      get: (_target, name: string) => {
        if (name === 'isCluster') return false;
        if (name === 'pipeline' || name === 'multi')
          return () => {
            const operations: Array<[string, unknown[]]> = [];
            const pipeline: object = new Proxy(
              {},
              {
                get: (_object, method: string) =>
                  method === 'exec'
                    ? async () =>
                        operations.map(([operation, args]) => [null, command(operation, args)])
                    : (...args: unknown[]) => {
                        operations.push([method, args]);
                        return pipeline;
                      },
              },
            );
            return pipeline;
          };
        return async (...args: unknown[]) => command(name, args);
      },
    },
  ) as Redis;
}
isolated('marked native terminal CAS on isolated real Redis', () => {
  beforeAll(() => {
    if (!container) throw new Error('ISOLATED_REDIS_REQUIRED');
    const inspected = JSON.parse(
      execFileSync('docker', ['inspect', container], { encoding: 'utf8', windowsHide: true }),
    )[0];
    assert.equal(inspected.Name, '/' + container);
    assert.equal(inspected.Config.Labels['codex.task'], 'action-native-terminal-hook');
    assert.equal(inspected.HostConfig.NetworkMode, 'none');
    assert.equal(
      inspected.Mounts.filter((mount: { Type: string }) => mount.Type === 'bind').length,
      0,
    );
    assert.equal(Object.keys(inspected.HostConfig.PortBindings ?? {}).length, 0);
  });
  test('retains ordinary queued provenance across Redis readback and terminal settlement retry', async () => {
    const store = new RedisJobStore(transport(), { completedTtl: 60, requiresActionTtl: 600 });
    const manager = new GenerationJobManagerClass();
    manager.configure({
      jobStore: store,
      eventTransport: new InMemoryEventTransport(),
      cleanupOnComplete: false,
    });
    const handler = jest
      .fn()
      .mockRejectedValueOnce(new Error('synthetic settlement outage'))
      .mockResolvedValue(undefined);
    manager.setTerminalHostActionHandler(handler);
    const stream = 'todo-ordinary-terminal-redis';
    try {
      const job = await manager.createJob(stream, 'owner', stream, {
        initialMetadata: { queuedTurnDeliveryKey: 'trigger-todo-ordinary' },
      });
      expect((await store.getJob(stream))?.queuedTurnDeliveryKey).toBe('trigger-todo-ordinary');
      expect(job.metadata.agentEventDeliveryKey).toBeUndefined();
      await manager.completeJob(stream, undefined, job.createdAt);
      expect(handler).toHaveBeenCalledWith(
        stream,
        expect.objectContaining({
          queuedTurnDeliveryKey: 'trigger-todo-ordinary',
          createdAt: job.createdAt,
          status: 'complete',
        }),
        [],
        expect.any(Array),
      );
      expect(await store.getJob(stream)).toHaveProperty('terminalHostActionPending', true);
      expect(await manager.retryTerminalHostAction(stream, job.createdAt)).toBe(true);
      expect((await store.getJob(stream))?.terminalHostActionPending).toBeUndefined();
    } finally {
      await manager.destroy();
    }
  });
  test.each(['complete', 'error', 'aborted'] as const)(
    'a late marker after %s retains retry membership and extended TTL after audit failure',
    async (status) => {
      const store = new RedisJobStore(transport(), { completedTtl: 60, requiresActionTtl: 600 });
      const manager = new GenerationJobManagerClass();
      manager.configure({
        jobStore: store,
        eventTransport: new InMemoryEventTransport(),
        cleanupOnComplete: false,
      });
      const stream = `wa-late-${status}-redis`;
      try {
        const job = await store.createJob(stream, 'owner', 'conversation', 'tenant');
        await store.transitionStatus(stream, {
          from: 'running',
          to: status,
          expectCreatedAt: job.createdAt,
          patch: { completedAt: Date.now() },
        });
        const audit = jest.fn().mockRejectedValue(new Error('synthetic audit outage'));
        manager.setTerminalHostActionHandler(composeActionTerminalHandler(jest.fn(), audit));
        await manager.updateMetadata(stream, { whatsAppActionRun: true }, job.createdAt);
        expect(audit).not.toHaveBeenCalled();
        expect(await store.getJob(stream)).toMatchObject({
          status,
          terminalHostActionPending: true,
          whatsAppActionRun: true,
        });
        expect(command('ttl', [`stream:{${stream}}:job`])).toBeGreaterThan(500);
        expect(await manager.retryTerminalHostAction(stream, job.createdAt)).toBe(false);
        expect(
          (await store.getTerminalHostActionJobs()).some((item) => item.streamId === stream),
        ).toBe(true);
        expect(await store.getJob(stream)).toHaveProperty('terminalHostActionPending', true);
      } finally {
        await manager.destroy();
      }
    },
  );
  test('a late marker for an obsolete Redis epoch cannot arm the replacement', async () => {
    const store = new RedisJobStore(transport());
    const manager = new GenerationJobManagerClass();
    manager.configure({
      jobStore: store,
      eventTransport: new InMemoryEventTransport(),
      cleanupOnComplete: false,
    });
    const stream = 'wa-late-replacement-redis';
    try {
      const old = await store.createJob(stream, 'owner', 'conversation', 'tenant');
      await store.transitionStatus(stream, {
        from: 'running',
        to: 'aborted',
        expectCreatedAt: old.createdAt,
        patch: { completedAt: Date.now() },
      });
      const fresh = await store.createJob(stream, 'owner', 'conversation', 'tenant');
      await expect(
        manager.updateMetadata(stream, { whatsAppActionRun: true }, old.createdAt),
      ).rejects.toThrow('WHATSAPP_ACTION_MARKER_NOT_SAVED');
      expect(await store.getJob(stream)).toMatchObject({
        createdAt: fresh.createdAt,
        status: 'running',
      });
      expect((await store.getJob(stream))?.whatsAppActionRun).toBeUndefined();
      expect(
        (await store.getTerminalHostActionJobs()).some((item) => item.streamId === stream),
      ).toBe(false);
    } finally {
      await manager.destroy();
    }
  });
  test('serializes/restores marker and arms retained retry discovery in the same terminal transition', async () => {
    const store = new RedisJobStore(transport());
    const job = await store.createJob('wa-marked-redis', 'owner', 'conversation', 'tenant');
    await store.updateJob(
      'wa-marked-redis',
      { whatsAppActionRun: true, responseMessageId: 'assistant' },
      job.createdAt,
    );
    expect(await store.getJob('wa-marked-redis')).toMatchObject({ whatsAppActionRun: true });
    expect(
      await store.transitionStatusAndDrainSteers('wa-marked-redis', {
        from: 'running',
        to: 'aborted',
        expectCreatedAt: job.createdAt,
        patch: { completedAt: Date.now() },
      }),
    ).toEqual([]);
    expect(await store.getJob('wa-marked-redis')).toMatchObject({
      status: 'aborted',
      terminalHostActionPending: true,
      tenantId: 'tenant',
      responseMessageId: 'assistant',
      whatsAppActionRun: true,
    });
    expect(
      (await store.getTerminalHostActionJobs()).some((row) => row.streamId === 'wa-marked-redis'),
    ).toBe(true);
    await store.clearTerminalHostAction('wa-marked-redis', job.createdAt);
    expect((await store.getJob('wa-marked-redis'))?.terminalHostActionPending).toBeUndefined();
  });
  test('a marker arriving after the preflight read forces a safe re-arm before the Redis CAS commits', async () => {
    const store = new RedisJobStore(transport());
    const stream = 'wa-marker-race-redis';
    const job = await store.createJob(stream, 'owner', 'conversation', 'tenant');
    const read = store.getJob.bind(store);
    let injected = false;
    jest.spyOn(store, 'getJob').mockImplementation(async (id) => {
      const snapshot = await read(id);
      if (id === stream && !injected) {
        injected = true;
        command('hset', [`stream:{${stream}}:job`, 'whatsAppActionRun', '1']);
      }
      return snapshot;
    });
    expect(
      await store.transitionStatus(stream, {
        from: 'running',
        to: 'aborted',
        expectCreatedAt: job.createdAt,
        patch: { completedAt: Date.now() },
      }),
    ).toBe(true);
    expect(await read(stream)).toMatchObject({
      whatsAppActionRun: true,
      terminalHostActionPending: true,
    });
    expect((await store.getTerminalHostActionJobs()).some((row) => row.streamId === stream)).toBe(
      true,
    );
  });
  test('expiry without its old pending payload retains the exact run reference for the terminal callback', async () => {
    const store = new RedisJobStore(transport());
    const stream = 'wa-expiry-redis';
    const job = await store.createJob(stream, 'owner', 'conversation', 'tenant');
    await store.updateJob(
      stream,
      { whatsAppActionRun: true, responseMessageId: 'assistant' },
      job.createdAt,
    );
    await store.transitionStatus(stream, {
      from: 'running',
      to: 'requires_action',
      expectCreatedAt: job.createdAt,
      patch: { pendingActionId: 'lost' },
    });
    expect(
      await store.transitionStatus(stream, {
        from: 'requires_action',
        to: 'aborted',
        expectCreatedAt: job.createdAt,
        expectActionId: 'lost',
        clear: ['pendingAction', 'pendingActionId'],
        patch: { completedAt: Date.now() },
      }),
    ).toBe(true);
    expect(await store.getJob(stream)).toMatchObject({
      status: 'aborted',
      terminalHostActionPending: true,
      responseMessageId: 'assistant',
      userId: 'owner',
      tenantId: 'tenant',
      conversationId: 'conversation',
      createdAt: job.createdAt,
    });
  });
  test('a stale expiry CAS cannot affect a replacement generation', async () => {
    const store = new RedisJobStore(transport());
    const old = await store.createJob('wa-stale-redis', 'owner', 'conversation', 'tenant');
    await store.updateJob('wa-stale-redis', { whatsAppActionRun: true }, old.createdAt);
    const fresh = await store.createJob('wa-stale-redis', 'owner', 'conversation', 'tenant');
    expect(
      await store.transitionStatus('wa-stale-redis', {
        from: 'running',
        to: 'aborted',
        expectCreatedAt: old.createdAt,
      }),
    ).toBe(false);
    expect(await store.getJob('wa-stale-redis')).toMatchObject({
      createdAt: fresh.createdAt,
      status: 'running',
    });
  });
});
