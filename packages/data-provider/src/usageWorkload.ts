/** Stable top-level workload IDs for cost reporting and future budget policies. */
export const USAGE_WORKLOAD_CATEGORIES = [
  'conversation',
  'browser',
  'files',
  'tasks',
  'whatsapp',
  'email',
  'calendar',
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

  // A source that combines multiple targets cannot be assigned to one task safely.
  if (module === 'multi_tool') return 'unclassified';
  if (module === 'unclassified') return 'unclassified';
  if (module === 'agent' && action === 'subagent') return 'background_ai';
  if (module === 'agent.general' || (module === 'agent' && action === 'general')) {
    return 'conversation';
  }
  if (module === 'agent') return 'unclassified';
  if (['conversation', 'chat'].includes(module)) return 'conversation';
  if (module === 'browser') return 'browser';
  if (module === 'filex') return 'files';
  if (module === 'whatsapp') return 'whatsapp';
  if (module === 'email') return 'email';
  if (module === 'calendar') return 'calendar';
  if (module === 'tasks' || module === 'tasks_work' || module === 'work_order') return 'tasks';
  if (module === 'chat.vision' || module === 'image_vision') return 'image_vision';
  if (module === 'web_search') return 'web_search';
  return 'unclassified';
}
