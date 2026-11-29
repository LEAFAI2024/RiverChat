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
  'mixed_work',
  'company_data',
  'wiki',
  'tool_discovery',
  'capability_hub',
  'mcp',
  'visitor',
  'community',
  'messaging',
  'amenities',
  'contacts',
  'matter',
  'work_categories',
  'report_generation',
  'other_leaf',
  'other_integration',
  'source_not_recorded',
] as const;

export type UsageWorkloadCategory = (typeof USAGE_WORKLOAD_CATEGORIES)[number];
export type UsageWorkloadAttribution = UsageWorkloadCategory;

function moduleCodeForCapabilityPrefix(prefix: string): UsageWorkloadCategory | 'filex' | 'tasks' {
  if (prefix === 'agent' || prefix === 'chat' || prefix === 'conversation') return 'conversation';
  if (prefix === 'task' || prefix === 'work_order') return 'tasks';
  return prefix as UsageWorkloadCategory | 'filex' | 'tasks';
}

/**
 * Capability ID prefixes are server-issued module evidence. Keep this registry
 * shared by the API writer and database readback so a capability is never
 * assigned one workload at write time and another during aggregation.
 */
export const CAPABILITY_USAGE_MODULE_RULES: ReadonlyArray<{
  prefix: string;
  moduleCode: UsageWorkloadCategory | 'filex' | 'tasks';
}> = [
  { prefix: 'rc.wiki.company-data.', moduleCode: 'company_data' },
  { prefix: 'rc.pms.category.', moduleCode: 'work_categories' },
  { prefix: 'rc.work.report.', moduleCode: 'report_generation' },
  { prefix: 'rc.work.work-order.', moduleCode: 'tasks' },
  { prefix: 'rc.todo.', moduleCode: 'tasks' },
  { prefix: 'rc.matter.', moduleCode: 'matter' },
  { prefix: 'rc.messaging.formal-message.', moduleCode: 'messaging' },
  { prefix: 'rc.browser.', moduleCode: 'browser' },
  { prefix: 'rc.calendar.', moduleCode: 'calendar' },
  { prefix: 'rc.email.', moduleCode: 'email' },
  { prefix: 'rc.filex.', moduleCode: 'filex' },
  { prefix: 'rc.whatsapp.', moduleCode: 'whatsapp' },
  { prefix: 'rc.wiki.', moduleCode: 'wiki' },
  ...[
    'browser',
    'conversation',
    'chat',
    'agent',
    'filex',
    'tasks',
    'task',
    'work_order',
    'email',
    'whatsapp',
    'calendar',
    'contacts',
    'web_search',
    'image_vision',
    'visitor',
    'community',
    'amenities',
    'wiki',
    'matter',
    'work_categories',
    'report_generation',
    'company_data',
    'capability_hub',
    'tool_discovery',
  ].map((prefix) => ({
    prefix: `${prefix}.`,
    moduleCode: moduleCodeForCapabilityPrefix(prefix),
  })),
  { prefix: 'mcp_', moduleCode: 'mcp' },
  { prefix: 'leaf_private_email_', moduleCode: 'email' },
  { prefix: 'leaf_email_', moduleCode: 'email' },
  { prefix: 'leaf_calendar_', moduleCode: 'calendar' },
  { prefix: 'leaf_company_whatsapp_', moduleCode: 'whatsapp' },
  { prefix: 'leaf_pms_', moduleCode: 'tasks' },
  { prefix: 'leaf_todo_', moduleCode: 'tasks' },
  { prefix: 'leaf_filex_', moduleCode: 'filex' },
  { prefix: 'leaf_sop_', moduleCode: 'wiki' },
  { prefix: 'leaf_', moduleCode: 'other_leaf' },
];

