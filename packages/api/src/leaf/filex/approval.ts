export const filexWriteToolNames: readonly string[] = [
  'leaf_filex_copy',
  'leaf_filex_move',
  'leaf_filex_delete',
  'leaf_filex_create_folder',
];
export const filexCreateFileToolName = 'leaf_filex_create_file';

function hasToolAskApproval(
  policy: { enabled?: boolean; ask?: readonly string[] } | undefined,
  toolName: string,
  originalUrl: string,
): boolean {
  const requiresApproval =
    policy?.ask?.some((pattern) => {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`^${escaped.replace(/\*/g, '.*')}$`).test(toolName);
    }) === true;
  return policy?.enabled === true && requiresApproval && /^\/api\/agents\/chat\//.test(originalUrl);
}

/** Match the same effective policy the Agent SDK uses before invoking a tool. */
export function hasFilexWriteApproval(
  policy: { enabled?: boolean; ask?: readonly string[] } | undefined,
  originalUrl: string,
): boolean {
  return filexWriteToolNames.every((name) => hasToolAskApproval(policy, name, originalUrl));
}

export function hasFilexCreateFileApproval(
  policy: { enabled?: boolean; ask?: readonly string[] } | undefined,
  originalUrl: string,
): boolean {
  return hasToolAskApproval(policy, filexCreateFileToolName, originalUrl);
}
