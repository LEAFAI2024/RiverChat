import { MultiAgentGraph, Providers } from '@librechat/agents';
import { initializeContextLimit, computeEffectiveMaxContextTokens } from './budget';

it('reserves configured headroom exactly once through the real SDK', () => {
  const context = new MultiAgentGraph({
    agents: [
      {
        agentId: 'test',
        provider: Providers.OPENAI,
        maxContextTokens: computeEffectiveMaxContextTokens(0.2, 128000, 128000),
        summarizationConfig: { reserveRatio: 0.2 },
      },
    ],
    edges: [],
  }).agentContexts.get('test')!;
  const breakdown = context.getTokenBudgetBreakdown();
  expect(breakdown.maxContextTokens).toBe(128000);
  expect(breakdown.availableForMessages).toBe(102400);
});

it('preserves a smaller deployment limit and an unknown model-window contract', () => {
  expect(computeEffectiveMaxContextTokens(0.2, 128000, 50000)).toBe(50000);
  expect(computeEffectiveMaxContextTokens(0.2, 128000, undefined)).toBe(128000);
  expect(computeEffectiveMaxContextTokens(0.2, undefined, 50000)).toBe(50000);
  expect(computeEffectiveMaxContextTokens(undefined, 128000, 50000)).toBe(50000);
});

it('does not reserve headroom during default initialization, before the SDK sees the window', () => {
  const initial = initializeContextLimit(128000);
  const limit = computeEffectiveMaxContextTokens(0.2, 128000, initial);
  const context = new MultiAgentGraph({
    agents: [
      {
        agentId: 'default',
        provider: Providers.OPENAI,
        maxContextTokens: limit,
        summarizationConfig: { reserveRatio: 0.2 },
      },
    ],
    edges: [],
  }).agentContexts.get('default')!;
  expect(initial).toBe(128000);
  expect(context.getTokenBudgetBreakdown().availableForMessages).toBe(102400);
  expect(initializeContextLimit(128000, 50000)).toBe(50000);
  expect(initializeContextLimit(128000, 0)).toBe(128000);
});
