/** Stable top-level workload IDs for cost reporting and future budget policies. */
export const USAGE_WORKLOAD_CATEGORIES = [
  'conversation',
  'browser',
  'files',
  'tasks',
  'whatsapp',
  'email',
  'voice',
  'image_vision',
  'web_search',
  'background_ai',
] as const;

export type UsageWorkloadCategory = (typeof USAGE_WORKLOAD_CATEGORIES)[number];
export type UsageWorkloadAttribution = UsageWorkloadCategory | 'unclassified';

/** Maps persisted server source codes to a stable report/budget category. */
export function classifyUsageWorkload(
  moduleCode: string,
  actionCode?: string,
): UsageWorkloadAttribution {
  const module = moduleCode.toLowerCase();
  const action = actionCode?.toLowerCase();

  // One model bill for a mixed turn stays in Conversation; it is never duplicated across tools.
  if (module === 'multi_tool') return 'conversation';
  if (module === 'unclassified') return 'unclassified';
  if (module === 'agent' && action === 'subagent') return 'background_ai';
  if (
    ['conversation', 'chat', 'chat.assistant', 'assistant', 'agent', 'agent.general'].includes(
      module,
    )
  ) {
    return 'conversation';
  }
  if (module === 'browser' || module.startsWith('browser.')) return 'browser';
  if (
    ['file', 'files', 'filex', 'rag', 'embedding'].includes(module) ||
    module.startsWith('file.') ||
    module.startsWith('filex.') ||
    module.startsWith('files.')
  ) {
    return 'files';
  }
  if (['tasks', 'tasks_work', 'work_orders'].includes(module)) return 'tasks';
  if (module === 'whatsapp' || module.startsWith('whatsapp.')) return 'whatsapp';
  if (module === 'email' || module.startsWith('email.')) return 'email';
  if (module === 'voice' || module.startsWith('voice.')) return 'voice';
  if (['image_vision', 'chat.vision'].includes(module)) return 'image_vision';
  if (['web_search', 'web.search', 'online_research'].includes(module)) return 'web_search';
  if (['background_ai', 'scheduled_ai', 'scheduled_job'].includes(module)) return 'background_ai';
  return 'unclassified';
}