/** Resolve a server-issued capability ID to its canonical workload module. */
export function resolveUsageModuleFromCapabilityId(capabilityId: unknown): string | undefined {
  if (typeof capabilityId !== 'string') return undefined;
  const normalized = capabilityId.trim().toLowerCase();
  if (!normalized) return undefined;
  return CAPABILITY_USAGE_MODULE_RULES.find(({ prefix }) => normalized.startsWith(prefix))
    ?.moduleCode;
}

/**
 * Canonical, ordered source-code rules shared by API display mapping and the
 * database aggregation pipeline. Keep exact exceptions before broad rules.
 */
export const USAGE_WORKLOAD_RULES: ReadonlyArray<{
  category: UsageWorkloadCategory;
  moduleCodes?: readonly string[];
  modulePrefixes?: readonly string[];
  actionCodes?: readonly string[];
}> = [
  { category: 'background_ai', moduleCodes: ['agent'], actionCodes: ['subagent'] },
  { category: 'conversation', moduleCodes: ['agent'], actionCodes: ['general'] },
  { category: 'conversation', moduleCodes: ['agent.general'] },
  { category: 'background_ai', moduleCodes: ['agent'] },
  { category: 'mixed_work', moduleCodes: ['multi_tool'] },
  { category: 'source_not_recorded', moduleCodes: ['unclassified', 'legacy_usage'] },
  {
    category: 'source_not_recorded',
    moduleCodes: ['other_integration'],
    actionCodes: ['source_not_persisted'],
  },
  { category: 'source_not_recorded', moduleCodes: ['source_not_recorded'] },
  { category: 'conversation', moduleCodes: ['conversation', 'chat'] },
  { category: 'company_data', moduleCodes: ['company_data'] },
  { category: 'wiki', moduleCodes: ['wiki'] },
  { category: 'tool_discovery', moduleCodes: ['tool_discovery'] },
  { category: 'capability_hub', moduleCodes: ['capability_hub'] },
  { category: 'mcp', modulePrefixes: ['mcp_'] },
  { category: 'visitor', moduleCodes: ['visitor'] },
  { category: 'community', moduleCodes: ['community'] },
  { category: 'messaging', moduleCodes: ['messaging'] },
  { category: 'amenities', moduleCodes: ['amenities'] },
  { category: 'contacts', moduleCodes: ['contacts'] },
  { category: 'matter', moduleCodes: ['matter'] },
  { category: 'work_categories', moduleCodes: ['work_categories'] },
  { category: 'report_generation', moduleCodes: ['report_generation'] },
  { category: 'other_leaf', moduleCodes: ['other_leaf'], modulePrefixes: ['leaf_'] },
  { category: 'other_integration', moduleCodes: ['other_integration'] },
  { category: 'browser', moduleCodes: ['browser'] },
  { category: 'files', moduleCodes: ['filex'] },
  { category: 'tasks', moduleCodes: ['tasks', 'tasks_work', 'work_order'] },
  { category: 'whatsapp', moduleCodes: ['whatsapp'] },
  { category: 'email', moduleCodes: ['email'] },
  { category: 'calendar', moduleCodes: ['calendar'] },
  { category: 'voice', moduleCodes: ['voice'] },
  { category: 'image_vision', moduleCodes: ['image_vision', 'chat.vision'] },
  { category: 'web_search', moduleCodes: ['web_search'] },
];

/** Maps persisted server source codes to a stable report/budget category. */
export function classifyUsageWorkload(
  moduleCode: string,
  actionCode?: string,
): UsageWorkloadAttribution {
  const module = moduleCode.toLowerCase();
  const action = actionCode?.toLowerCase();

  return (
    USAGE_WORKLOAD_RULES.find((rule) => {
      const matchesModule =
        rule.moduleCodes?.includes(module) === true ||
        rule.modulePrefixes?.some((prefix) => module.startsWith(prefix)) === true;
      const matchesAction = rule.actionCodes == null || rule.actionCodes.includes(action ?? '');
      return matchesModule && matchesAction;
    })?.category ?? 'other_integration'
  );
}
