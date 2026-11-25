import { classifyUsageWorkload, USAGE_WORKLOAD_CATEGORIES } from './usageWorkload';

describe('classifyUsageWorkload', () => {
  it('exposes the agreed eleven report categories', () => {
    expect(USAGE_WORKLOAD_CATEGORIES).toHaveLength(11);
  });

  it.each([
    ['agent', 'general', 'unclassified'],
    ['agent.general', 'agent.respond', 'unclassified'],
    ['conversation', 'conversation_turn', 'conversation'],
    ['browser', 'browser_related_turn', 'browser'],
    ['browser', 'browser.search', 'browser'],
    ['filex', 'filex_related_turn', 'files'],
    ['filex', 'file_related_turn', 'files'],
    ['multi_tool', 'browser_filex_mixed_turn', 'unclassified'],
    ['whatsapp', 'summary', 'whatsapp'],
    ['email', 'crs_assess', 'email'],
    ['calendar', 'calendar_related_turn', 'calendar'],
    ['tasks', 'task_related_turn', 'tasks'],
    ['tasks_work', 'work_related_turn', 'tasks'],
    ['chat.vision', 'vision.inspect', 'image_vision'],
    ['web_search', 'web_search_related_turn', 'web_search'],
    ['agent', 'subagent', 'background_ai'],
  ] as const)('maps saved source %s/%s to %s', (moduleCode, actionCode, expected) => {
    expect(classifyUsageWorkload(moduleCode, actionCode)).toBe(expected);
  });

  it('does not guess a work type for an unrecognized source', () => {
    expect(classifyUsageWorkload('future-module', 'future-action')).toBe('unclassified');
  });

  it.each([
    ['voice', 'turn'],
    ['future-module', 'future-action'],
  ])('does not infer a category from unverified source %s/%s', (moduleCode, actionCode) => {
    expect(classifyUsageWorkload(moduleCode, actionCode)).toBe('unclassified');
  });
});
