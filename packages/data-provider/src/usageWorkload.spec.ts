import {
  classifyUsageWorkload,
  USAGE_WORKLOAD_CATEGORIES,
  resolveUsageModuleFromCapabilityId,
} from './usageWorkload';

describe('classifyUsageWorkload', () => {
  it('exposes named categories without an unclassified bucket', () => {
    expect(USAGE_WORKLOAD_CATEGORIES).not.toContain('unclassified');
  });

  it.each([
    ['agent', 'general', 'conversation'],
    ['unclassified', 'unknown_tool_source', 'source_not_recorded'],
    ['other_integration', 'source_not_persisted', 'source_not_recorded'],
    ['multi_tool', 'mixed_task_round', 'mixed_work'],
    ['company_data', 'company_data_query', 'company_data'],
    ['wiki', 'wiki_related_turn', 'wiki'],
    ['tool_discovery', 'search', 'tool_discovery'],
    ['capability_hub', 'capability_discovery', 'capability_hub'],
    ['mcp_test_server', 'tool_lookup', 'mcp'],
    ['work_categories', 'category_search', 'work_categories'],
    ['report_generation', 'report_generate', 'report_generation'],
    ['leaf_custom_facilities_1234abcd', 'leaf_related_turn', 'other_leaf'],
    ['visitor', 'visitor_related_turn', 'visitor'],
    ['community', 'community_related_turn', 'community'],
    ['messaging', 'message_dispatch', 'messaging'],
    ['amenities', 'amenities_related_turn', 'amenities'],
    ['contacts', 'contact_related_turn', 'contacts'],
    ['matter', 'intent_capture', 'matter'],
    ['agent.general', 'agent.respond', 'conversation'],
    ['conversation', 'conversation_turn', 'conversation'],
    ['browser', 'browser_related_turn', 'browser'],
    ['browser', 'browser.search', 'browser'],
    ['filex', 'filex_related_turn', 'files'],
    ['filex', 'file_related_turn', 'files'],
    ['multi_tool', 'browser_filex_mixed_turn', 'mixed_work'],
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

  it('keeps unrecognized named integrations in a visible catch-all category', () => {
    expect(classifyUsageWorkload('future-module', 'future-action')).toBe('other_integration');
  });

  it('keeps missing source evidence in its own category', () => {
    expect(classifyUsageWorkload('source_not_recorded', 'source_not_recorded')).toBe(
      'source_not_recorded',
    );
  });

  it.each([
    ['rc.browser.page.navigate', 'browser'],
    ['rc.email.message.search', 'email'],
    ['rc.calendar.personal.read', 'calendar'],
    ['rc.filex.documents.search', 'filex'],
    ['rc.whatsapp.message.send', 'whatsapp'],
    ['rc.wiki.read', 'wiki'],
    ['leaf_private_email_search', 'email'],
    ['leaf_company_whatsapp_send', 'whatsapp'],
    ['leaf_sop_read_file', 'wiki'],
    ['mcp_vendor.tool', 'mcp'],
    ['rc.wiki.company-data.query', 'company_data'],
    ['rc.pms.category.search', 'work_categories'],
    ['rc.work.report.generate', 'report_generation'],
    ['rc.work.work-order.query', 'tasks'],
    ['rc.todo.reminder.create', 'tasks'],
    ['rc.matter.intent.capture', 'matter'],
    ['rc.messaging.formal-message.submit', 'messaging'],
    ['leaf_future_tool', 'other_leaf'],
    ['unregistered-capability', undefined],
  ] as const)('resolves capability %s to module %s', (capabilityId, expected) => {
    expect(resolveUsageModuleFromCapabilityId(capabilityId)).toBe(expected);
  });

  it.each([
    ['voice', 'turn'],
    ['future-module', 'future-action'],
  ])('does not infer a category from unverified source %s/%s', (moduleCode, actionCode) => {
    expect(classifyUsageWorkload(moduleCode, actionCode)).not.toBe('unclassified');
  });
});
