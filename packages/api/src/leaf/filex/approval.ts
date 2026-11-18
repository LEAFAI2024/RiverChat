export const filexWriteToolNames: readonly string[] = [
  'leaf_filex_copy',
  'leaf_filex_move',
  'leaf_filex_delete',
  'leaf_filex_create_folder',
];

/** Match the same effective policy the Agent SDK uses before invoking a tool. */
export function hasFilexWriteApproval(
  policy: { enabled?: boolean; ask?: readonly string[] } | undefined,
  originalUrl: string,
): boolean {
  return (
    policy?.enabled === true &&
    filexWriteToolNames.every((name) => policy.ask?.includes(name)) &&
    /^\/api\/agents\/chat\//.test(originalUrl)
  );
}
