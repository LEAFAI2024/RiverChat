export const CODEX_MCP_SERVER_NAME = 'codex';
export const CODEX_MCP_USER_HEADER = 'X-LibreChat-User-ID';

export type CodexMCPCaller = {
  id?: string;
  role?: string | null;
};

export type CodexMCPServerAccess = {
  dbId?: string;
  consumeOnly?: boolean;
};

/**
 * Codex execution is privileged: it runs generated commands and must only be reachable through
 * an operator-managed MCP server that the caller can access directly, not through an agent share.
 */
export async function canUseCodexMCPServer({
  user,
  hasGlobalMCPUse,
  resolveServerConfig,
}: {
  user?: CodexMCPCaller | null;
  hasGlobalMCPUse: (user: CodexMCPCaller) => Promise<boolean>;
  resolveServerConfig: (params: {
    serverName: typeof CODEX_MCP_SERVER_NAME;
    userId: string;
    role: string;
  }) => Promise<CodexMCPServerAccess | undefined>;
}): Promise<boolean> {
  if (!user?.id || !user.role) return false;
  if (!(await hasGlobalMCPUse(user))) return false;

  const server = await resolveServerConfig({
    serverName: CODEX_MCP_SERVER_NAME,
    userId: user.id,
    role: user.role,
  });
  return Boolean(server?.dbId) && server?.consumeOnly !== true;
}
