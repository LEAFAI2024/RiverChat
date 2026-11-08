import type { Agent } from 'librechat-data-provider';

export interface LeafMasterResolution {
  isMaster: boolean;
  configuredAgentId: string | null | undefined;
  authorize: (id: string) => Promise<boolean>;
  load: (id: string) => Promise<Agent | null>;
}

/** A verified Master's identity does not determine the platform model transport. */
export function resolveLeafMasterEndpoint(options: {
  isMaster: boolean;
  configuredAgentId: string | null | undefined;
  agentId: string;
  modelEndpoint: string | undefined;
  defaultEndpoint: string;
}): string {
  if (!options.isMaster || !options.configuredAgentId) return options.defaultEndpoint;
  if (
    options.agentId !== options.configuredAgentId ||
    !options.modelEndpoint ||
    options.modelEndpoint === 'agents'
  ) {
    throw new Error('MASTER_MODEL_ENDPOINT_INVALID');
  }
  return options.modelEndpoint;
}

/** Apply the administrator's saved definition only to a server-verified fixed Master chat. */
export async function resolveLeafMasterAgent(
  base: Agent,
  resolution: LeafMasterResolution,
): Promise<Agent> {
  if (!resolution.isMaster || !resolution.configuredAgentId) return base;
  if (!(await resolution.authorize(resolution.configuredAgentId)))
    throw new Error('MASTER_AGENT_ACCESS_DENIED');
  const configured = await resolution.load(resolution.configuredAgentId);
  if (!configured || configured.id !== resolution.configuredAgentId)
    throw new Error('MASTER_AGENT_UNAVAILABLE');
  if (configured.instructionsPrompt) throw new Error('MASTER_LINKED_PROMPT_UNSUPPORTED');

  const instructions = [base.instructions, configured.instructions]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join('\n\n');
  return {
    ...configured,
    id: configured.id,
    provider: base.provider,
    model: base.model,
    model_parameters: base.model_parameters,
    instructions,
    tools: [...new Set([...(base.tools ?? []), ...(configured.tools ?? [])])],
  };
}
