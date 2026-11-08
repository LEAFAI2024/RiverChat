import { parseEphemeralAgentId, resolveModelSpecEndpoint } from 'librechat-data-provider';
import type { TSpecsConfig } from 'librechat-data-provider';

/** Values supplied by the server's endpoint builder, never by the request body. */
export type PrivateEmailInitialAssistant = {
  assistant?: { id?: string; provider?: string; model?: string };
  modelSpecs?: TSpecsConfig;
  spec?: string;
};

export function isPrivateEmailInitialAssistant(
  input: PrivateEmailInitialAssistant & { endpoint: string; initialAgentId: string | null },
): boolean {
  if (input.endpoint === 'agents') {
    // The persisted-agent route has its own resource ACL in the server middleware.
    return (
      input.initialAgentId !== null &&
      input.initialAgentId.startsWith('agent_') &&
      input.assistant?.id === input.initialAgentId &&
      !!input.assistant.provider &&
      !!input.assistant.model
    );
  }
  if (input.endpoint !== 'openAI' || input.initialAgentId !== null) return false;
  const { assistant, modelSpecs } = input;
  if (modelSpecs?.enforce !== true || modelSpecs.list?.length !== 1) return false;
  const spec = modelSpecs.list[0];
  if (
    input.spec !== spec.name ||
    resolveModelSpecEndpoint(spec) !== input.endpoint ||
    spec.preset.agent_id ||
    !spec.preset.model ||
    assistant?.provider !== input.endpoint ||
    assistant.model !== spec.preset.model ||
    !assistant.id
  )
    return false;
  const identity = parseEphemeralAgentId(assistant.id);
  return identity?.endpoint === input.endpoint && identity.model === assistant.model;
}
