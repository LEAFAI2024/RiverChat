export const filexWriteToolNames: readonly string[] = [
  'leaf_filex_copy',
  'leaf_filex_move',
  'leaf_filex_delete',
  'leaf_filex_create_folder',
];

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

/** File creation uses project and FileX ACL checks; other writes retain their approval gate. */
export function filexActionApprovalSatisfied(operation: string, approved: boolean): boolean {
  return operation === 'create' || approved;
}
