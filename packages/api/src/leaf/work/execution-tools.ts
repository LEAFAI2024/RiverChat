import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';

export interface LeafExecutionUsageSource {
  toolName: string;
  moduleCode: string;
  actionCode: string;
}

export function createLeafExecutionUsageSources(
  entries: ReadonlyArray<readonly [string, Omit<LeafExecutionUsageSource, 'toolName'>]>,
): ReadonlyMap<string, LeafExecutionUsageSource> {
  const result = new Map<string, LeafExecutionUsageSource>();
  for (const [name, source] of entries) {
    const existing = result.get(name);
    if (
      existing &&
      (existing.moduleCode !== source.moduleCode || existing.actionCode !== source.actionCode)
    ) {
      throw new Error('Conflicting LEAF execution usage source');
    }
    if (!existing) result.set(name, { toolName: name, ...source });
  }
  return result;
}

// Request-owned capabilities, never serialized into client/model arguments.
interface AgentExecutionBinding {
  tools: StructuredToolInterface[];
  usageSources: ReadonlyMap<string, LeafExecutionUsageSource>;
}

const bindings = new WeakMap<object, Map<string, AgentExecutionBinding>>();

export function bindLeafExecutionTools(
  response: object,
  agentId: string,
  tools: StructuredToolInterface[],
  usageSources: ReadonlyMap<string, LeafExecutionUsageSource> = new Map(),
): void {
  let byAgent = bindings.get(response);
  if (!byAgent) {
    byAgent = new Map();
    bindings.set(response, byAgent);
  }
  byAgent.set(agentId, { tools, usageSources });
}

export function resolveLeafExecutionTools(
  response: object,
  provider: string | undefined,
  agentId: string | undefined,
  names: string[],
): StructuredToolInterface[] {
  const binding = agentId ? bindings.get(response)?.get(agentId) : undefined;
  if (provider !== 'leaf' || !binding) {
    return [];
  }
  return binding.tools.filter((tool) => names.includes(tool.name));
}

/** Resolve only request-bound server metadata for tools that actually executed. */
export function resolveLeafExecutionUsageSources(
  response: object,
  provider: string | undefined,
  agentId: string | undefined,
  names: string[],
): LeafExecutionUsageSource[] {
  const binding = agentId ? bindings.get(response)?.get(agentId) : undefined;
  if (provider !== 'leaf' || !binding) return [];
  return [...new Set(names)].flatMap((name) => {
    const source = binding.usageSources.get(name);
    return source == null ? [] : [source];
  });
}
