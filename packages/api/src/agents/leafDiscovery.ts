import { createToolSearch, toJsonSchema } from '@librechat/agents';
import type { GenericTool, LCToolRegistry, LCTool } from '@librechat/agents';

/** Keep the catalog available and defer LEAF execution tools without changing their callbacks. */
export function discoverLeafTools(
  tools: GenericTool[],
  existingRegistry?: LCToolRegistry,
  existingDefinitions: LCTool[] = [],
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
  let deferred = false;
  for (const candidate of tools) {
    if (
      candidate.name === 'leaf_capability_hub' ||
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
