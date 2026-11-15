import { resolveModelSpecEndpoint } from 'librechat-data-provider';
import type { TSpecsConfig } from 'librechat-data-provider';

type Selection = { endpoint?: string; model?: string; spec?: string; agent_id?: string };

type AuthorizedAgentModel = { provider?: string; model?: string | null };

/** The server's single enforced specification owns LEAF model selection. */
export function leafModelSelectionError(
  provider: string | undefined,
  specs: TSpecsConfig | undefined,
  selection: Selection,
): string | undefined {
  if (provider !== 'leaf') return;
  if (specs?.enforce !== true || specs.list?.length !== 1) return 'LEAF_MODEL_POLICY_REQUIRED';
  const spec = specs.list[0];
  if (!spec.preset.endpoint || (!spec.preset.model && !spec.preset.agent_id))
    return 'LEAF_MODEL_POLICY_REQUIRED';
  if (
    selection.endpoint !== resolveModelSpecEndpoint(spec) ||
    (selection.agent_id !== undefined && selection.agent_id !== spec.preset.agent_id)
  )
    return 'LEAF_MODEL_SELECTION_DENIED';
}

/** Checks the single approved model, including saved Agent requests from background workers. */
export function enforcedModelSelectionError(
  specs: TSpecsConfig | undefined,
  selection: Selection,
  authorizedAgentModel?: AuthorizedAgentModel,
): string | undefined {
  if (specs?.enforce !== true || specs.list?.length !== 1) return 'LEAF_MODEL_POLICY_REQUIRED';
  const spec = specs.list[0];
  if (!spec.preset.model || !spec.preset.endpoint || spec.preset.agent_id)
    return 'LEAF_MODEL_POLICY_REQUIRED';
  if (selection.endpoint === 'agents') {
    const expectedProvider = resolveModelSpecEndpoint(spec);
    const storedProvider = authorizedAgentModel?.provider;
    const storedModel = authorizedAgentModel?.model;
    if (
      !selection.agent_id ||
      typeof expectedProvider !== 'string' ||
      typeof storedProvider !== 'string' ||
      !storedProvider ||
      typeof storedModel !== 'string' ||
      !storedModel ||
      storedProvider.toLowerCase() !== expectedProvider.toLowerCase() ||
      storedModel !== spec.preset.model
    ) {
      return 'LEAF_MODEL_SELECTION_DENIED';
    }
    return;
  }
  if (selection.endpoint !== resolveModelSpecEndpoint(spec) || selection.agent_id !== undefined)
    return 'LEAF_MODEL_SELECTION_DENIED';
}
