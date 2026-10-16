import { resolveModelSpecEndpoint } from 'librechat-data-provider';
import type { TSpecsConfig } from 'librechat-data-provider';

type Selection = { endpoint?: string; model?: string; spec?: string; agent_id?: string };

/** The server's single enforced specification owns LEAF model selection. */
export function leafModelSelectionError(
  provider: string | undefined,
  specs: TSpecsConfig | undefined,
  selection: Selection,
): string | undefined {
  if (provider !== 'leaf') return;
  if (specs?.enforce !== true || specs.list?.length !== 1) return 'LEAF_MODEL_POLICY_REQUIRED';
  const spec = specs.list[0];
  if (!spec.preset.model || !spec.preset.endpoint || spec.preset.agent_id)
    return 'LEAF_MODEL_POLICY_REQUIRED';
  if (selection.endpoint !== resolveModelSpecEndpoint(spec) || selection.agent_id !== undefined)
    return 'LEAF_MODEL_SELECTION_DENIED';
}
