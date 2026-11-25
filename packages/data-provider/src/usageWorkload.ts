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
  if (['agent', 'chat', 'agent.general'].includes(module)) return 'conversation';
  if (module === 'browser') return 'browser';
  if (module === 'filex') return 'files';
  if (module === 'whatsapp') return 'whatsapp';
  if (module === 'email') return 'email';
  return 'unclassified';
}
