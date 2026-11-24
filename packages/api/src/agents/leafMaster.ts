import type { Agent } from 'librechat-data-provider';
import { joinLeafAgentInstructions, LEAF_MASTER_ROLE_INSTRUCTIONS } from './leafRoleInstructions';

export interface LeafMasterResolution {
  isMaster: boolean;
  configuredAgentId: string | null | undefined;
  authorize: (id: string) => Promise<boolean>;
  load: (id: string) => Promise<Agent | null>;
}

/** The tenant comes from the admitted LEAF session, never the client or an optional user field. */
export function leafMasterAgentFilter(
  id: string,
  tenantId: string | undefined,
): { id: string; tenantId: string } {
  if (!tenantId) throw new Error('MASTER_TENANT_UNAVAILABLE');
  return { id, tenantId };
}

/** A verified Master's identity does not determine the platform model transport. */
export function resolveLeafMasterEndpoint(options: {
  isMaster: boolean;
  configuredAgentId: string | null | undefined;
  agentId: string;
  modelEndpoint: string | undefined;
  defaultEndpoint: string;
  enforcedPresetAgentId?: string;
  initializedModelEndpoint?: string;
}): string {
  if (!options.isMaster || !options.configuredAgentId) return options.defaultEndpoint;
  if (options.agentId !== options.configuredAgentId) {
    throw new Error('MASTER_MODEL_ENDPOINT_INVALID');
  }
  const endpoint =
    options.modelEndpoint === 'agents' &&
    options.enforcedPresetAgentId === options.configuredAgentId
      ? options.initializedModelEndpoint
      : options.modelEndpoint;
  if (!endpoint || endpoint === 'agents') {
    throw new Error('MASTER_MODEL_ENDPOINT_INVALID');
  }
  return endpoint;
}

/** Apply the administrator's saved definition only to a server-verified fixed Master chat. */
export async function resolveLeafMasterAgent(
  base: Agent,
  resolution: LeafMasterResolution,
): Promise<Agent> {
  if (!resolution.isMaster) return base;
  if (!resolution.configuredAgentId) {
    return {
      ...base,
      instructions: joinLeafAgentInstructions(base.instructions, LEAF_MASTER_ROLE_INSTRUCTIONS),
    };
  }
  if (!(await resolution.authorize(resolution.configuredAgentId)))
    throw new Error('MASTER_AGENT_ACCESS_DENIED');
  const configured = await resolution.load(resolution.configuredAgentId);
  if (!configured || configured.id !== resolution.configuredAgentId)
    throw new Error('MASTER_AGENT_UNAVAILABLE');
  if (configured.instructionsPrompt) throw new Error('MASTER_LINKED_PROMPT_UNSUPPORTED');

  const instructions = joinLeafAgentInstructions(
    base.instructions,
    configured.instructions,
    LEAF_MASTER_ROLE_INSTRUCTIONS,
  );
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
