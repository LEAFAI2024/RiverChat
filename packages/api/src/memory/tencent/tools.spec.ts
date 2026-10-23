import type { TencentMemoryRuntime } from './runtime';
import {
  bindTencentMemoryTools,
  createTencentMemoryTools,
  resolveTencentMemoryTools,
} from './tools';

function setup(tokenLimit = 768, maxCalls = 2) {
  const runtime: TencentMemoryRuntime = {
    reserveBudget: jest.fn().mockResolvedValue({ ok: true, tokens: 768 }),
    recall: jest.fn().mockResolvedValue({
      status: 'ready',
      content: 'x'.repeat(400),
      entries: ['memory'],
      generation: 'g1',
    }),
    capture: jest.fn(),
    drain: jest.fn(),
  };
  const [tool] = createTencentMemoryTools({
    runtime,
    countTokens: (text) => text.length,
    tokenLimit,
    maxCalls,
  });
  return { runtime, tool };
}

it('does no retrieval merely by registering the tool', () => {
  const { runtime } = setup();
  expect(runtime.recall).not.toHaveBeenCalled();
});

it('does not query when the durable turn reservation rejects a resumed call', async () => {
  const { runtime, tool } = setup();
  jest
    .mocked(runtime.reserveBudget)
    .mockResolvedValue({ ok: false, code: 'MEMORY_TURN_BUDGET_REACHED' });
  expect(await tool.invoke({ query: 'Bangkok' })).toBe('MEMORY_TURN_BUDGET_REACHED');
  expect(runtime.recall).not.toHaveBeenCalled();
});

it('uses the durable reservation even when the local factory has a larger allowance', async () => {
  const { runtime, tool } = setup();
  jest.mocked(runtime.reserveBudget).mockResolvedValue({ ok: true, tokens: 384 });
  expect(await tool.invoke({ query: 'Bangkok' })).toBe('MEMORY_TURN_BUDGET_REACHED');
  expect(runtime.recall).toHaveBeenCalledWith('Bangkok', expect.any(Function), {
    includeProfile: undefined,
    tokenLimit: 384,
  });
});

it('binds the executable instance behind its event-driven definition without sharing it with another agent or response', async () => {
  const { runtime, tool } = setup();
  const response = {};
  const definitions = bindTencentMemoryTools(response, 'primary', [tool]);
  expect(definitions).toEqual([
    expect.objectContaining({
      name: 'search_memory',
      parameters: expect.objectContaining({ type: 'object' }),
    }),
  ]);
  expect(resolveTencentMemoryTools({}, 'primary', ['search_memory'])).toEqual([]);
  expect(resolveTencentMemoryTools(response, 'child', ['search_memory'])).toEqual([]);
  expect(resolveTencentMemoryTools(response, 'primary', ['search_memory'], { depth: 1 })).toEqual(
    [],
  );
  const [executor] = resolveTencentMemoryTools(response, 'primary', ['search_memory']);
  await executor.invoke({ query: 'Bangkok' });
  expect(runtime.recall).toHaveBeenCalledTimes(1);
});

it('shares one budget across concurrent calls rather than multiplying the allowance', async () => {
  const { runtime, tool } = setup();
  const results = await Promise.all([
    tool.invoke({ query: 'Bangkok' }),
    tool.invoke({ query: 'KL' }),
    tool.invoke({ query: 'Taiwan' }),
  ]);
  expect(results).toEqual([
    'x'.repeat(400),
    'MEMORY_TURN_BUDGET_REACHED',
    'MEMORY_TURN_BUDGET_REACHED',
  ]);
  expect(runtime.recall).toHaveBeenCalledTimes(2);
  expect(runtime.recall).toHaveBeenNthCalledWith(1, 'Bangkok', expect.any(Function), {
    includeProfile: undefined,
    tokenLimit: 768,
  });
  expect(runtime.recall).toHaveBeenNthCalledWith(2, 'KL', expect.any(Function), {
    includeProfile: undefined,
    tokenLimit: 368,
  });
});

it('caps failed searches too, without pretending the failure means no memory exists', async () => {
  const { runtime, tool } = setup();
  jest
    .mocked(runtime.recall)
    .mockResolvedValue({ status: 'unavailable', code: 'MEMORY_TIMEOUT', content: '', entries: [] });
  expect(await tool.invoke({ query: 'Bangkok' })).toContain('unavailable');
  expect(await tool.invoke({ query: 'Bangkok' })).toContain('unavailable');
  expect(await tool.invoke({ query: 'Bangkok' })).toBe('MEMORY_TURN_BUDGET_REACHED');
  expect(runtime.recall).toHaveBeenCalledTimes(2);
});

it('creates independent budgets for separate model turns', async () => {
  const first = setup(400, 1);
  const second = setup(400, 1);
  expect(await first.tool.invoke({ query: 'Bangkok' })).toHaveLength(400);
  expect(await first.tool.invoke({ query: 'KL' })).toBe('MEMORY_TURN_BUDGET_REACHED');
  expect(await second.tool.invoke({ query: 'KL' })).toHaveLength(400);
});
