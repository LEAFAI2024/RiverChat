import type { Agent } from 'librechat-data-provider';
import {
  isLeafStaffAgentName,
  joinLeafAgentInstructions,
  LEAF_STAFF_ROLE_INSTRUCTIONS,
} from './leafRoleInstructions';

/** Use the initialized provider; the selected `agents` endpoint is only its UI wrapper. */
export function resolveLeafSpecialEndpoint(
  agentId: string,
  resolvedId: string,
  resolvedEndpoint?: string,
  selectedEndpoint?: string,
): string {
  if (
    !agentId ||
    agentId !== resolvedId ||
    !resolvedEndpoint ||
    resolvedEndpoint === 'agents' ||
    (selectedEndpoint != null &&
      selectedEndpoint !== 'agents' &&
      selectedEndpoint !== resolvedEndpoint)
  )
    throw new Error('SPECIAL_AGENT_MODEL_ENDPOINT_INVALID');
  return resolvedEndpoint;
}

/** Resolve only a server-bound specialist and retain the platform's model and tools. */
export async function resolveLeafSpecialAgent(
  base: Agent,
  binding: {
    agentId: string;
    authorize: (id: string) => Promise<boolean>;
    load: (id: string) => Promise<Agent | null>;
  },
): Promise<Agent> {
  if (!binding.agentId) throw new Error('SPECIAL_AGENT_BINDING_REQUIRED');
  if (!(await binding.authorize(binding.agentId))) throw new Error('SPECIAL_AGENT_ACCESS_DENIED');
  const agent = await binding.load(binding.agentId);
  if (!agent || agent.id !== binding.agentId) throw new Error('SPECIAL_AGENT_UNAVAILABLE');
  if (agent.instructionsPrompt) throw new Error('SPECIAL_AGENT_LINKED_PROMPT_UNSUPPORTED');
  if (agent.edges?.length || agent.agent_ids?.length || agent.subagents)
    throw new Error('SPECIAL_AGENT_DELEGATION_UNSUPPORTED');
  return {
    ...base,
    id: agent.id,
    name: agent.name,
    description: agent.description,
    avatar: agent.avatar,
    provider: base.provider,
    model: base.model,
    model_parameters: base.model_parameters,
    instructions: joinLeafAgentInstructions(
      base.instructions,
      agent.instructions,
      isLeafStaffAgentName(agent.name) ? LEAF_STAFF_ROLE_INSTRUCTIONS : undefined,
    ),
    tools: base.tools,
    tool_resources: base.tool_resources,
  };
}
