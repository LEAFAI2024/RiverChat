import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';

// Request-owned capabilities, never serialized into client/model arguments.
const bindings = new WeakMap<object, { agentId: string; tools: StructuredToolInterface[] }>();

export function bindLeafExecutionTools(
  response: object,
  agentId: string,
  tools: StructuredToolInterface[],
): void {
  bindings.set(response, { agentId, tools });
}

export function resolveLeafExecutionTools(
  response: object,
  provider: string | undefined,
  agentId: string | undefined,
  names: string[],
): StructuredToolInterface[] {
  const binding = bindings.get(response);
  if (provider !== 'leaf' || !binding || binding.agentId !== agentId) {
    return [];
  }
  return binding.tools.filter((tool) => names.includes(tool.name));
}
