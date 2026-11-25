import {
  classifyUsageWorkload,
  USAGE_WORKLOAD_CATEGORIES,
} from './usageWorkload';

describe('classifyUsageWorkload', () => {
  it('exposes the agreed ten report categories', () => {
    expect(USAGE_WORKLOAD_CATEGORIES).toHaveLength(10);
  });

  it.each([
    ['agent', 'general', 'conversation'],
    ['agent.general', 'agent.respond', 'conversation'],
    ['browser', 'browser_related_turn', 'browser'],
    ['browser', 'browser.search', 'browser'],
    ['filex', 'filex_related_turn', 'files'],
    ['multi_tool', 'browser_filex_mixed_turn', 'conversation'],
    ['whatsapp', 'summary', 'whatsapp'],
    ['email', 'crs_assess', 'email'],
    ['agent', 'subagent', 'background_ai'],
  ] as const)(
    'maps saved source %s/%s to %s',
    (moduleCode, actionCode, expected) => {
      expect(classifyUsageWorkload(moduleCode, actionCode)).toBe(expected);
    },
  );

  it('does not guess a work type for an unrecognized source', () => {
    expect(classifyUsageWorkload('future-module', 'future-action')).toBe('unclassified');
  });

  it.each([
    ['tasks', 'work_order'],
    ['voice', 'turn'],
    ['chat.vision', 'image_input'],
    ['web_search', 'query'],
  ])('does not infer a category from unverified source %s/%s', (moduleCode, actionCode) => {
    expect(classifyUsageWorkload(moduleCode, actionCode)).toBe('unclassified');
  });
});
