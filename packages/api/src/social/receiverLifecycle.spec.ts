import type { AgentReceiverStatus } from './receiverLifecycle';
import { createAgentReceiverLifecycle } from './receiverLifecycle';

function setup(onStatus?: (status: AgentReceiverStatus) => void) {
  let agents = [{ id: 'staff', tenantId: 'tenant' }];
  const children = new Map<string, { start: jest.Mock; stop: jest.Mock; isReady: jest.Mock }>();
  const listAgents = jest.fn(async () => agents);
  const ensureIdentity = jest.fn(
    async (_selector: { agentId: string; tenantId: string }): Promise<void> => undefined,
  );
  const onError = jest.fn();
  const createReceiver = jest.fn(({ agentId }: { agentId: string }) => {
    const child = {
      start: jest.fn(async () => undefined),
      stop: jest.fn(async () => undefined),
      isReady: jest.fn(() => true),
    };
    children.set(agentId, child);
    return child;
  });
  const lifecycle = createAgentReceiverLifecycle({
    tenantId: 'tenant',
    intervalMs: 30000,
    listAgents,
    ensureIdentity,
    createReceiver,
    onError,
    onStatus,
  });
  return {
    lifecycle,
    children,
    listAgents,
    ensureIdentity,
    createReceiver,
    onError,
    onStatus,
    setAgents: (next: typeof agents) => {
      agents = next;
    },
  };
}

it('reports lifecycle start stage without exposing status callback error text', async () => {
  const s = setup(() => {
    throw new Error('PRIVATE_STATUS_DETAIL');
  });
  await s.lifecycle.start();
  expect(s.onError.mock.calls).toEqual([
    ['OPENIM_AGENT_RECEIVER_STAGE_LIFECYCLE_START'],
    ['OPENIM_AGENT_LIFECYCLE_FAILED'],
  ]);
  expect(JSON.stringify(s.onError.mock.calls)).not.toContain('PRIVATE_STATUS_DETAIL');
  await s.lifecycle.stop();
});

it('discovers existing and newly saved Agents without a receiver allowlist', async () => {
  const s = setup();
  try {
    await s.lifecycle.start();
    s.setAgents(['staff', 'marketing', 'sales'].map((id) => ({ id, tenantId: 'tenant' })));
    await s.lifecycle.refresh();
    expect([...s.children.keys()]).toEqual(['staff', 'marketing', 'sales']);
    expect(s.children.get('staff')!.start).toHaveBeenCalledTimes(1);
    expect(s.ensureIdentity).toHaveBeenCalledWith({ tenantId: 'tenant', agentId: 'marketing' });
    expect(s.lifecycle.isReady()).toBe(true);
  } finally {
    await s.lifecycle.stop();
  }
});

it('stops removed Agents while retaining unrelated receivers', async () => {
  const s = setup();
  try {
    await s.lifecycle.start();
    s.setAgents([{ id: 'sales', tenantId: 'tenant' }]);
    await s.lifecycle.refresh();
    expect(s.children.get('staff')!.stop).toHaveBeenCalledTimes(1);
    expect(s.children.get('sales')!.start).toHaveBeenCalledTimes(1);
  } finally {
    await s.lifecycle.stop();
  }
});

it('stops a revoked identity and reports registration failure without blocking other Agents', async () => {
  const s = setup();
  try {
    await s.lifecycle.start();
    s.setAgents(['staff', 'sales'].map((id) => ({ id, tenantId: 'tenant' })));
    s.ensureIdentity.mockImplementation(async (selector?: { agentId: string }) => {
      if (selector?.agentId === 'staff') throw new Error('REVOKED_PRIVATE_DETAIL');
    });
    await s.lifecycle.refresh();
    expect(s.children.get('staff')!.stop).toHaveBeenCalledTimes(1);
    expect(s.children.get('sales')!.start).toHaveBeenCalledTimes(1);
    expect(s.onError).toHaveBeenCalledWith('OPENIM_AGENT_REGISTRATION_UNAVAILABLE');
    expect(s.lifecycle.isReady()).toBe(false);
  } finally {
    await s.lifecycle.stop();
  }
});

it('rejects cross-tenant inventory before provisioning', async () => {
  const s = setup();
  s.setAgents([{ id: 'other', tenantId: 'other' }]);
  try {
    await s.lifecycle.start();
    expect(s.ensureIdentity).not.toHaveBeenCalled();
    expect(s.createReceiver).not.toHaveBeenCalled();
    expect(s.lifecycle.isReady()).toBe(false);
  } finally {
    await s.lifecycle.stop();
  }
});

it('stops receivers when inventory becomes unavailable', async () => {
  const s = setup();
  try {
    await s.lifecycle.start();
    s.listAgents.mockRejectedValueOnce(new Error('PRIVATE_DATABASE_DETAIL'));
    await s.lifecycle.refresh();
    expect(s.children.get('staff')!.stop).toHaveBeenCalledTimes(1);
    expect(s.onError).toHaveBeenCalledWith('OPENIM_AGENT_INVENTORY_UNAVAILABLE');
    expect(s.lifecycle.isReady()).toBe(false);
  } finally {
    await s.lifecycle.stop();
  }
});

it('does not start a receiver when shutdown occurs during identity provisioning', async () => {
  const s = setup();
  let release!: () => void;
  let entered!: () => void;
  const provisioning = new Promise<void>((resolve) => {
    entered = resolve;
  });
  s.ensureIdentity.mockImplementationOnce(() => {
    entered();
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  const starting = s.lifecycle.start();
  await provisioning;
  const stopping = s.lifecycle.stop();
  release();
  await Promise.all([starting, stopping]);
  expect(s.createReceiver).not.toHaveBeenCalled();
  expect(s.lifecycle.isReady()).toBe(false);
});

it('automatically picks up a new Agent on the configured inventory interval', async () => {
  jest.useFakeTimers();
  const s = setup();
  try {
    await s.lifecycle.start();
    s.setAgents(['staff', 'marketing'].map((id) => ({ id, tenantId: 'tenant' })));
    await jest.advanceTimersByTimeAsync(30000);
    expect(s.children.get('marketing')!.start).toHaveBeenCalledTimes(1);
    expect(s.lifecycle.isReady()).toBe(true);
  } finally {
    await s.lifecycle.stop();
    jest.useRealTimers();
  }
});

it('keeps ownership of an unconfirmed shutdown rather than creating a duplicate receiver', async () => {
  const s = setup();
  try {
    await s.lifecycle.start();
    const original = s.children.get('staff')!;
    original.stop.mockRejectedValueOnce(new Error('SHUTDOWN_UNCONFIRMED'));
    s.setAgents([]);
    await expect(s.lifecycle.refresh()).rejects.toThrow('SHUTDOWN_UNCONFIRMED');
    s.setAgents([{ id: 'staff', tenantId: 'tenant' }]);
    await s.lifecycle.refresh();
    expect(s.createReceiver).toHaveBeenCalledTimes(1);
  } finally {
    await s.lifecycle.stop();
  }
});
