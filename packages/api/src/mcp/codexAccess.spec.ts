import { canUseCodexMCPServer } from './codexAccess';

const user = { id: 'admin-a', role: 'ADMIN' };

describe('canUseCodexMCPServer', () => {
  it('requires an authenticated caller with the global MCP permission', async () => {
    const hasGlobalMCPUse = jest.fn().mockResolvedValue(true);
    const resolveServerConfig = jest.fn().mockResolvedValue({ dbId: 'codex-server-id' });

    await expect(
      canUseCodexMCPServer({ user: undefined, hasGlobalMCPUse, resolveServerConfig }),
    ).resolves.toBe(false);
    await expect(
      canUseCodexMCPServer({ user: { id: 'u1' }, hasGlobalMCPUse, resolveServerConfig }),
    ).resolves.toBe(false);
    await expect(
      canUseCodexMCPServer({
        user,
        hasGlobalMCPUse: jest.fn().mockResolvedValue(false),
        resolveServerConfig,
      }),
    ).resolves.toBe(false);
    expect(resolveServerConfig).not.toHaveBeenCalled();
  });

  it('requires a directly accessible DB-backed Codex MCP server', async () => {
    const hasGlobalMCPUse = jest.fn().mockResolvedValue(true);
    const resolveServerConfig = jest.fn().mockResolvedValue({ dbId: 'codex-server-id' });

    await expect(
      canUseCodexMCPServer({ user, hasGlobalMCPUse, resolveServerConfig }),
    ).resolves.toBe(true);
    expect(resolveServerConfig).toHaveBeenCalledWith({
      serverName: 'codex',
      userId: 'admin-a',
      role: 'ADMIN',
    });

    resolveServerConfig.mockResolvedValueOnce(undefined);
    await expect(
      canUseCodexMCPServer({ user, hasGlobalMCPUse, resolveServerConfig }),
    ).resolves.toBe(false);

    resolveServerConfig.mockResolvedValueOnce({ dbId: 'agent-shared-id', consumeOnly: true });
    await expect(
      canUseCodexMCPServer({ user, hasGlobalMCPUse, resolveServerConfig }),
    ).resolves.toBe(false);
  });

  it('does not convert access lookup failures into authorization success', async () => {
    await expect(
      canUseCodexMCPServer({
        user,
        hasGlobalMCPUse: jest.fn().mockResolvedValue(true),
        resolveServerConfig: jest.fn().mockRejectedValue(new Error('database unavailable')),
      }),
    ).rejects.toThrow('database unavailable');
  });
});
