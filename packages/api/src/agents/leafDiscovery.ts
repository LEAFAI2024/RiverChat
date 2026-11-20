import { createToolSearch, toJsonSchema } from '@librechat/agents';
import type { GenericTool, LCToolRegistry, LCTool } from '@librechat/agents';

const directlyAvailableRequestTools = new Set([
  'leaf_personal_contact_from_business_card',
  'leaf_calendar_list_appointments',
  'leaf_calendar_set_appointment',
  'leaf_calendar_update_appointment',
  'leaf_calendar_delete_appointment',
  'leaf_private_email_search',
  'leaf_private_email_message_read',
  'leaf_private_email_draft',
  'leaf_private_email_send',
  'leaf_openim_dm_send',
]);
/** Keep the catalog available; defer request-bound Agent messaging with other LEAF tools. */
export function discoverLeafTools(
  tools: GenericTool[],
  existingRegistry?: LCToolRegistry,
  existingDefinitions: LCTool[] = [],
  requestScopedDirectTools: readonly object[] = [],
): {
  registry: LCToolRegistry;
  deferred: boolean;
  tools: GenericTool[];
  definitions: LCTool[];
} {
  const registry = existingRegistry ?? new Map();
  const definitions = new Map(
    existingDefinitions.map((definition) => [definition.name, definition]),
  );
  const directTools: GenericTool[] = [];
  const requestScopedDirectToolSet = new Set(requestScopedDirectTools);
  let deferred = false;
  for (const candidate of tools) {
    if (
      candidate.name === 'leaf_capability_hub' ||
      candidate.name === 'leaf_messenger_hub_send' ||
      (directlyAvailableRequestTools.has(candidate.name) &&
        requestScopedDirectToolSet.has(candidate)) ||
      !candidate.name.startsWith('leaf_') ||
      !('schema' in candidate)
    ) {
      directTools.push(candidate);
      continue;
    }
    const tool = candidate;
    registry.set(tool.name, {
      ...registry.get(tool.name),
      name: tool.name,
      description: tool.description,
      parameters: toJsonSchema(tool.schema),
      allowed_callers: registry.get(tool.name)?.allowed_callers ?? ['direct'],
      defer_loading: true,
    });
    definitions.set(tool.name, registry.get(tool.name)!);
    deferred = true;
  }
  if (
    deferred &&
    !definitions.has('tool_search') &&
    !directTools.some((tool) => tool.name === 'tool_search')
  ) {
    directTools.push(createToolSearch({ mode: 'local', toolRegistry: registry }));
  }
  // Executors remain in the request-owned LEAF binding. Mixing their instances
  // with event definitions bypasses SDK deferral and duplicates schemas on restore.
  return {
    registry,
    deferred,
    tools: directTools,
    definitions: [...definitions.values()],
  };
}
